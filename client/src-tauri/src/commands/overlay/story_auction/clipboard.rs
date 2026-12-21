use std::ffi::c_void;
use winsafe::{co, HGLOBAL, HWND};

#[link(name = "user32")]
extern "system" {
    fn SetClipboardData(format: u32, data: *mut c_void) -> *mut c_void;
}

fn encode(text: &str) -> Result<Vec<u8>, &'static str> {
    if text.trim().is_empty() || text.contains(['\0', '\r', '\n']) {
        return Err("expected a single line");
    }
    Ok(text
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect())
}

pub(super) fn write(window: &tauri::WebviewWindow, text: &str) -> Result<(), &'static str> {
    const FAILED: &str = "clipboard unavailable";
    let bytes = encode(text)?;
    // GlobalSize can exceed the requested length. Fill only the allocated prefix
    // before opening or emptying the clipboard.
    let mut memory = HGLOBAL::GlobalAlloc(co::GMEM::MOVEABLE | co::GMEM::ZEROINIT, bytes.len())
        .map_err(|_| FAILED)?;
    {
        let mut block = memory.GlobalLock().map_err(|_| FAILED)?;
        block.as_mut_slice()[..bytes.len()].copy_from_slice(&bytes);
    }
    // SAFETY: Tauri owns this live main HWND for the duration of the command.
    let owner = unsafe { HWND::from_ptr(window.hwnd().map_err(|_| FAILED)?.0) };
    let clipboard = owner.OpenClipboard().map_err(|_| FAILED)?;
    clipboard.EmptyClipboard().map_err(|_| FAILED)?;
    // SAFETY: movable, unlocked UTF-16 buffer. Only transfer ownership on success.
    if unsafe { SetClipboardData(co::CF::UNICODETEXT.raw() as u32, memory.ptr()) }.is_null() {
        return Err(FAILED);
    }
    let _ = memory.leak();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unicode_text_is_little_endian_and_terminated() {
        assert_eq!(
            encode("鱼🐟").unwrap(),
            [0x7c, 0x9c, 0x3d, 0xd8, 0x1f, 0xdc, 0, 0]
        );
        for invalid in ["", " ", "a\0b", "a\nb", "\r"] {
            assert!(encode(invalid).is_err());
        }
    }
}
