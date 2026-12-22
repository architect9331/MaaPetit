//! One request grants the producer exclusive write access to the shared image.
//! The timestamp response hands ownership back until the next request.
use super::{
    compute_exposure_scale,
    display::query_window_hdr_info,
    wgc_capture::{StreamSize, WgcHdrCapturer},
    HdrCaptureMode,
};
use std::io::{self, Read, Write};
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::CloseHandle,
        System::Memory::{
            MapViewOfFile, OpenFileMappingW, UnmapViewOfFile, FILE_MAP_WRITE,
            MEMORY_MAPPED_VIEW_ADDRESS,
        },
    },
};

struct ImageMapping(MEMORY_MAPPED_VIEW_ADDRESS, usize);
impl ImageMapping {
    fn open(id: u128, bytes: usize) -> io::Result<Self> {
        let name = HSTRING::from(format!("Local\\MaaPetitFrames-{id:032x}"));
        // SAFETY: the view has its own reference after CloseHandle. Map only the
        // validated image extent and never retain a reference across a pipe handoff.
        unsafe {
            let h = OpenFileMappingW(FILE_MAP_WRITE.0, false, &name)?;
            let view = MapViewOfFile(h, FILE_MAP_WRITE, 0, 0, bytes);
            let _ = CloseHandle(h);
            if view.Value.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(view, bytes))
        }
    }
    fn publish(&self, pixels: &[u8]) -> io::Result<()> {
        if pixels.len() != self.1 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        // SAFETY: open mapped exactly this many bytes, separate from the staging vector.
        unsafe { std::ptr::copy_nonoverlapping(pixels.as_ptr(), self.0.Value.cast(), self.1) }
        Ok(())
    }
}
impl Drop for ImageMapping {
    fn drop(&mut self) {
        unsafe {
            let _ = UnmapViewOfFile(self.0);
        }
    }
}
#[derive(serde::Deserialize)]
struct Request {
    hwnd: isize,
    source: (u32, u32),
    target: (u32, u32),
    mode: HdrCaptureMode,
    brightness: u16,
    id: String,
}

fn serve() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut header = [0; 2];
    input.read_exact(&mut header)?;
    let mut config = vec![0; u16::from_le_bytes(header) as usize];
    input.read_exact(&mut config)?;
    let Request {
        hwnd,
        source,
        target,
        mode,
        brightness,
        id,
    } = serde_json::from_slice(&config)?;
    let id = u128::from_str_radix(&id, 16).map_err(|_| io::ErrorKind::InvalidInput)?;
    let (w, h) = target;
    if w == 0 || h == 0 || w > 8192 || h > 8192 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mapping = ImageMapping::open(id, (w * h * 3) as usize)?;
    let size = StreamSize { source, target };
    let open = |tonemap: bool| {
        WgcHdrCapturer::open(hwnd, Some(size), !tonemap)
            .map_err(|e| io::Error::other(format!("{e:?}")))
    };
    let mut tonemap = mode.needs_tonemap(query_window_hdr_info(hwnd).is_hdr);
    let mut capture = open(tonemap)?;
    let mut pixels = Vec::new();
    let mut request = [0; 8];
    while input.read_exact(&mut request).is_ok() {
        // A display can change color mode or SDR white level without resizing
        // the window. Only a pixel format change requires a new frame pool.
        let display = query_window_hdr_info(hwnd);
        let required = mode.needs_tonemap(display.is_hdr);
        if required != tonemap {
            drop(capture);
            capture = open(required)?;
            tonemap = required;
        }
        let exposure = compute_exposure_scale(display.white_nits, brightness);
        let stamp = capture
            .next_bgr(i64::from_le_bytes(request), exposure, &mut pixels)
            .map_err(|e| io::Error::other(format!("{e:?}")))?;
        // A quiet window may not present for a whole request. Zero grants
        // no pixels and keeps the pool alive for the next request.
        if stamp.is_some() {
            mapping.publish(&pixels)?;
        }
        output.write_all(&stamp.unwrap_or_default().to_le_bytes())?;
        output.flush()?;
    }
    Ok(())
}

pub fn run_frame_reader() -> i32 {
    match serve() {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("Frame reader: {e}");
            1
        }
    }
}
