use super::Chrome;
use gdk_wayland_sys::{
    gdk_wayland_display_get_type, gdk_wayland_display_get_wl_compositor,
    gdk_wayland_display_get_wl_display, gdk_wayland_window_get_wl_surface,
};
use gtk::{
    glib::{self, translate::IntoGlib},
    prelude::*,
    ApplicationWindow,
};
use std::{
    cell::Cell,
    ffi::{c_char, c_int, c_void, CStr},
    ptr::{addr_of, null_mut},
    rc::Rc,
};
use tauri::WebviewWindow;
use wayland_client::protocol::__interfaces::{WL_REGION_INTERFACE, WL_REGISTRY_INTERFACE};
use wayland_protocols::ext::background_effect::v1::client::__interfaces::{
    EXT_BACKGROUND_EFFECT_MANAGER_V1_INTERFACE, EXT_BACKGROUND_EFFECT_SURFACE_V1_INTERFACE,
};
use wayland_protocols_plasma::blur::client::__interfaces::{
    ORG_KDE_KWIN_BLUR_INTERFACE, ORG_KDE_KWIN_BLUR_MANAGER_INTERFACE,
};

const BLUR_CAPABILITY: u32 = 1;
const MARSHAL_DESTROY: u32 = 1;

extern "C" {
    fn wl_display_create_queue(display: *mut c_void) -> *mut c_void;
    fn wl_display_roundtrip_queue(display: *mut c_void, queue: *mut c_void) -> c_int;
    fn wl_event_queue_destroy(queue: *mut c_void);
    fn wl_display_flush(display: *mut c_void) -> c_int;
    fn wl_proxy_create_wrapper(proxy: *mut c_void) -> *mut c_void;
    fn wl_proxy_wrapper_destroy(wrapper: *mut c_void);
    fn wl_proxy_set_queue(proxy: *mut c_void, queue: *mut c_void);
    fn wl_proxy_get_version(proxy: *mut c_void) -> u32;
    fn wl_proxy_add_listener(
        proxy: *mut c_void,
        listener: *const c_void,
        data: *mut c_void,
    ) -> c_int;
    fn wl_proxy_destroy(proxy: *mut c_void);
    fn wl_proxy_marshal_flags(
        proxy: *mut c_void,
        opcode: u32,
        interface: *const c_void,
        version: u32,
        flags: u32,
        ...
    ) -> *mut c_void;
}

macro_rules! interface {
    ($name:path) => {
        $name.c_ptr.expect("wayland interface has a C descriptor") as *const _ as *const c_void
    };
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Standard,
    Plasma,
}

#[repr(C)]
struct RegistryListener {
    global: unsafe extern "C" fn(*mut c_void, *mut c_void, u32, *const c_char, u32),
    global_remove: unsafe extern "C" fn(*mut c_void, *mut c_void, u32),
}

#[repr(C)]
struct CapabilitiesListener {
    capabilities: unsafe extern "C" fn(*mut c_void, *mut c_void, u32),
}

static REGISTRY_LISTENER: RegistryListener = RegistryListener {
    global: on_global,
    global_remove: on_global_remove,
};

static CAPABILITIES_LISTENER: CapabilitiesListener = CapabilitiesListener {
    capabilities: on_capabilities,
};

/// GDK keeps the display across hides but replaces the wl_surface on every map.
///
/// Events are dispatched by GDK's own Wayland event source: only a temporary
/// private queue is used while discovering globals, then the proxies move to
/// the default queue. Watching the display fd with a second GLib source would
/// starve GTK's frame-clock idle source and freeze input.
pub(super) fn install(native: &ApplicationWindow, window: &WebviewWindow, chrome: &Chrome) {
    let display = native.display();
    let Some(wl_display) = wayland_display(&display) else {
        return;
    };
    let blur = Rc::new(Blur {
        display: wl_display,
        gdk_display: display,
        native: native.downgrade(),
        window: window.clone(),
        chrome: chrome.clone(),
        registry: Cell::new(null_mut()),
        manager: Cell::new(null_mut()),
        manager_kind: Cell::new(None),
        standard_global: Cell::new(0),
        plasma_global: Cell::new(0),
        effect: Cell::new(null_mut()),
        surface: Cell::new(null_mut()),
        mapped: Cell::new(false),
        capable: Cell::new(false),
        size: Cell::new((0, 0)),
    });
    let data = Rc::as_ptr(&blur) as *mut c_void;
    if !discover(&blur, data) {
        return;
    }

    let on_map = Rc::clone(&blur);
    native.connect_map(move |native| {
        if let Some(surface) = window_surface(native) {
            on_map.attach(surface);
        }
    });
    let on_unmap = Rc::clone(&blur);
    native.connect_unmap(move |_| on_unmap.detach());
    let on_resize = Rc::clone(&blur);
    native.connect_size_allocate(move |native, _| {
        let size = (native.allocated_width(), native.allocated_height());
        if size != on_resize.size.get() {
            on_resize.apply_region();
        }
    });
    let on_destroy = Rc::clone(&blur);
    native.connect_destroy(move |_| on_destroy.destroy());
    if native.is_mapped() {
        if let Some(surface) = window_surface(native) {
            blur.attach(surface);
        }
    }
}

