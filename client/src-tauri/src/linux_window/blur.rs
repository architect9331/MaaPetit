use super::Chrome;
use gdk_wayland_sys::{
    gdk_wayland_display_get_wl_display, gdk_wayland_window_get_type,
    gdk_wayland_window_get_wl_surface,
};
use gtk::{
    glib::{
        source::unix_fd_add_local, translate::IntoGlib, ControlFlow::Continue, IOCondition,
        SourceId,
    },
    prelude::*,
    ApplicationWindow,
};
use std::{
    cell::Cell,
    os::fd::{AsFd, AsRawFd},
    rc::Rc,
};
use tauri::WebviewWindow;
use wayland_client::{
    backend::{Backend, ObjectId},
    delegate_noop,
    globals::{registry_queue_init, GlobalList, GlobalListContents},
    protocol::{
        wl_compositor::WlCompositor,
        wl_region::WlRegion,
        wl_registry::{self, WlRegistry},
        wl_surface::WlSurface,
    },
    Connection, Dispatch, Proxy, QueueHandle,
    WEnum::Value,
};
use wayland_protocols::ext::background_effect::v1::client::{
    ext_background_effect_manager_v1::{
        Capability, Event::Capabilities, ExtBackgroundEffectManagerV1 as Effects,
    },
    ext_background_effect_surface_v1::ExtBackgroundEffectSurfaceV1 as Effect,
};
use wayland_protocols_plasma::blur::client::{
    org_kde_kwin_blur::OrgKdeKwinBlur as Blur,
    org_kde_kwin_blur_manager::OrgKdeKwinBlurManager as KWin,
};
use Active::{Plasma, Standard};

/// GDK creates a new wl_surface when a hidden window is mapped again.
pub(super) fn install(native: &ApplicationWindow, window: &WebviewWindow, chrome: &Chrome) {
    let source = Rc::new(Cell::new(None));
    let mapped = Rc::clone(&source);
    let chrome = chrome.clone();
    let window = window.clone();
    native.connect_map(move |native| {
        let listener = watch(native, &window, &chrome);
        if listener.is_none() {
            chrome.set_blur(&window, false);
        }
        mapped.set(listener);
    });
    native.connect_unmap(move |_| {
        if let Some(id) = source.take() {
            id.remove();
        }
    });
}

/// Borrow GDK's actual connection. A session marker can also describe XWayland.
fn surface(window: &gdk::Window) -> Option<(Connection, WlSurface)> {
    // SAFETY: called on GTK's main thread for a mapped window. The type check
    // guarantees a Wayland display and surface. Both belong to GDK; the private
    // queue is dropped on unmap and never reads or disconnects the display.
    unsafe {
        if window.type_().into_glib() != gdk_wayland_window_get_type() {
            return None;
        }
        let display = gdk_wayland_display_get_wl_display(window.display().as_ptr().cast());
        let surface = gdk_wayland_window_get_wl_surface(window.as_ptr().cast());
        if display.is_null() || surface.is_null() {
            return None;
        }
        let connection = Connection::from_backend(Backend::from_foreign_display(display.cast()));
        let id = ObjectId::from_ptr(WlSurface::interface(), surface.cast()).ok()?;
        let surface = WlSurface::from_id(&connection, id).ok()?;
        Some((connection, surface))
    }
}

/// GTK reads the socket. Dispatch only our own pending events in the GTK main loop.
fn watch(native: &ApplicationWindow, window: &WebviewWindow, chrome: &Chrome) -> Option<SourceId> {
    let (connection, surface) = surface(&native.window()?)?;
    let (globals, mut queue) = registry_queue_init(&connection).ok()?;
    let handle = queue.handle();
    let mut state = State::default();
    state.refresh(&globals, &handle, &surface);
    if matches!(state.active, Some(Standard { .. })) {
        // Standard support is conditional on a separate capabilities event.
        queue.roundtrip(&mut state).ok()?;
    }
    let chrome = chrome.clone();
    let window = window.clone();
    chrome.set_blur(&window, state.enabled());
    Some(unix_fd_add_local(
        connection.as_fd().as_raw_fd(),
        IOCondition::IN,
        move |_, _| {
            let before = state.enabled();
            if let Ok(1..) = queue.dispatch_pending(&mut state) {
                state.refresh(&globals, &handle, &surface);
            }
            if before != state.enabled() {
                chrome.set_blur(&window, state.enabled());
            }
            Continue
        },
    ))
}

