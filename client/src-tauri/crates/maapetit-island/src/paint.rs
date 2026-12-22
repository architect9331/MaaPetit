//! Direct2D renderer for the Windows business and debug islands.
//! Layout uses the same 484 CSS pixel grid at every monitor DPI.
use crate::Capsule;
use windows::{
    core::{w, Result},
    Win32::{
        Foundation::{E_INVALIDARG, RPC_E_CHANGED_MODE},
        Graphics::{
            Direct2D::{Common::*, *},
            DirectWrite::*,
            Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
            Imaging::*,
        },
        System::Com::*,
    },
};

fn color(rgb: u32, a: f32) -> D2D1_COLOR_F {
    let channel = |shift: u32| ((rgb >> shift) & 255) as f32 / 255.;
    D2D1_COLOR_F {
        r: channel(16),
        g: channel(8),
        b: channel(0),
        a,
    }
}
fn rect(x: f32, y: f32, width: f32, height: f32) -> D2D_RECT_F {
    D2D_RECT_F {
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
    }
}

fn gradient(
    target: &ID2D1RenderTarget,
    area: D2D_RECT_F,
    from: u32,
    to: u32,
    vertical: bool,
) -> Result<()> {
    let mut axis = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES::default();
    axis.startPoint.X = area.left;
    axis.startPoint.Y = area.top;
    axis.endPoint.X = if vertical { area.left } else { area.right };
    axis.endPoint.Y = if vertical { area.bottom } else { area.top };
    let radius = if vertical {
        6_f32.min((area.bottom - area.top) / 2.)
    } else {
        2.5
    };
    // SAFETY: target and brushes belong to this paint pass. The square base
    // shares the same gradient axis as the rounded top of each column.
    unsafe {
        let stops = target.CreateGradientStopCollection(
            &[
                D2D1_GRADIENT_STOP {
                    position: 0.,
                    color: color(from, 1.),
                },
                D2D1_GRADIENT_STOP {
                    position: 1.,
                    color: color(to, 1.),
                },
            ],
            D2D1_GAMMA_2_2,
            D2D1_EXTEND_MODE_CLAMP,
        )?;
        let fill = target.CreateLinearGradientBrush(&axis, None, &stops)?;
        target.FillRoundedRectangle(
            &D2D1_ROUNDED_RECT {
                rect: area,
                radiusX: radius,
                radiusY: radius,
            },
            &fill,
        );
        if vertical {
            target.FillRectangle(
                &D2D_RECT_F {
                    top: area.bottom - radius,
                    ..area
                },
                &fill,
            );
        }
    }
    Ok(())
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub fn paint(frame: &Capsule) -> Result<Vec<u8>> {
    let (width, height) = (frame.width, frame.height);
    if !(1..=8192).contains(&width) || !(1..=2048).contains(&height) {
        return Err(E_INVALIDARG.into());
    }
    // All COM objects stay on this thread. Balance both S_OK and S_FALSE;
    // an existing apartment of another type is usable without owning it.
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let _apartment = if hr == RPC_E_CHANGED_MODE {
            None
        } else {
            hr.ok()?;
            Some(Apartment)
        };
        let wic: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let bitmap = wic.CreateBitmap(
            width,
            height,
            &GUID_WICPixelFormat32bppPBGRA,
            WICBitmapCacheOnLoad,
        )?;
        let d2d: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
        let dpi = 96. * width as f32 / if frame.compact() { 44. } else { 484. };
        let target = d2d.CreateWicBitmapRenderTarget(
            &bitmap,
            &D2D1_RENDER_TARGET_PROPERTIES {
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                },
                dpiX: dpi,
                dpiY: dpi,
                ..Default::default()
            },
        )?;
        let write: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
        target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
        target.BeginDraw();
        target.Clear(None);
        let result = header(&target, &write, frame, height as f32 * 96. / dpi);
        target.EndDraw(None, None)?;
        result?;
        drop(target);
        let mut pixels = vec![0; (4 * width * height) as usize];
        bitmap.CopyPixels(std::ptr::null(), width * 4, &mut pixels)?;
        Ok(pixels)
    }
}

fn glass(target: &ID2D1RenderTarget, f: &Capsule, h: f32) -> Result<()> {
    let a = f.opacity.clamp(0.45, 0.95);
    let (angle, base, end, edge) = match f.theme.as_str() {
        "light" => (
            25_f32,
            0xf7faff,
            color(0xebf3fd, a * 0.96),
            color(0xffffff, 0.86),
        ),
        "aurora" => (35., 0x141a36, color(0x0c2436, a), color(0xa5b4fc, 0.34)),
        _ => (
            25.,
            0x101828,
            color(0x0b121f, a * 0.97),
            color(0xffffff, 0.22),
        ),
    };
    let edge = if f.danger {
        color(
            if f.theme == "light" {
                0xf43f5e
            } else {
                0xfb7185
            },
            0.78,
        )
    } else {
        edge
    };
    let mut stops = vec![D2D1_GRADIENT_STOP {
        position: 0.,
        color: color(base, a),
    }];
    if f.theme == "aurora" {
        stops.push(D2D1_GRADIENT_STOP {
            position: 0.5,
            color: color(0x1a1438, a * 0.96),
        })
    }
    stops.push(D2D1_GRADIENT_STOP {
        position: 1.,
        color: end,
    });
    let (x, y) = angle.to_radians().sin_cos();
    let length = 242. * x + h * 0.5 * y;
    let mut axis = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES::default();
    axis.startPoint.X = 242. - length * x;
    axis.startPoint.Y = h * 0.5 - length * y;
    axis.endPoint.X = 242. + length * x;
    axis.endPoint.Y = h * 0.5 + length * y;
    let shell = D2D1_ROUNDED_RECT {
        rect: rect(0.5, 0.5, 483., h - 1.),
        radiusX: 26.,
        radiusY: 26.,
    };
    unsafe {
        let stops =
            target.CreateGradientStopCollection(&stops, D2D1_GAMMA_2_2, D2D1_EXTEND_MODE_CLAMP)?;
        let brush = target.CreateLinearGradientBrush(&axis, None, &stops)?;
        target.FillRoundedRectangle(&shell, &brush);
        if f.panel.is_none() {
            // FishingDynamicIsland.css ::before. Keep the reflections inside the rounded shell.
            let tint = match (f.danger, f.theme.as_str()) {
                (true, _) => 0xfb7185,
                (_, "light") => 0x1899d4,
                (_, "aurora") => 0xa793ff,
                _ => 0x63d3ff,
            };
            let fade = |rgb, alpha| {
                target.CreateGradientStopCollection(
                    &[
                        D2D1_GRADIENT_STOP {
                            position: 0.,
                            color: color(rgb, alpha),
                        },
                        D2D1_GRADIENT_STOP {
                            position: 1.,
                            color: color(rgb, 0.),
                        },
                    ],
                    D2D1_GAMMA_2_2,
                    D2D1_EXTEND_MODE_CLAMP,
                )
            };
            let (sx, sy) = 62_f32.to_radians().sin_cos();
            let span = 484. * sx + h * sy;
            let mut sheen = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES::default();
            sheen.endPoint.X = span * 0.38 * sx;
            sheen.endPoint.Y = span * 0.38 * sy;
            target.FillRoundedRectangle(
                &shell,
                &target.CreateLinearGradientBrush(&sheen, None, &fade(0xffffff, 1. / 15.)?)?,
            );
            for (x, y, rx, ry, alpha) in [
                (48.4, 1., 175., 90., 0.13),
                (435.6, h - 1., 160., 58., 0.09),
            ] {
                let mut glow = D2D1_RADIAL_GRADIENT_BRUSH_PROPERTIES {
                    radiusX: rx,
                    radiusY: ry,
                    ..Default::default()
                };
                glow.center.X = x;
                glow.center.Y = y;
                target.FillRoundedRectangle(
                    &shell,
                    &target.CreateRadialGradientBrush(&glow, None, &fade(tint, alpha)?)?,
                );
            }
        }
        target.DrawRoundedRectangle(
            &shell,
            &target.CreateSolidColorBrush(&edge, None)?,
            1.,
            None,
        );
    }
    Ok(())
}