struct Blur {
    display: *mut c_void,
    gdk_display: gdk::Display,
    native: glib::WeakRef<ApplicationWindow>,
    window: WebviewWindow,
    chrome: Chrome,
    registry: Cell<*mut c_void>,
    manager: Cell<*mut c_void>,
    manager_kind: Cell<Option<Kind>>,
    standard_global: Cell<u32>,
    plasma_global: Cell<u32>,
    effect: Cell<*mut c_void>,
    surface: Cell<*mut c_void>,
    mapped: Cell<bool>,
    capable: Cell<bool>,
    size: Cell<(i32, i32)>,
}

fn wayland_display(display: &gdk::Display) -> Option<*mut c_void> {
    // SAFETY: GTK owns the display; the pointer is only used on its thread while
    // the GdkDisplay is alive, which outlives the window.
    unsafe {
        if display.type_().into_glib() != gdk_wayland_display_get_type() {
            return None;
        }
        let display = gdk_wayland_display_get_wl_display(display.as_ptr().cast());
        (!display.is_null()).then_some(display)
    }
}

fn window_surface(window: &ApplicationWindow) -> Option<*mut c_void> {
    let window = window.window()?;
    // SAFETY: only called for a realized Wayland GDK window on its thread.
    let surface = unsafe { gdk_wayland_window_get_wl_surface(window.as_ptr().cast()) };
    (!surface.is_null()).then_some(surface)
}

fn discover(blur: &Rc<Blur>, data: *mut c_void) -> bool {
    // SAFETY: requests and listener registration run on GTK's main thread using
    // GDK's live wl_display. The private queue only covers the initial round
    // trips; the proxies are moved to the default queue before it is destroyed.
    unsafe {
        let queue = wl_display_create_queue(blur.display);
        if queue.is_null() {
            return false;
        }
        let wrapper = wl_proxy_create_wrapper(blur.display);
        if wrapper.is_null() {
            wl_event_queue_destroy(queue);
            return false;
        }
        wl_proxy_set_queue(wrapper, queue);
        let registry = wl_proxy_marshal_flags(
            wrapper,
            1,
            interface!(WL_REGISTRY_INTERFACE),
            wl_proxy_get_version(wrapper),
            0,
            null_mut::<c_void>(),
        );
        wl_proxy_wrapper_destroy(wrapper);
        if registry.is_null() {
            wl_event_queue_destroy(queue);
            return false;
        }
        blur.registry.set(registry);
        if wl_proxy_add_listener(
            registry,
            addr_of!(REGISTRY_LISTENER).cast(),
            data,
        ) < 0
            || wl_display_roundtrip_queue(blur.display, queue) < 0
        {
            blur.destroy_manager();
            wl_proxy_destroy(registry);
            blur.registry.set(null_mut());
            wl_event_queue_destroy(queue);
            return false;
        }
        if blur.manager.get().is_null() {
            wl_proxy_destroy(registry);
            blur.registry.set(null_mut());
            wl_event_queue_destroy(queue);
            return false;
        }
        if blur.manager_kind.get() == Some(Kind::Standard)
            && wl_display_roundtrip_queue(blur.display, queue) < 0
        {
            blur.destroy_manager();
            wl_proxy_destroy(registry);
            blur.registry.set(null_mut());
            wl_event_queue_destroy(queue);
            return false;
        }
        wl_proxy_set_queue(registry, null_mut());
        wl_proxy_set_queue(blur.manager.get(), null_mut());
        wl_event_queue_destroy(queue);
        true
    }
}