/// Keep the protocol objects alive only for the current mapping.
enum Active {
    Standard {
        name: u32,
        manager: Effects,
        effect: Effect,
        enabled: bool,
    },
    Plasma {
        name: u32,
        effect: Blur,
    },
}

impl Drop for Active {
    fn drop(&mut self) {
        match self {
            Standard {
                manager, effect, ..
            } => {
                effect.destroy();
                manager.destroy();
            }
            Plasma { effect, .. } => effect.release(),
        }
    }
}

/// Registry changes can remove the KWin extension while a window stays mapped.
#[derive(Default)]
struct State {
    active: Option<Active>,
}

impl State {
    /// Only lower the sidebar opacity if the compositor can actually blur.
    fn enabled(&self) -> bool {
        matches!(
            self.active,
            Some(Plasma { .. } | Standard { enabled: true, .. })
        )
    }

    /// Prefer the standard protocol even when a compositor also exposes KWin's.
    fn refresh(&mut self, globals: &GlobalList, handle: &QueueHandle<Self>, surface: &WlSurface) {
        let (standard, plasma) = globals.contents().with_list(|list| {
            let find = |interface| {
                list.iter()
                    .find(|entry| entry.interface == interface)
                    .map(|entry| entry.name)
            };
            (
                find(Effects::interface().name),
                find(KWin::interface().name),
            )
        });
        let current = self.active.as_ref().map(|active| match active {
            Standard { name, .. } | Plasma { name, .. } => *name,
        });
        if standard.or(plasma) == current {
            return;
        }
        // Release the old extension before creating another on the same surface.
        self.active = None;
        let registry = globals.registry();
        if let Some(name) = standard {
            let Ok(compositor): Result<WlCompositor, _> = globals.bind(handle, 1..=1, ()) else {
                return;
            };
            let manager: Effects = registry.bind(name, 1, handle, ());
            let effect = manager.get_background_effect(surface, handle, ());
            let region = compositor.create_region(handle, ());
            // The compositor clips to the surface, including after resizes.
            region.add(0, 0, i32::MAX, i32::MAX);
            effect.set_blur_region(Some(&region));
            region.destroy();
            self.active = Some(Standard {
                name,
                manager,
                effect,
                enabled: false,
            });
        } else if let Some(name) = plasma {
            let manager: KWin = registry.bind(name, 1, handle, ());
            let effect = manager.create(surface, handle, ());
            effect.commit();
            self.active = Some(Plasma { name, effect });
        }
    }
}

impl Dispatch<WlRegistry, GlobalListContents> for State {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        // GlobalList updates its snapshot before dispatching this event.
    }
}

impl Dispatch<Effects, ()> for State {
    fn event(
        state: &mut Self,
        manager: &Effects,
        event: <Effects as Proxy>::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let Capabilities { flags } = event {
            if let Some(Standard {
                manager: active,
                enabled,
                ..
            }) = &mut state.active
            {
                if active == manager {
                    *enabled = matches!(flags, Value(caps) if caps.contains(Capability::Blur));
                }
            }
        }
    }
}

delegate_noop!(State: ignore WlCompositor);
delegate_noop!(State: ignore WlRegion);
delegate_noop!(State: ignore Effect);
delegate_noop!(State: ignore KWin);
delegate_noop!(State: ignore Blur);