fn header(target: &ID2D1RenderTarget, write: &IDWriteFactory, f: &Capsule, h: f32) -> Result<()> {
    if !f.compact() {
        glass(target, f, h)?;
    }
    let light = f.theme == "light";
    let pick = |day, night| if light { day } else { night };
    let ink = pick(0x0f172a, 0xf1f5f9);
    let muted = pick(0x64748b, 0x94a3b8);
    let sky = pick(0x0084d1, 0x74d4ff);
    let green = pick(0x009966, 0x5ee9b5);
    let amber = pick(0xe17100, 0xffd230);
    let brush = unsafe { target.CreateSolidColorBrush(&color(ink, 1.), None)? };
    let panel = |rect, r, fill: D2D1_COLOR_F, edge: D2D1_COLOR_F| unsafe {
        let shape = D2D1_ROUNDED_RECT {
            rect,
            radiusX: r,
            radiusY: r,
        };
        brush.SetColor(&fill);
        target.FillRoundedRectangle(&shape, &brush);
        if edge.a > 0. {
            brush.SetColor(&edge);
            target.DrawRoundedRectangle(&shape, &brush, 1., None);
        }
    };
    let solid = |area, r, rgb| panel(area, r, color(rgb, 1.), color(0, 0.));
    let text_align =
        |s: &str, area: D2D_RECT_F, size, weight, rgb, align: DWRITE_TEXT_ALIGNMENT| -> Result<()> {
            if s.is_empty() {
                return Ok(());
            }
            unsafe {
                let format = write.CreateTextFormat(
                    w!("Microsoft YaHei UI"),
                    None,
                    weight,
                    DWRITE_FONT_STYLE_NORMAL,
                    DWRITE_FONT_STRETCH_NORMAL,
                    size,
                    w!("zh-CN"),
                )?;
                format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
                format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
                let ellipsis = write.CreateEllipsisTrimmingSign(&format)?;
                format.SetTrimming(
                    &DWRITE_TRIMMING {
                        granularity: DWRITE_TRIMMING_GRANULARITY_CHARACTER,
                        ..Default::default()
                    },
                    &ellipsis,
                )?;
                format.SetTextAlignment(align)?;
                brush.SetColor(&color(rgb, 1.));
                target.DrawText(
                    &s.encode_utf16().collect::<Vec<_>>(),
                    &format,
                    &area,
                    &brush,
                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                    DWRITE_MEASURING_MODE_NATURAL,
                );
            }
            Ok(())
        };
    let text = |s: &str, area: D2D_RECT_F, size, weight, rgb, center: bool| -> Result<()> {
        text_align(
            s,
            area,
            size,
            weight,
            rgb,
            if center {
                DWRITE_TEXT_ALIGNMENT_CENTER
            } else {
                DWRITE_TEXT_ALIGNMENT_LEADING
            },
        )
    };
    let text_right = |s: &str, area: D2D_RECT_F, size, weight, rgb| -> Result<()> {
        text_align(s, area, size, weight, rgb, DWRITE_TEXT_ALIGNMENT_TRAILING)
    };
    let line = |points: &[(f32, f32)], rgb| unsafe {
        brush.SetColor(&color(rgb, 1.));
        for pair in points.windows(2) {
            let mut segment = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES::default();
            (segment.startPoint.X, segment.startPoint.Y) = pair[0];
            (segment.endPoint.X, segment.endPoint.Y) = pair[1];
            target.DrawLine(segment.startPoint, segment.endPoint, &brush, 1.35, None);
        }
    };
    let bold = DWRITE_FONT_WEIGHT_BOLD;
    let medium = DWRITE_FONT_WEIGHT_MEDIUM;
    if f.compact() {
        panel(
            rect(1., 1., 42., 42.),
            21.,
            color(pick(0xf7faff, 0x152236), f.opacity),
            color(muted, 0.28),
        );
        panel(
            rect(14., 14., 16., 16.),
            8.,
            color(f.accent, 1.),
            color(0, 0.),
        );
        return Ok(());
    }
    if let Some(drawer) = &f.drawer {
        draw_drawer(
            &DrawerPaint {
                target,
                h,
                pick: &pick,
                panel: &panel,
                solid: &solid,
                line: &line,
                text: &text,
                text_right: &text_right,
                bold,
                medium,
                ink,
                muted,
                sky,
                green,
                amber,
                surface: pick(0xffffff, 0x1e293b),
                border: color(muted, 0.23),
                y: drawer.top as f32,
                fish: !drawer.debug && drawer.controls.len() == 4,
            },
            drawer,
            f,
        )?;
    }
    if let Some(panel_kind) = &f.panel {
        let accent = f.accent;
        panel(rect(14., 12., 9., 9.), 4.5, color(accent, 1.), color(0, 0.));
        text(&f.session, rect(31., 5., 306., 23.), 12., bold, ink, false)?;
        if !f.locked {
            line(&[(433., 17.), (433., 12.), (439., 12.), (439., 14.)], muted);
            panel(
                rect(431., 17., 11., 7.),
                2.,
                color(muted, 0.6),
                color(0, 0.),
            );
        }
        if f.locked {
            panel(rect(432., 16., 10., 8.), 2., color(muted, 1.), color(0, 0.));
            line(&[(434., 16.), (434., 12.), (440., 12.), (440., 16.)], muted);
        }
        if f.drawer.is_some() {
            line(&[(453., 18.), (457., 14.), (461., 18.)], muted);
        } else {
            line(&[(453., 14.), (457., 18.), (461., 14.)], muted);
        }
        match panel_kind {
            crate::Panel::Harvest { metrics } => {
                text(
                    &f.status,
                    rect(350., 6., 76., 21.),
                    10.,
                    medium,
                    accent,
                    true,
                )?;
                for (i, (label, value)) in metrics.iter().take(5).enumerate() {
                    let x = 14. + i as f32 * 92.;
                    text(label, rect(x, 32., 88., 16.), 10., medium, muted, false)?;
                    text(
                        value,
                        rect(x, 49., 88., 20.),
                        14.,
                        bold,
                        [accent, ink, 0xc084fc, amber, 0xf472b6][i],
                        false,
                    )?;
                }
            }
            crate::Panel::Debug { rows } => {
                text(
                    &f.detail,
                    rect(16., 27., 452., 20.),
                    11.,
                    medium,
                    muted,
                    false,
                )?;
                text(
                    &f.status,
                    rect(16., 48., 452., 19.),
                    10.,
                    bold,
                    accent,
                    false,
                )?;
                for (i, (entry, issue)) in rows.iter().enumerate() {
                    text(
                        entry,
                        rect(16., 73. + i as f32 * 22., 452., 21.),
                        10.,
                        medium,
                        if *issue { 0xfb7185 } else { ink },
                        false,
                    )?;
                }
            }
        }
        return Ok(());
    }
    let tint = pick(0x0f172a, 0xffffff);
    panel(
        rect(15., 9., 76., 19.),
        9.5,
        color(tint, 0.06),
        color(pick(0xcbd5e1, 0xffffff), if light { 0.8 } else { 0.14 }),
    );
    for (today, label, x) in [(false, "本次", 17.), (true, "今日", 53.)] {
        let area = rect(x, 11., 36., 15.);
        let selected = f.today == today;
        if selected {
            solid(area, 7.5, pick(0x0ea5e9, 0x38bdf8))
        }
        text(
            label,
            area,
            9.5,
            bold,
            if selected {
                pick(0xffffff, 0x020617)
            } else {
                pick(0x475569, 0xcbd5e1)
            },
            true,
        )?;
    }
    let mut right = 469.;
    for (s, rgb) in [
        (
            &f.delta,
            if f.delta.contains('-') {
                pick(0xbe123c, 0xfda4af)
            } else {
                green
            },
        ),
        (&f.version, pick(0x4338ca, 0xc7d2fe)),
    ] {
        if s.is_empty() {
            continue;
        }
        let w = (s
            .chars()
            .map(|c| if c.is_ascii() { 5.2 } else { 9. })
            .sum::<f32>()
            + 13.)
            .min(104.);
        let area = rect(right - w, 11., w, 15.);
        panel(area, 7.5, color(rgb, 0.14), color(rgb, 0.25));
        text(s, area, 8.5, bold, rgb, true)?;
        right -= w + 6.;
    }
    text(
        &f.session,
        rect(
            (right - 9.5 * f.session.chars().count() as f32).max(98.),
            9.,
            (right - 98.).min(9.5 * f.session.chars().count() as f32 + 1.),
            19.,
        ),
        9.5,
        medium,
        muted,
        true,
    )?;

    panel(
        rect(15., 34., 32., 32.),
        11.,
        color(sky, 0.15),
        color(sky, 0.35),
    );
    if f.scene == "beachcombing" {
        // Minimalist scallop shell emblem mirroring the fish glyph's crisp line-art style.
        line(
            &[
                (27.5, 55.5),
                (34.5, 55.5),
                (34.0, 53.5),
                (38.0, 50.0),
                (37.0, 46.2),
                (34.0, 44.3),
                (31.0, 43.8),
                (28.0, 44.3),
                (25.0, 46.2),
                (24.0, 50.0),
                (28.0, 53.5),
                (27.5, 55.5),
            ],
            sky,
        );
        line(&[(31.0, 53.5), (31.0, 44.0)], sky);
        line(&[(30.2, 53.5), (27.2, 45.2)], sky);
        line(&[(31.8, 53.5), (34.8, 45.2)], sky);
    } else {
        line(
            &[
                (27., 50.),
                (30., 47.),
                (33., 46.),
                (36., 47.5),
                (38., 50.),
                (36., 52.5),
                (33., 54.),
                (30., 53.),
                (27., 50.),
                (24., 47.),
                (24., 53.),
                (27., 50.),
            ],
            sky,
        );
        line(&[(33., 46.), (32., 50.), (33., 54.)], sky);
        solid(rect(34.5, 48.5, 1.5, 1.5), 0.75, sky);
    }
    panel(
        rect(40., 59., 8., 8.),
        4.,
        color(f.accent, 1.),
        color(0xffffff, 0.55),
    );
    let lock_x = if f.show_dot { 405. } else { 431. };
    let col = (lock_x - 12. - 55.) / 4.;
    for (i, rgb) in [ink, green, sky, amber].into_iter().enumerate() {
        let x = 55. + col * i as f32;
        text(
            &f.labels[i],
            rect(x, if i == 3 { 36. } else { 34. }, col - 3., 12.),
            9.5,
            medium,
            muted,
            false,
        )?;
        let value = &f.values[i];
        // Place the small unit on the value baseline rather than scaling the whole string.
        let split = match i {
            0 => value.find(|c: char| c.is_alphabetic()),
            1 | 2 => value.find('/'),
            _ => None,
        };
        let (number, unit) = value.split_at(split.unwrap_or(value.len()));
        let number_width = number
            .chars()
            .map(|c| match c {
                '—' => 14.,
                '.' | ',' => 4.,
                _ => 9.,
            })
            .sum::<f32>()
            .min(col - 24.);
        text(
            number,
            rect(
                x,
                if i == 3 { 50. } else { 48. },
                if unit.is_empty() {
                    col - 3.
                } else {
                    number_width + 2.
                },
                17.,
            ),
            if i == 3 { 13.5 } else { 14. },
            DWRITE_FONT_WEIGHT_EXTRA_BOLD,
            rgb,
            false,
        )?;
        if !unit.is_empty() {
            text(
                unit,
                rect(x + number_width + 2., 53., col - number_width - 3., 12.),
                9.5,
                medium,
                rgb,
                false,
            )?;
        }
    }
    let x = lock_x;
    let lock = if f.locked { amber } else { muted };
    if f.locked {
        panel(
            rect(x - 12., 38., 24., 24.),
            8.,
            color(amber, 0.2),
            color(0, 0.),
        )
    }
    panel(
        rect(x - 4.5, 49., 9., 6.),
        1.,
        color(0, 0.),
        color(lock, 1.),
    );
    line(
        &[
            (x - 2.5, 49.),
            (x - 2.5, 46.),
            (x - 1., 44.8),
            (x + 1., 44.8),
            (x + 2.5, 46.),
            (x + 2.5, if f.locked { 49. } else { 46.8 }),
        ],
        lock,
    );
    if f.show_dot {
        panel(
            rect(426., 45., 10., 10.),
            5.,
            color(0, 0.),
            color(muted, 1.),
        );
        solid(rect(429.5, 48.5, 3., 3.), 1.5, muted);
    }
    if f.drawer.is_some() {
        line(&[(453., 52.), (457., 48.), (461., 52.)], muted);
    } else {
        line(&[(453., 48.), (457., 52.), (461., 48.)], muted);
    }
    let y = 72.;
    let bar_h = (f.drawer.as_ref().map_or(h, |d| d.top as f32) - y - 11.).max(22.);
    let mid = y + bar_h * 0.5;
    let (bg, border) = if f.danger {
        (color(0xf43f5e, 0.18), color(0xfb7185, 0.6))
    } else if light {
        (color(0xffffff, 0.55), color(muted, 0.25))
    } else {
        (color(0xffffff, 0.06), color(0xffffff, 0.12))
    };
    panel(rect(15., y, 454., bar_h), 8., bg, border);
    let badge = (f
        .status
        .chars()
        .map(|c| if c.is_ascii() { 6. } else { 10. })
        .sum::<f32>()
        + 28.)
        .clamp(42., 160.);
    panel(
        rect(26., mid - 9., badge, 18.),
        9.,
        color(f.accent, 0.14),
        color(f.accent, 0.33),
    );
    solid(rect(35., mid - 3., 6., 6.), 3., f.accent);
    text(
        &f.status,
        rect(45., mid - 9., badge - 24., 18.),
        10.,
        bold,
        if light && !f.danger { ink } else { f.accent },
        false,
    )?;
    let (detail, meta) = f.detail.rsplit_once("  ").unwrap_or((&f.detail, ""));
    let meta_width = meta
        .chars()
        .map(|c| if c.is_ascii() { 6. } else { 10. })
        .sum::<f32>()
        .min(115.);
    text(
        meta,
        rect(458. - meta_width, mid - 7., meta_width, 14.),
        10.,
        medium,
        muted,
        true,
    )?;
    text(
        detail,
        rect(34. + badge, mid - 10., 416. - badge - meta_width, 20.),
        12.,
        medium,
        pick(0x334155, 0xe2e8f0),
        false,
    )?;
    if f.progress > 0. {
        solid(
            rect(21., y + bar_h - 2., 442. * f.progress.min(1.), 2.),
            1.,
            f.accent,
        )
    }
    Ok(())
}
type LinePainter<'a> = dyn Fn(&[(f32, f32)], u32) + 'a;
type TextPainter<'a> =
    dyn Fn(&str, D2D_RECT_F, f32, DWRITE_FONT_WEIGHT, u32, bool) -> Result<()> + 'a;