impl Blur {
    fn ensure_manager(&self, data: *mut c_void) {
        let desired = if self.standard_global.get() != 0 {
            Some(Kind::Standard)
        } else if self.plasma_global.get() != 0 {
            Some(Kind::Plasma)
        } else {
            None
        };
        if desired == self.manager_kind.get() {
            return;
        }
        self.destroy_manager();
        let Some(kind) = desired else {
            self.update_chrome();
            return;
        };
        let registry = self.registry.get();
        if registry.is_null() {
            return;
        }
        // SAFETY: `registry` is a live wl_registry proxy on GDK's connection and
        // the request runs on GTK's main thread.
        let manager = unsafe {
            let (interface, name, name_ptr) = match kind {
                Kind::Standard => (
                    interface!(EXT_BACKGROUND_EFFECT_MANAGER_V1_INTERFACE),
                    self.standard_global.get(),
                    c"ext_background_effect_manager_v1".as_ptr(),
                ),
                Kind::Plasma => (
                    interface!(ORG_KDE_KWIN_BLUR_MANAGER_INTERFACE),
                    self.plasma_global.get(),
                    c"org_kde_kwin_blur_manager".as_ptr(),
                ),
            };
            let manager = wl_proxy_marshal_flags(
                registry,
                0,
                interface,
                1,
                0,
                name,
                name_ptr,
                1u32,
                null_mut::<c_void>(),
            );
            if manager.is_null() {
                return;
            }
            if kind == Kind::Standard
                && wl_proxy_add_listener(
                    manager,
                    addr_of!(CAPABILITIES_LISTENER).cast(),
                    data,
                ) < 0
            {
                wl_proxy_destroy(manager);
                return;
            }
            manager
        };
        self.manager.set(manager);
        self.manager_kind.set(Some(kind));
        self.capable.set(kind == Kind::Plasma);
        if self.mapped.get() {
            self.create_effect();
            self.apply_region();
            self.update_chrome();
        }
    }

    fn set_capable(&self, capable: bool) {
        if self.capable.replace(capable) == capable {
            return;
        }
        if self.mapped.get() {
            self.apply_region();
            self.update_chrome();
        }
    }

    fn attach(&self, surface: *mut c_void) {
        self.surface.set(surface);
        self.mapped.set(true);
        self.create_effect();
        self.apply_region();
        self.update_chrome();
    }

    fn detach(&self) {
        self.destroy_effect();
        self.surface.set(null_mut());
        self.mapped.set(false);
        // SAFETY: flushing GDK's live display from its main thread.
        unsafe {
            wl_display_flush(self.display);
        }
    }

    fn destroy(&self) {
        self.destroy_manager();
        let registry = self.registry.replace(null_mut());
        if !registry.is_null() {
            // SAFETY: wl_registry has no destroy request; destroying the client
            // proxy discards any queued events for it.
            unsafe {
                wl_proxy_destroy(registry);
                wl_display_flush(self.display);
            }
        }
        self.surface.set(null_mut());
        self.mapped.set(false);
    }

    fn create_effect(&self) {
        if !self.mapped.get()
            || !self.effect.get().is_null()
            || self.manager.get().is_null()
            || self.surface.get().is_null()
        {
            return;
        }
        // SAFETY: manager, surface and the new proxy live on the same connection
        // and are used on GTK's main thread.
        let effect = unsafe {
            let manager = self.manager.get();
            let interface = match self.manager_kind.get() {
                Some(Kind::Standard) => interface!(EXT_BACKGROUND_EFFECT_SURFACE_V1_INTERFACE),
                Some(Kind::Plasma) => interface!(ORG_KDE_KWIN_BLUR_INTERFACE),
                None => return,
            };
            let opcode = match self.manager_kind.get() {
                Some(Kind::Standard) => 1,
                Some(Kind::Plasma) => 0,
                None => return,
            };
            wl_proxy_marshal_flags(
                manager,
                opcode,
                interface,
                wl_proxy_get_version(manager),
                0,
                null_mut::<c_void>(),
                self.surface.get(),
            )
        };
        self.effect.set(effect);
    }

