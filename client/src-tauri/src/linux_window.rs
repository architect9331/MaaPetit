mod blur;

use gtk::{
    glib::Propagation::Proceed,
    prelude::*,
    Align::{End, Start},
    Box as GtkBox, CssProvider, HeaderBar,
    Orientation::Horizontal,
    Overlay, Settings, STYLE_PROVIDER_PRIORITY_APPLICATION,
};
use std::{
    cell::Cell,
    sync::{Arc, Mutex},
};
use tauri::WebviewWindow;
use Backdrop::{Blurred, Opaque, Transparent};

/// GTK allocations are logical pixels, including the theme's button spacing.
#[derive(Clone, Copy, Default, PartialEq)]
struct Insets {
    left: i32,
    right: i32,
    height: i32,
}

/// Keep transparency separate from the compositor's ability to blur.
#[derive(Clone, Copy, Default)]
enum Backdrop {
    #[default]
    Opaque,
    Transparent,
    Blurred,
}

/// Layout and material form one snapshot for each navigation.
#[derive(Clone, Copy, Default)]
struct Layout {
    insets: Insets,
    backdrop: Backdrop,
}

/// Keep the last allocation for WebKit navigations that do not resize the window.
#[derive(Clone, Default)]
pub(super) struct Chrome(Arc<Mutex<Layout>>);

impl Chrome {
    /// Replace GTK's title row with client-side decorations, retaining Tauri resize handling.
    pub(super) fn install(&self, window: &WebviewWindow, transparent: bool) -> tauri::Result<()> {
        let native = window.gtk_window()?;
        let content = window.default_vbox()?;
        let Some(settings) = native.settings() else {
            return Ok(());
        };
        // Tauri's resize handler casts webview.parent().parent() to GtkWindow.
        // Replace the box, never wrap it in a third level.
        let children = content.children();
        let [webview] = children.as_slice() else {
            return Ok(());
        };
        let overlay = Overlay::new();
        let left = controls(Start);
        let right = controls(End);
        let bars = (left.clone(), right.clone());
        let layout = move |settings: &Settings| {
            let value = settings.gtk_decoration_layout();
            let (start, end) = value
                .as_deref()
                .and_then(|s| s.split_once(':'))
                .unwrap_or(("", "close"));
            for (bar, side) in [(&bars.0, start), (&bars.1, end)] {
                let buttons: Vec<_> = side
                    .split(',')
                    .filter(|name| matches!(*name, "minimize" | "maximize" | "close"))
                    .collect();
                bar.set_decoration_layout(Some(&format!(":{}", buttons.join(","))));
                bar.set_visible(!buttons.is_empty());
            }
        };
        native.set_titlebar(Some(&GtkBox::new(Horizontal, 0)));
        // Exclude the CSD shadow from the size Tauri saves and restores.
        native.set_decorated(false);
        content.remove(webview);
        native.remove(&content);
        overlay.add(webview);
        for bar in [&left, &right] {
            overlay.add_overlay(bar);
        }

        // A button-only repaint clears the transparent backing pixels. WebKitGTK
        // skips partial draws under GtkOverlay, so request a full redraw only
        // for damage confined to a button group. The full clip cannot retrigger it.
        let page = webview.clone();
        let bars = [left.clone(), right.clone()];
        overlay.connect_draw(move |_, cr| {
            let Ok((x, y, right, bottom)) = cr.clip_extents() else {
                return Proceed;
            };
            for bar in bars.iter().filter(|bar| bar.is_visible()) {
                let Some((left, top)) = bar.translate_coordinates(&page, 0, 0) else {
                    continue;
                };
                let (width, height) = (bar.allocated_width(), bar.allocated_height());
                if x >= f64::from(left)
                    && right <= f64::from(left + width)
                    && y >= f64::from(top)
                    && bottom <= f64::from(top + height)
                {
                    page.queue_draw();
                    break;
                }
            }
            Proceed
        });
        native.add(&overlay);
        overlay.show_all();
        left.set_no_show_all(true);
        right.set_no_show_all(true);
        layout(&settings);
        let signal = settings.connect_gtk_decoration_layout_notify(layout);
        let signal = Cell::new(Some(signal));
        native.connect_destroy(move |_| {
            if let Some(id) = signal.take() {
                settings.disconnect(id);
            }
        });

        let chrome = self.clone();
        let webview = window.clone();
        overlay.connect_size_allocate(move |_, _| {
            let width = |bar: &HeaderBar| {
                if bar.is_visible() {
                    bar.allocated_width()
                } else {
                    0
                }
            };
            let insets = Insets {
                left: width(&left),
                right: width(&right),
                height: left.allocated_height().max(right.allocated_height()),
            };
            let mut last = chrome.0.lock().unwrap();
            if last.insets != insets {
                last.insets = insets;
                drop(last);
                chrome.sync(&webview);
            }
        });
        if transparent {
            self.0.lock().unwrap().backdrop = Transparent;
            blur::install(&native, window, self);
        }
        Ok(())
    }

    /// Reserve the translucent tint for a compositor advertising active blur.
    fn set_blur(&self, window: &WebviewWindow, enabled: bool) {
        self.0.lock().unwrap().backdrop = if enabled { Blurred } else { Transparent };
        self.sync(window);
    }

    /// Reserve space only at the edges containing GTK controls.
    pub(super) fn sync(&self, window: &WebviewWindow) {
        let Layout {
            insets:
                Insets {
                    left,
                    right,
                    height,
                },
            backdrop,
        } = *self.0.lock().unwrap();
        let material = match backdrop {
            Opaque => "delete document.documentElement.dataset.systemBackdrop",
            Transparent => "document.documentElement.dataset.systemBackdrop = 'transparent'",
            Blurred => "document.documentElement.dataset.systemBackdrop = 'blur'",
        };
        let top = if left > 0 { height } else { 0 };
        let _ = window.eval(format!(
            r#"{{
            {material};
            const style = document.documentElement.style;
            style.setProperty('--gtk-controls-left', '{left}px');
            style.setProperty('--gtk-controls-right', '{right}px');
            style.setProperty('--gtk-controls-height', '{height}px');
            style.setProperty('--gtk-left-height', '{top}px');
        }}"#
        ));
    }
}

/// GTK 3 exposes native title buttons through HeaderBar. Keep only its button group.
fn controls(side: gtk::Align) -> HeaderBar {
    let bar = HeaderBar::new();
    bar.set_show_close_button(true);
    bar.set_has_subtitle(false);
    bar.set_custom_title(Some(&GtkBox::new(Horizontal, 0)));
    bar.set_halign(side);
    bar.set_valign(Start);
    let css = CssProvider::new();
    css.load_from_data(b"headerbar { background: transparent; border: none; box-shadow: none; min-height: 48px; padding: 0 8px; }").expect("static GTK header style");
    bar.style_context()
        .add_provider(&css, STYLE_PROVIDER_PRIORITY_APPLICATION);
    bar
}