type RightTextPainter<'a> =
    dyn Fn(&str, D2D_RECT_F, f32, DWRITE_FONT_WEIGHT, u32) -> Result<()> + 'a;
struct DrawerPaint<'a> {
    target: &'a ID2D1RenderTarget,
    h: f32,
    pick: &'a dyn Fn(u32, u32) -> u32,
    panel: &'a dyn Fn(D2D_RECT_F, f32, D2D1_COLOR_F, D2D1_COLOR_F),
    solid: &'a dyn Fn(D2D_RECT_F, f32, u32),
    line: &'a LinePainter<'a>,
    text: &'a TextPainter<'a>,
    text_right: &'a RightTextPainter<'a>,
    bold: DWRITE_FONT_WEIGHT,
    medium: DWRITE_FONT_WEIGHT,
    ink: u32,
    muted: u32,
    sky: u32,
    green: u32,
    amber: u32,
    surface: u32,
    border: D2D1_COLOR_F,

    y: f32,
    fish: bool,
}
fn draw_strategy(
    ctx: &DrawerPaint<'_>,
    drawer: &crate::Drawer,
    s: &crate::StrategyPanel,
) -> Result<()> {
    let DrawerPaint {
        pick,
        panel,
        line,
        text,
        bold,
        medium,
        ink,
        muted,
        sky,
        y,
        ..
    } = *ctx;
    let teal = pick(0x125e5c, 0x80e8db);
    let chip = |name: &str, area, selected| {
        if selected {
            panel(area, 10., color(sky, 0.11), color(0, 0.));
        }
        text(
            name,
            area,
            9.8,
            bold,
            if selected { sky } else { muted },
            true,
        )
    };
    let width = (360 / s.scopes.len().max(1)).min(96) as f32;
    for (i, name) in s.scopes.iter().enumerate() {
        chip(
            name,
            rect(15. + i as f32 * width, y + 46., width - 2., 23.),
            s.scope == i,
        )?;
    }
    panel(
        rect(382., y + 45., 87., 25.),
        12.,
        color(muted, 0.1),
        color(0, 0.),
    );
    for (i, default_name) in ["效率", "上鱼率"].iter().enumerate() {
        let name = if s.goal_labels[i].is_empty() {
            *default_name
        } else {
            s.goal_labels[i].as_str()
        };
        chip(
            name,
            rect(383. + i as f32 * 43., y + 46., 42., 23.),
            s.goal == i,
        )?;
    }
    panel(
        rect(15., y + 77., 454., 69.),
        14.,
        color(0x14b8a6, 0.09),
        color(0x14b8a6, 0.36),
    );
    let v = y + 88.;
    line(
        &[
            (31., v),
            (38., v),
            (37., v + 5.),
            (34.5, v + 7.),
            (32., v + 5.),
            (31., v),
        ],
        teal,
    );
    line(&[(34.5, v + 7.), (34.5, v + 10.)], teal);
    line(&[(31., v + 10.), (38., v + 10.)], teal);
    line(
        &[(31., v + 1.), (28., v + 1.), (30., v + 4.), (32., v + 4.)],
        teal,
    );
    line(
        &[(38., v + 1.), (41., v + 1.), (39., v + 4.), (37., v + 4.)],
        teal,
    );
    text(
        &s.header[0],
        rect(45., y + 83., 185., 20.),
        10.,
        bold,
        teal,
        false,
    )?;
    text(
        &s.header[1],
        rect(255., y + 83., 204., 20.),
        10.,
        bold,
        teal,
        true,
    )?;
    text(
        &s.header[2],
        rect(28., y + 102., 312., 21.),
        12.,
        bold,
        teal,
        false,
    )?;
    text(
        &s.header[3],
        rect(344., y + 102., 114., 21.),
        12.,
        bold,
        teal,
        true,
    )?;
    text(
        &s.header[4],
        rect(28., y + 122., 428., 18.),
        10.,
        medium,
        teal,
        false,
    )?;
    for (i, name) in s.views.iter().enumerate() {
        chip(
            name,
            rect(15. + 40. * i as f32, y + 153., 38., 22.),
            s.view == i,
        )?;
    }
    {
        text(
            if s.view == 0 {
                "各项最高值 · 含小样本"
            } else {
                "按所选指标排序"
            },
            rect(319., y + 153., 150., 22.),
            10.,
            medium,
            muted,
            true,
        )?;
    }
    panel(
        rect(15., y + 181., 454., 134.),
        13.,
        color(muted, 0.075),
        color(0, 0.),
    );
    if s.rows.is_empty() {
        text(
            "暂无完整记录",
            rect(25., y + 224., 434., 28.),
            11.,
            medium,
            muted,
            true,
        )?;
    }
    for (i, row) in s.rows.iter().enumerate() {
        let top = y + 181. + 26.8 * i as f32;
        if i > 0 {
            panel(
                rect(23., top, 438., 1.),
                0.,
                color(muted, 0.16),
                color(0, 0.),
            );
        }
        text(&row[0], rect(23., top, 34., 26.), 9.5, medium, muted, false)?;
        text(
            &row[1],
            rect(58., top, if s.view == 0 { 276. } else { 214. }, 26.),
            10.,
            bold,
            ink,
            false,
        )?;
        text(
            &row[2],
            rect(
                if s.view == 0 { 335. } else { 273. },
                top,
                if s.view == 0 { 44. } else { 106. },
                26.,
            ),
            9.5,
            medium,
            muted,
            true,
        )?;
        text(&row[3], rect(379., top, 84., 26.), 10., bold, ink, true)?;
    }
    text(
        &s.minimum,
        rect(15., y + 318., 407., 22.),
        9.4,
        medium,
        muted,
        false,
    )?;
    text(
        &drawer.more,
        rect(427., y + 318., 42., 22.),
        9.5,
        bold,
        sky,
        true,
    )?;

    Ok(())
}
fn draw_versions(
    ctx: &DrawerPaint<'_>,
    drawer: &crate::Drawer,
    versions: &crate::VersionList,
) -> Result<()> {
    let DrawerPaint {
        target,
        h,
        pick,
        panel,
        text,
        bold,
        medium,
        ink,
        muted,
        sky,
        green,
        amber,
        y,
        ..
    } = *ctx;
    let card = |a| (ctx.panel)(a, 13., color(ctx.surface, 0.45), ctx.border);
    text(
        &format!("版本对比 ({}个版本)", versions.count),
        rect(16., y + 42., 210., 23.),
        10.5,
        bold,
        ink,
        false,
    )?;
    let mode_labels: Vec<&str> = if versions.modes.is_empty() {
        vec!["全部", "海岸", "街市", "鱼塘", "定点", "常驻"]
    } else {
        versions.modes.iter().map(String::as_str).collect()
    };
    let mode_start = 469. - 35. * mode_labels.len() as f32;
    for (i, name) in mode_labels.iter().enumerate() {
        let area = rect(mode_start + 35. * i as f32, y + 45., 33., 18.);
        if drawer.mode == i {
            panel(area, 7., color(sky, 0.12), color(sky, 0.18));
        }
        text(
            name,
            area,
            9.5,
            bold,
            if drawer.mode == i { sky } else { muted },
            true,
        )?;
    }
    for (i, v) in versions.cards.iter().enumerate() {
        let top = y + 71. + 76. * i as f32;
        card(rect(15., top, 454., 70.));
        text(
            &v.title,
            rect(26., top + 3., 100., 23.),
            11.,
            bold,
            if v.best { amber } else { sky },
            false,
        )?;
        text(
            &v.summary,
            rect(128., top + 3., 155., 23.),
            10.,
            medium,
            muted,
            false,
        )?;
        text(
            &v.rate,
            rect(284., top + 3., 83., 23.),
            12.,
            bold,
            ink,
            true,
        )?;
        if let Some(delta) = v.delta {
            let rgb = if delta < 0. {
                pick(0xd61b53, 0xff849e)
            } else if delta > 0. {
                green
            } else {
                muted
            };
            let area = rect(375., top + 6., 80., 17.);
            panel(area, 8., color(rgb, 0.12), color(rgb, 0.2));
            text(&format!("{delta:+.1}%"), area, 10., bold, rgb, true)?;
        }
        panel(
            rect(26., top + 30., 430., 6.),
            3.,
            color(muted, 0.18),
            color(0, 0.),
        );
        gradient(
            target,
            rect(26., top + 30., 430. * v.fraction, 6.),
            if v.best { amber } else { sky },
            0x38dbab,
            false,
        )?;
        text(
            &v.detail,
            rect(26., top + 39., 356., 25.),
            10.,
            medium,
            ink,
            false,
        )?;
        if v.best {
            text(
                "效率最佳",
                rect(382., top + 39., 74., 25.),
                10.,
                bold,
                amber,
                true,
            )?;
        }
    }
    text(
        &drawer.more,
        rect(399., h - 29., 72., 24.),
        11.,
        bold,
        sky,
        true,
    )?;

    Ok(())
}
fn draw_history(
    ctx: &DrawerPaint<'_>,
    drawer: &crate::Drawer,
    history: &crate::History,
) -> Result<()> {
    let DrawerPaint {
        target,
        h,
        pick,
        panel,
        solid,
        text,
        bold,
        medium,
        ink,
        muted,
        sky,
        green,
        amber,
        y,
        ..
    } = *ctx;
    let card = |a| (ctx.panel)(a, 13., color(ctx.surface, 0.45), ctx.border);
    let purple = pick(0x9333ea, 0xd8b4fe);
    let red = pick(0xd61b53, 0xff849e);
    let tint = |area, rgb| panel(area, 7., color(rgb, 0.12), color(rgb, 0.18));
    text(
        &format!("单次场次对比 ({}场)", history.count),
        rect(16., y + 42., 141., 23.),
        10.5,
        bold,
        ink,
        false,
    )?;
    let extra = h > 555.;
    if !drawer.metrics.is_empty() {
        text(
            if extra {
                "收起指标  −"
            } else {
                "更多指标  +"
            },
            rect(160., y + 42., 88., 23.),
            9.,
            medium,
            muted,
            true,
        )?;
    }
    let mode_labels: Vec<&str> = if history.modes.is_empty() {
        vec!["全部", "海岸", "街市", "鱼塘", "定点", "常驻"]
    } else {
        history.modes.iter().map(String::as_str).collect()
    };
    let mode_start = 469. - 35. * mode_labels.len() as f32;
    for (i, name) in mode_labels.iter().enumerate() {
        let area = rect(mode_start + 35. * i as f32, y + 45., 33., 18.);
        if history.mode == i {
            tint(area, sky);
        }
        text(
            name,
            area,
            9.5,
            bold,
            if history.mode == i { sky } else { muted },
            true,
        )?;
    }
    card(rect(15., y + 71., 454., 128.));
    let rate_unit = if history.unit.is_empty() {
        "条/时"
    } else {
        history.unit.as_str()
    };
    text(
        &format!("近期场次效率 ({rate_unit}) · 点击柱子设为对比项 B"),
        rect(26., y + 76., 300., 20.),
        9.5,
        medium,
        muted,
        false,
    )?;
    if history.average > 0. {
        text(
            &format!("均效 {:.1}/时", history.average),
            rect(355., y + 76., 106., 20.),
            10.,
            bold,
            amber,
            true,
        )?;
    }
    let peak = history
        .recent
        .iter()
        .fold(history.average, |m, b| m.max(b.cph));
    let max = (peak * 1.15 / 10.).ceil().max(1.) * 10.;
    let slot = 438. / history.recent.len().max(1) as f32;
    for (i, bar) in history.recent.iter().enumerate() {
        let x = 23. + slot * i as f32;
        let rgb = if bar.key == 0 {
            sky
        } else if bar.selected {
            purple
        } else if bar.cph >= history.average {
            green
        } else {
            muted
        };
        let value = if bar.cph > 0. {
            format!("{:.0}", bar.cph.round())
        } else {
            "—".into()
        };
        text(&value, rect(x, y + 98., slot, 17.), 9., bold, rgb, true)?;
        let height = 65. * bar.cph / max;
        if height > 0. {
            let width = (slot * 0.6).min(40.);
            let left = x + (slot - width) / 2.;
            let top = y + 180. - height;
            let start = if bar.key == 0 {
                0x4dc8ff
            } else if bar.selected {
                0xe879f9
            } else if bar.cph >= history.average {
                0x34d399
            } else {
                0x94a3b8
            };
            gradient(target, rect(left, top, width, height), start, rgb, true)?;
        }
        let label = if bar.key == 0 {
            "本次 A"
        } else if bar.selected {
            "B对比"
        } else {
            &bar.time
        };
        text(label, rect(x, y + 180., slot, 15.), 8.5, bold, rgb, true)?;
    }
    if history.average > 0. {
        for i in 0..73 {
            solid(
                rect(
                    23. + i as f32 * 6.,
                    y + 180. - 65. * history.average / max,
                    3.,
                    1.,
                ),
                0.,
                amber,
            );
        }
    }
    card(rect(15., y + 207., 454., h - y - 219.));
    if drawer.metrics.is_empty() {
        if let Some((label, _)) = drawer.rows.first() {
            text(
                label,
                rect(25., y + 220., 430., 38.),
                11.,
                medium,
                muted,
                true,
            )?;
        }
    }
    for (i, [name, version]) in history.names.iter().take(2).enumerate() {
        let x = 26. + i as f32 * 183.;
        let rgb = if i == 0 { sky } else { purple };
        tint(rect(x, y + 216., 15., 16.), rgb);
        text(
            if i == 0 { "A" } else { "B" },
            rect(x, y + 216., 15., 16.),
            9.,
            bold,
            rgb,
            true,
        )?;
        text(
            name,
            rect(x + 18., y + 214., 69., 20.),
            9.5,
            bold,
            ink,
            false,
        )?;
        if !version.is_empty() {
            tint(rect(x + 88., y + 216., 79., 16.), rgb);
            text(
                version,
                rect(x + 88., y + 216., 79., 16.),
                9.,
                bold,
                rgb,
                true,
            )?;
        }
    }
    if history.best != 0 {
        tint(rect(392., y + 216., 66., 16.), amber);
        text(
            "对比最佳",
            rect(392., y + 216., 66., 16.),
            9.,
            bold,
            amber,
            true,
        )?;
    }
    for (i, m) in drawer
        .metrics
        .iter()
        .take(if extra { 6 } else { 4 })
        .enumerate()
    {
        let cy = y + 255. + i as f32 * 36.;
        text(
            m.label,
            rect(25., cy - 10., 52., 20.),
            9.5,
            bold,
            muted,
            false,
        )?;
        for j in 0..2 {
            let v = cy - 8. + 16. * j as f32;
            let rgb = if j == 0 { sky } else { purple };
            panel(
                rect(78., v - 2.5, 251., 5.),
                2.5,
                color(muted, 0.20),
                color(0, 0.),
            );
            if m.bars[j] > 0. {
                gradient(
                    target,
                    rect(78., v - 2.5, m.bars[j] * 2.51, 5.),
                    rgb,
                    if j == 0 { 0x56deff } else { 0xe879f9 },
                    false,
                )?;
            }
            text(
                &m.values[j],
                rect(331., v - 8., 65., 16.),
                9.5,
                bold,
                rgb,
                true,
            )?;
        }
        let rgb = if m.improvement > 0. {
            green
        } else if m.improvement < 0. {
            red
        } else {
            muted
        };
        let area = rect(396., cy - 8., 63., 16.);
        tint(area, rgb);
        let arrow = if m.delta.starts_with('+') {
            "↗ "
        } else if m.delta.starts_with('-') {
            "↘ "
        } else {
            ""
        };
        text(&format!("{arrow}{}", m.delta), area, 9., bold, rgb, true)?;
    }
    text(
        &drawer.more,
        rect(401., h - 29., 55., 16.),
        9.,
        medium,
        sky,
        true,
    )?;

    Ok(())
}
fn draw_species_panel(
    ctx: &DrawerPaint<'_>,
    drawer: &crate::Drawer,
    sp: &crate::SpeciesPanel,
) -> Result<()> {
    let DrawerPaint {
        h,
        pick,
        panel,
        solid,
        text,
        text_right,
        bold,
        medium,
        ink,
        muted,
        sky,
        amber,
        surface,
        border,
        y,
        ..
    } = *ctx;
    let card = |a| (ctx.panel)(a, 13., color(surface, 0.45), border);
    let fuchsia = pick(0xc026d3, 0xe879f9);
    let fuchsia_ink = pick(0x86198f, 0xf5d0fe);
    let gold_ink = pick(0xb45309, 0xfde68a);
    let purple = pick(0x9333ea, 0xc084fc);
    let purple_ink = pick(0x6b21a8, 0xe9d5ff);

    // Main structured species card
    card(rect(15., y + 191., 454., 178.));

    // Header: title + "(N 种 · M 只)" meta
    let title_w = (sp
        .title
        .chars()
        .map(|c| if c.is_ascii() { 6. } else { 10.8 })
        .sum::<f32>()
        + 4.)
        .clamp(48., 118.);
    text(
        &sp.title,
        rect(25., y + 197., title_w, 20.),
        10.5,
        bold,
        ink,
        false,
    )?;
    if !sp.meta.is_empty() {
        text(
            &format!("({})", sp.meta),
            rect(25. + title_w + 2., y + 198., 196. - title_w, 19.),
            9.,
            medium,
            muted,
            false,
        )?;
    }

    // 4 rarity filter pills: 全部 | 焕彩 N | 金 N | 紫 N
    let pill_specs = [
        (224., 44., sky),
        (271., 62., fuchsia),
        (336., 58., amber),
        (397., 62., purple),
    ];
    for (i, (px, pw, rgb)) in pill_specs.into_iter().enumerate() {
        let active = sp.filter as usize == i;
        let area = rect(px, y + 198., pw, 18.);
        if active {
            panel(area, 9., color(rgb, 0.18), color(rgb, 0.42));
        } else {
            panel(area, 9., color(muted, 0.08), color(0, 0.));
        }
        let label = sp.filters.get(i).map(String::as_str).unwrap_or_default();
        let pill_font = if label.chars().count() > 6 { 7.8 } else { 9. };
        text(
            label,
            area,
            pill_font,
            bold,
            if active { rgb } else { muted },
            true,
        )?;
    }

    // Multi-segment rarity proportion bar (radiant / gold / purple / normal)
    let bar_x = 25.;
    let bar_y = y + 222.;
    let bar_w = 434.;
    panel(
        rect(bar_x, bar_y, bar_w, 5.),
        2.5,
        color(muted, 0.16),
        color(0, 0.),
    );
    let total_count: u64 = sp.counts.iter().sum();
    if total_count > 0 {
        let seg_colors = [fuchsia, amber, purple, muted];
        let mut widths = [0.0f32; 4];
        let mut active_indices = Vec::new();
        for (i, &c) in sp.counts.iter().enumerate() {
            if c > 0 {
                let min_w = if i < 3 { 10.0 } else { 4.0 };
                widths[i] = (bar_w * c as f32 / total_count as f32).max(min_w);
                active_indices.push(i);
            }
        }
        let gap = 2.0;
        let avail_w = (bar_w - gap * active_indices.len().saturating_sub(1) as f32).max(4.);
        let sum_w: f32 = widths.iter().sum();
        if sum_w > 0. {
            let scale = avail_w / sum_w;
            for w in &mut widths {
                *w *= scale;
            }
        }
        let mut cursor = bar_x;
        for (pos, &i) in active_indices.iter().enumerate() {
            let mut w = widths[i];
            if pos + 1 == active_indices.len() {
                w = (bar_x + bar_w - cursor).max(2.);
            }
            let alpha = if i == 3 { 0.58 } else { 0.95 };
            panel(
                rect(cursor, bar_y, w, 5.),
                2.5,
                color(seg_colors[i], alpha),
                color(0, 0.),
            );
            cursor += w + gap;
        }
    }

    // 2-column structured species grid (5 visible rows × 2 columns = 10 items)
    if sp.items.is_empty() {
        let msg = if total_count == 0 {
            &sp.empty
        } else {
            &sp.empty_filter
        };
        text(msg, rect(25., y + 274., 434., 42.), 10.5, medium, muted, true)?;
    } else {
        let col_x = [25., 246.];
        let cell_w = 213.;
        let cell_h = 22.;
        for (idx, item) in sp.items.iter().take(10).enumerate() {
            let row_idx = idx / 2;
            let col_idx = idx % 2;
            let cx = col_x[col_idx];
            let ry = y + 234. + row_idx as f32 * 25.4;
            let cy = ry + cell_h * 0.5;
            let (cell_bg, cell_edge, dot_rgb, name_rgb) = if item.radiant {
                (
                    color(0xd946ef, pick(10, 15) as f32 / 100.),
                    color(fuchsia, 0.42),
                    fuchsia,
                    fuchsia_ink,
                )
            } else if item.rarity == "gold" {
                (
                    color(0xf59e0b, pick(7, 9) as f32 / 100.),
                    color(amber, 0.22),
                    amber,
                    gold_ink,
                )
            } else if item.rarity == "purple" {
                (
                    color(0xa855f7, pick(7, 9) as f32 / 100.),
                    color(purple, 0.22),
                    purple,
                    purple_ink,
                )
            } else {
                (
                    color(muted, pick(7, 8) as f32 / 100.),
                    color(muted, 0.12),
                    sky,
                    ink,
                )
            };
            panel(rect(cx, ry, cell_w, cell_h), 7., cell_bg, cell_edge);
            if item.radiant {
                panel(
                    rect(cx + 5., cy - 5., 10., 10.),
                    5.,
                    color(fuchsia, 0.28),
                    color(0, 0.),
                );
            }
            solid(rect(cx + 7., cy - 3., 6., 6.), 3., dot_rgb);

            let badge_width = |tag: &str, min_w: f32, max_w: f32| {
                (tag.chars()
                    .map(|c| if c.is_ascii() { 5.2 } else { 9.5 })
                    .sum::<f32>()
                    + 8.)
                    .clamp(min_w, max_w)
            };
            let name_left = if item.radiant {
                let tag = if sp.radiant_badge.is_empty() {
                    "焕彩"
                } else {
                    sp.radiant_badge.as_str()
                };
                let badge_w = badge_width(tag, 26., 44.);
                let badge_rect = rect(cx + 17., ry + 4., badge_w, 14.5);
                panel(badge_rect, 4., color(fuchsia, 0.24), color(fuchsia, 0.4));
                text(tag, badge_rect, 7.6, bold, fuchsia_ink, true)?;
                cx + 20. + badge_w
            } else {
                cx + 17.
            };
            let count_x = cx + 126.;
            text(
                &item.name,
                rect(name_left, ry, (count_x - name_left - 2.).max(32.), cell_h),
                9.8,
                bold,
                name_rgb,
                false,
            )?;
            text_right(
                &format!("×{}", item.count),
                rect(count_x, ry, 31., cell_h),
                9.5,
                bold,
                if item.radiant { fuchsia_ink } else { ink },
            )?;
            let priced = item.revenue.starts_with('≈');
            text_right(
                &item.revenue,
                rect(cx + 158., ry, 49., cell_h),
                9.2,
                bold,
                if priced { amber } else { muted },
            )?;
        }
    }

    // Bottom summary bar: [最新] time [焕彩] name   |   catchRate summary   |   更多
    let badge_width = |tag: &str, min_w: f32, max_w: f32| {
        (tag.chars()
            .map(|c| if c.is_ascii() { 5.2 } else { 9.5 })
            .sum::<f32>()
            + 8.)
            .clamp(min_w, max_w)
    };
    let fy = h - 29.;
    if !sp.latest_name.is_empty() {
        let latest_tag = if sp.latest_badge.is_empty() {
            "最新"
        } else {
            sp.latest_badge.as_str()
        };
        let lb_w = badge_width(latest_tag, 28., 48.);
        let badge = rect(18., fy + 3., lb_w, 15.);
        panel(badge, 4., color(amber, 0.18), color(amber, 0.34));
        text(latest_tag, badge, 8.2, bold, amber, true)?;
        let mut nx = 18. + lb_w + 4.;
        if !sp.latest_time.is_empty() {
            text(&sp.latest_time, rect(nx, fy, 33., 21.), 9.2, medium, muted, false)?;
            nx += 35.;
        }
        if sp.latest_radiant {
            let tag = if sp.radiant_badge.is_empty() {
                "焕彩"
            } else {
                sp.radiant_badge.as_str()
            };
            let rb_w = badge_width(tag, 26., 44.);
            let rb = rect(nx, fy + 3., rb_w, 15.);
            panel(rb, 4., color(fuchsia, 0.24), color(fuchsia, 0.4));
            text(tag, rb, 7.6, bold, fuchsia_ink, true)?;
            nx += rb_w + 4.;
        }
        let latest_rgb = if sp.latest_radiant {
            fuchsia_ink
        } else if sp.latest_rarity == "gold" {
            gold_ink
        } else if sp.latest_rarity == "purple" {
            purple_ink
        } else {
            ink
        };
        text(
            &sp.latest_name,
            rect(nx, fy, (242. - nx).max(40.), 21.),
            9.5,
            bold,
            latest_rgb,
            false,
        )?;
    }
    if !sp.summary.is_empty() {
        text_right(
            &sp.summary,
            rect(244., fy, 166., 21.),
            9.2,
            medium,
            muted,
        )?;
    }
    text(&drawer.more, rect(416., fy, 52., 21.), 10., bold, sky, true)?;
    Ok(())
}

