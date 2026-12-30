//! Game offsets are logical pixels. Desktop offsets stay in physical pixels.
use super::super::fishing::{model, FishingOverlayOptions};
use super::ScreenRect;

type Point = (f64, f64);

#[derive(Default)]
pub(super) struct Placement {
    desktop: bool,
    preset: String,
    custom: Option<Point>,
    preview: bool,
    nonce: Option<u64>,
    // The settings echo can arrive after a change between dot and pill.
    dropped: Option<(Point, f64)>,
    widths: Anchors,
}

#[derive(Default, Clone, Copy)]
pub(super) struct Anchors {
    custom: Option<f64>,
    preview: Option<(Point, f64)>,
}

impl Placement {
    pub fn sync(&mut self, o: &FishingOverlayOptions) -> bool {
        let desktop = o.is_desktop_mode();
        let custom = if desktop {
            o.desktop_custom_x.zip(o.desktop_custom_y)
        } else {
            o.custom_x.zip(o.custom_y)
        };
        let moved = self.desktop != desktop || self.preset != o.position || self.custom != custom;
        let reset = self.preview != o.preview || self.nonce != o.preview_reset_nonce;
        if moved {
            self.widths.custom = self.dropped.take().and_then(|(point, width)| {
                (desktop == self.desktop && o.position == "custom" && Some(point) == custom)
                    .then_some(width)
            });
            self.desktop = desktop;
            self.preset.clone_from(&o.position);
            self.custom = custom;
        }
        if moved || reset {
            self.widths.preview = None;
            self.preview = o.preview;
            self.nonce = o.preview_reset_nonce;
        }
        moved || reset
    }

    pub fn anchors(&self) -> Anchors {
        self.widths
    }

    pub fn end_preview(&mut self) {
        self.widths.preview = None;
        self.preview = false;
    }

    pub fn measured(&mut self, width: u32, scale: f64) {
        if self.preset == "custom" && self.custom.is_some() && self.widths.preview.is_none() {
            let units = if self.desktop { 1. } else { scale };
            self.widths.custom.get_or_insert(width as f64 / units);
        }
    }

    // Only game preview drags are transient. Desktop preview edits the desktop position.
    pub fn drop_at(&mut self, point: Point, width: f64) -> bool {
        if self.preview && !self.desktop {
            self.widths.preview = Some((point, width));
            return true;
        }
        if self.preset == "custom" && self.custom == Some(point) {
            self.widths.custom = Some(width);
        }
        self.dropped = Some((point, width));
        false
    }
}

impl Anchors {
    pub fn position(
        self,
        o: &FishingOverlayOptions,
        rect: ScreenRect,
        width: i32,
        height: i32,
        scale: f64,
    ) -> (i32, i32) {
        let units = if o.is_desktop_mode() { 1. } else { scale };
        model::compute_fishing_anchor_position(
            rect,
            width,
            height,
            scale,
            o,
            self.preview.map(|(point, _)| point),
            self.custom.map(|w| w * units),
            self.preview.map(|(_, w)| w * scale),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: ScreenRect = ScreenRect {
        left: -1800,
        top: 0,
        right: 0,
        bottom: 1200,
    };

    #[test]
    fn saved_center_survives_dot_sync_dpi_and_desktop_drag() {
        let mut p = Placement::default();
        let mut o = FishingOverlayOptions {
            position: "custom".into(),
            ui_mode: "dynamic-island".into(),
            custom_x: Some(320.),
            custom_y: Some(40.),
            ..Default::default()
        };
        p.sync(&o);
        p.measured(605, 1.25);
        let pill = p.anchors().position(&o, AREA, 605, 144, 1.25);
        assert_eq!(pill, (-1400, 50));
        assert_eq!(p.anchors().position(&o, AREA, 55, 55, 1.25), (-1125, 50));
        p.measured(55, 1.25);
        o.fishing_active = true;
        assert!(!p.sync(&o));
        assert_eq!(p.anchors().position(&o, AREA, 88, 88, 2.), (-720, 80));
        assert_eq!(p.anchors().position(&o, AREA, 605, 144, 1.25), pill);

        o.placement_mode = "desktop".into();
        o.desktop_custom_x = Some(-1200.);
        o.desktop_custom_y = Some(50.);
        assert!(p.sync(&o));
        p.measured(726, 1.5);
        assert_eq!(p.anchors().position(&o, AREA, 66, 66, 1.5), (-870, 50));
        assert!(!p.drop_at((-800., 100.), 66.));
        o.desktop_custom_x = Some(-800.);
        o.desktop_custom_y = Some(100.);
        p.sync(&o);
        assert_eq!(p.anchors().position(&o, AREA, 726, 172, 1.5), (-1130, 100));
        assert_eq!(p.anchors().position(&o, AREA, 66, 66, 1.5), (-800, 100));
    }

    #[test]
    fn preview_drag_is_transient_and_repositioning_discards_it() {
        let mut p = Placement::default();
        let mut o = FishingOverlayOptions {
            position: "top-left".into(),
            ui_mode: "dynamic-island".into(),
            preview: true,
            ..Default::default()
        };
        p.sync(&o);
        assert!(p.drop_at((400., 50.), 44.));
        assert!(!p.sync(&o));
        assert_eq!(p.anchors().position(&o, AREA, 484, 115, 1.), (-1620, 50));
        o.position = "top-right".into();
        assert!(p.sync(&o));
        assert!(p.anchors().preview.is_none());
        assert!(p.drop_at((8., 0.), 44.));
        assert_eq!(p.anchors().position(&o, AREA, 484, 115, 1.), (-1800, 0));
        o.preview_reset_nonce = Some(1);
        assert!(p.sync(&o));
        assert!(p.anchors().preview.is_none());
    }
}