    fn apply_region(&self) {
        let effect = self.effect.get();
        if effect.is_null() {
            return;
        }
        let kind = match self.manager_kind.get() {
            Some(kind) => kind,
            None => return,
        };
        let compositor = unsafe {
            gdk_wayland_display_get_wl_compositor(self.gdk_display.as_ptr().cast())
        };
        if compositor.is_null() {
            return;
        }
        let size = self
            .native
            .upgrade()
            .map(|native| (native.allocated_width(), native.allocated_height()))
            .unwrap_or((0, 0));
        self.size.set(size);
        let (width, height) = (size.0.max(1), size.1.max(1));
        // SAFETY: requests target live proxies on GDK's connection, sent on GTK's
        // main thread; the region is destroyed after the compositor copies it.
        unsafe {
            let region = if self.capable.get() {
                let region = wl_proxy_marshal_flags(
                    compositor,
                    1,
                    interface!(WL_REGION_INTERFACE),
                    wl_proxy_get_version(compositor),
                    0,
                    null_mut::<c_void>(),
                );
                if region.is_null() {
                    return;
                }
                wl_proxy_marshal_flags(
                    region,
                    1,
                    null_mut::<c_void>(),
                    wl_proxy_get_version(region),
                    0,
                    0i32,
                    0i32,
                    width,
                    height,
                );
                region
            } else {
                null_mut()
            };
            match kind {
                Kind::Standard => {
                    wl_proxy_marshal_flags(
                        effect,
                        1,
                        null_mut::<c_void>(),
                        wl_proxy_get_version(effect),
                        0,
                        region,
                    );
                }
                Kind::Plasma => {
                    wl_proxy_marshal_flags(
                        effect,
                        1,
                        null_mut::<c_void>(),
                        wl_proxy_get_version(effect),
                        0,
                        region,
                    );
                    wl_proxy_marshal_flags(
                        effect,
                        0,
                        null_mut::<c_void>(),
                        wl_proxy_get_version(effect),
                        0,
                    );
                }
            }
            if !region.is_null() {
                wl_proxy_marshal_flags(
                    region,
                    0,
                    null_mut::<c_void>(),
                    wl_proxy_get_version(region),
                    MARSHAL_DESTROY,
                );
            }
            wl_display_flush(self.display);
        }
        if let Some(native) = self.native.upgrade() {
            native.queue_draw();
        }
    }

    fn destroy_effect(&self) {
        let effect = self.effect.replace(null_mut());
        if effect.is_null() {
            return;
        }
        // SAFETY: proxy is live and owned by us on GDK's connection.
        unsafe {
            match self.manager_kind.get() {
                Some(Kind::Standard) => {
                    wl_proxy_marshal_flags(
                        effect,
                        0,
                        null_mut::<c_void>(),
                        wl_proxy_get_version(effect),
                        MARSHAL_DESTROY,
                    );
                }
                Some(Kind::Plasma) => {
                    wl_proxy_marshal_flags(
                        effect,
                        2,
                        null_mut::<c_void>(),
                        wl_proxy_get_version(effect),
                        MARSHAL_DESTROY,
                    );
                }
                None => wl_proxy_destroy(effect),
            }
            wl_display_flush(self.display);
        }
    }

    fn destroy_manager(&self) {
        self.destroy_effect();
        let manager = self.manager.replace(null_mut());
        let kind = self.manager_kind.replace(None);
        self.capable.set(false);
        if manager.is_null() {
            return;
        }
        // SAFETY: proxy is live and owned by us on GDK's connection.
        unsafe {
            match kind {
                Some(Kind::Standard) => {
                    wl_proxy_marshal_flags(
                        manager,
                        0,
                        null_mut::<c_void>(),
                        wl_proxy_get_version(manager),
                        MARSHAL_DESTROY,
                    );
                }
                Some(Kind::Plasma) | None => wl_proxy_destroy(manager),
            }
            wl_display_flush(self.display);
        }
    }

    fn update_chrome(&self) {
        if !self.mapped.get() {
            return;
        }
        let enabled = self.capable.get() && !self.effect.get().is_null();
        self.chrome.set_blur(&self.window, enabled);
    }
}

unsafe extern "C" fn on_global(
    data: *mut c_void,
    _registry: *mut c_void,
    name: u32,
    interface: *const c_char,
    version: u32,
) {
    if version < 1 || interface.is_null() {
        return;
    }
    // SAFETY: GDK dispatches this listener on GTK's main thread while the Blur
    // state owned by the window's signal closures is alive.
    let Ok(name_str) = CStr::from_ptr(interface).to_str() else {
        return;
    };
    let blur = &*(data as *const Blur);
    match name_str {
        "ext_background_effect_manager_v1" => blur.standard_global.set(name),
        "org_kde_kwin_blur_manager" => blur.plasma_global.set(name),
        _ => return,
    }
    blur.ensure_manager(data);
}

unsafe extern "C" fn on_global_remove(data: *mut c_void, _registry: *mut c_void, name: u32) {
    // SAFETY: same threading and lifetime guarantees as on_global.
    let blur = &*(data as *const Blur);
    if name == 0 {
        return;
    }
    if blur.standard_global.get() == name {
        blur.standard_global.set(0);
    } else if blur.plasma_global.get() == name {
        blur.plasma_global.set(0);
    } else {
        return;
    }
    blur.ensure_manager(data);
}

unsafe extern "C" fn on_capabilities(data: *mut c_void, _manager: *mut c_void, flags: u32) {
    // SAFETY: same threading and lifetime guarantees as on_global.
    let blur = &*(data as *const Blur);
    blur.set_capable(flags & BLUR_CAPABILITY != 0);
}