fn draw_trend_and_rows(ctx: &DrawerPaint<'_>, drawer: &crate::Drawer) -> Result<()> {
    let DrawerPaint {
        h,
        panel,
        solid,
        line,
        text,
        bold,
        medium,
        ink,
        muted,
        sky,
        green,
        surface,
        border,
        y,
        fish,
        ..
    } = *ctx;
    let card = |a| (ctx.panel)(a, 13., color(ctx.surface, 0.45), ctx.border);
    let trend = fish && drawer.controls[0].1;
    let footer = if fish { h - 29. } else { y + 2. };
    if !(trend && drawer.species.is_some()) {
        text(
            &drawer.more,
            rect(399., footer, 72., 24.),
            11.,
            bold,
            sky,
            true,
        )?;
    }
    if trend {
        card(rect(15., y + 44., 454., 142.));
        text(
            &drawer.trend_title,
            rect(29., y + 47., 105., 20.),
            11.,
            bold,
            ink,
            false,
        )?;
        let palette = [0x34d399, 0x38bdf8, 0xfbbf24, 0xfb7185];
        for (i, label) in drawer.trend_labels.iter().take(4).enumerate() {
            let x = 134. + 84. * i as f32;
            let active = drawer.hidden & (1 << i) == 0;
            panel(rect(x, y + 49., 79., 17.), 8., color(surface, 0.6), border);
            solid(
                rect(x + 6., y + 55., 6., 6.),
                3.,
                if active { palette[i] } else { muted },
            );
            text(
                label,
                rect(x + 12., y + 48., 66., 18.),
                if label.chars().count() > 10 { 8. } else { 9. },
                medium,
                if active { ink } else { muted },
                true,
            )?;
        }
        let pts = &drawer.trend;
        if pts.is_empty() {
            text(
                &drawer.trend_empty,
                rect(24., y + 90., 436., 62.),
                11.,
                medium,
                muted,
                true,
            )?;
        } else {
            let rate =
                (pts.iter().fold(10_f32, |m, p| m.max(p[1]).max(p[2])) * 1.15 / 10.).ceil() * 10.;
            let count =
                (pts.iter().fold(6_f32, |m, p| m.max(p[3]).max(p[4])) * 1.18 / 5.).ceil() * 5.;
            for n in 0..=2 {
                let a = n as f32 / 2.;
                let gy = y + 153. - a * 75.;
                panel(rect(61., gy, 362., 1.), 0., border, color(0, 0.));
                for (x, peak) in [(20., rate), (424., count)] {
                    text(
                        &format!("{:.0}", a * peak),
                        rect(x, gy - 8., 38., 16.),
                        9.,
                        medium,
                        muted,
                        true,
                    )?;
                }
            }
            let px = |i: usize| {
                if pts.len() == 1 {
                    242.
                } else {
                    61. + 362. * i as f32 / (pts.len() - 1) as f32
                }
            };
            for (i, p) in pts.iter().enumerate() {
                text(
                    &format!("{:02}:00", p[0] as u32),
                    rect(px(i) - 18., y + 156., 36., 17.),
                    9.,
                    medium,
                    muted,
                    true,
                )?;
            }
            for (k, &rgb) in palette.iter().enumerate() {
                if drawer.hidden & (1 << k) != 0 {
                    continue;
                }
                let mut prev = None;
                for (i, p) in pts.iter().enumerate() {
                    let x = px(i);
                    let v = y + 153. - 75. * p[k + 1] / if k < 2 { rate } else { count };
                    if let Some((a, b)) = prev {
                        let mut last = (a, b);
                        for j in 1..=12 {
                            let t = j as f32 / 12.;
                            let next = (a + (x - a) * t, b + (v - b) * t * t * (3. - 2. * t));
                            line(&[last, next], rgb);
                            last = next;
                        }
                    }
                    solid(rect(x - 2., v - 2., 4., 4.), 2., rgb);
                    prev = Some((x, v));
                }
            }
            if let Some(i) = drawer.point.filter(|i| *i < pts.len()) {
                let p = pts[i];
                line(&[(px(i), y + 72.), (px(i), y + 155.)], muted);
                let left = if px(i) < 242. { 164. } else { 20. };
                panel(
                    rect(left, y + 76., 300., 46.),
                    8.,
                    color(surface, 0.98),
                    border,
                );
                text(
                    &format!("{:02}:00", p[0] as u32),
                    rect(left + 2., y + 77., 42., 44.),
                    10.,
                    bold,
                    ink,
                    true,
                )?;
                for k in 0..4 {
                    let label = drawer.trend_labels.get(k).map_or("", String::as_str);
                    let value = if k < 2 {
                        format!("{:.1}{}", p[k + 1], drawer.unit)
                    } else {
                        p[k + 1].to_string()
                    };
                    text(
                        &format!("{label} {value}"),
                        rect(
                            left + 45. + (k % 2) as f32 * 126.,
                            y + 77. + (k / 2) as f32 * 22.,
                            125.,
                            21.,
                        ),
                        9.,
                        bold,
                        ink,
                        true,
                    )?;
                }
            }
        }
        if let Some(sp) = &drawer.species {
            return draw_species_panel(ctx, drawer, sp);
        }
        text(
            drawer.filters.first().map_or("", String::as_str),
            rect(20., y + 190., 430., 22.),
            11.,
            bold,
            ink,
            false,
        )?;
    } else if fish || drawer.debug {
        let w = 454. / drawer.filters.len().max(1) as f32;
        for (i, label) in drawer.filters.iter().enumerate() {
            let a = rect(
                15. + i as f32 * w,
                y + if fish { 42. } else { 34. },
                w - 3.,
                23.,
            );
            panel(a, 10., color(muted, 0.12), border);
            text(label, a, 10., medium, ink, true)?;
        }
    }
    let top = y + if trend {
        215.
    } else if fish || drawer.debug {
        69.
    } else {
        33.
    };
    let show_detail = drawer.debug && drawer.selection.is_some();
    if fish || drawer.debug {
        card(rect(
            15.,
            top - 3.,
            454.,
            h - top - if show_detail { 105. } else { 27. },
        ));
    }
    if let Some((title, detail)) = &drawer.selection {
        card(rect(15., h - 98., 454., 67.));
        text(title, rect(26., h - 92., 432., 24.), 11., bold, ink, false)?;
        text(
            detail,
            rect(26., h - 67., 432., 24.),
            10.,
            medium,
            muted,
            false,
        )?;
    }
    for (i, (label, warn)) in drawer.rows.iter().enumerate() {
        let ry = top + i as f32 * 23.;
        if drawer.selection.as_ref().is_some_and(|s| s.0 == *label) {
            panel(
                rect(18., ry, 448., 22.),
                7.,
                color(green, 0.12),
                color(green, 0.30),
            );
        } else if i % 2 == 1 {
            panel(
                rect(18., ry, 448., 22.),
                6.,
                color(muted, 0.06),
                color(0, 0.),
            );
        }
        text(
            label,
            rect(23., ry, 438., 22.),
            11.,
            medium,
            if *warn { 0xf97373 } else { ink },
            false,
        )?;
    }
    text(
        &drawer.status,
        rect(
            if fish { 152. } else { 16. },
            h - 23.,
            if fish { 110. } else { 452. },
            18.,
        ),
        10.,
        medium,
        muted,
        true,
    )?;

    Ok(())
}

fn draw_drawer(ctx: &DrawerPaint<'_>, drawer: &crate::Drawer, f: &Capsule) -> Result<()> {
    let DrawerPaint {
        y,
        fish,
        panel,
        muted,
        border,
        pick,
        sky,
        line,
        solid,
        text,
        bold,
        ink,
        surface,
        ..
    } = *ctx;
    let width = if fish {
        113.5
    } else {
        306. / drawer.controls.len().max(1) as f32
    };
    if fish {
        panel(
            rect(15., y + 8., 454., 29.),
            12.,
            color(muted, 0.13),
            border,
        );
    }
    for (i, (label, selected)) in drawer.controls.iter().enumerate() {
        let area = rect(
            if fish { 18. } else { 10. } + i as f32 * width,
            y + if fish { 11. } else { 5. },
            width - 6.,
            22.,
        );
        if *selected {
            panel(area, 10., color(pick(0xffffff, 0x334155), 0.96), border);
        }
        let rgb = if *selected { sky } else { muted };
        if fish {
            let x = 45. + i as f32 * width;
            let v = y + 22.;
            match i {
                0 => line(
                    &[
                        (x, v + 3.),
                        (x + 4., v - 1.),
                        (x + 7., v + 1.),
                        (x + 11., v - 4.),
                    ],
                    rgb,
                ),
                1 => {
                    line(
                        &[
                            (x, v - 3.),
                            (x + 4., v - 3.),
                            (x + 4., v + 3.),
                            (x + 10., v + 3.),
                        ],
                        rgb,
                    );
                    for a in [x, x + 10.] {
                        solid(
                            rect(a - 2., v + if a == x { -5. } else { 1. }, 4., 4.),
                            2.,
                            rgb,
                        );
                    }
                }
                2 => {
                    line(
                        &[
                            (x, v - 1.),
                            (x + 5., v - 4.),
                            (x + 10., v - 1.),
                            (x + 5., v + 2.),
                            (x, v - 1.),
                        ],
                        rgb,
                    );
                    line(&[(x, v + 2.), (x + 5., v + 5.), (x + 10., v + 2.)], rgb);
                }
                _ => line(
                    &[
                        (x, v + 3.),
                        (x + 8., v + 3.),
                        (x + 8., v),
                        (x + 2., v),
                        (x + 2., v - 4.),
                        (x + 10., v - 4.),
                    ],
                    rgb,
                ),
            }
            text(
                label,
                rect(x + 14., v - 11., 53., 22.),
                10.,
                bold,
                rgb,
                true,
            )?;
        } else {
            text(label, area, 10., bold, rgb, true)?;
        }
    }
    if let Some(s) = &drawer.strategy {
        draw_strategy(ctx, drawer, s)?;
    } else if let Some(versions) = &drawer.versions {
        draw_versions(ctx, drawer, versions)?;
    } else if let Some(history) = &drawer.history {
        draw_history(ctx, drawer, history)?;
    } else {
        draw_trend_and_rows(ctx, drawer)?;
    }
    if drawer.menu {
        panel(
            rect(18., y + 4., 448., 36.),
            12.,
            color(surface, 1.),
            border,
        );
        let labels = if drawer.more.chars().any(|c| ('一'..='鿿').contains(&c)) {
            [
                "返回顶部",
                if f.locked { "解锁" } else { "锁定" },
                "收起",
                "关闭菜单",
            ]
        } else {
            [
                "Top",
                if f.locked { "Unlock" } else { "Lock" },
                "Collapse",
                "Close",
            ]
        };
        for (i, label) in labels.iter().enumerate() {
            text(
                label,
                rect(18. + i as f32 * 112., y + 4., 112., 36.),
                11.,
                bold,
                ink,
                true,
            )?;
        }
    }
    if let Some(t) = drawer.scrollbar() {
        // Match the transparent track and neutral thumb of the WebView theme.
        // Keep the pointer target wider than the visual mark.
        let (width, alpha) = if drawer.scroll_hover {
            (4., 0.64)
        } else {
            (2., 0.24)
        };
        panel(
            rect(472. - width / 2., t.thumb, width, t.length),
            width / 2.,
            color(muted, alpha),
            color(0, 0.),
        );
    }

    Ok(())
}
