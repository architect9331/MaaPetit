use crate::Result;
use std::{collections::HashMap, fs, os::windows::ffi::OsStrExt, path::Path, ptr};
use windows_sys::Win32::System::{Diagnostics::Debug::*, Threading::GetCurrentProcess};

/// Own the single DbgHelp session throughout the synchronous export.
pub struct Symbols(HashMap<String, u64>);
impl Symbols {
    pub fn load(dir: Option<&Path>) -> Result<Self> {
        let mut symbols = Self(HashMap::new());
        if let Some(dir) = dir {
            // SAFETY: single-threaded export, strings remain alive through each call.
            unsafe {
                let h = GetCurrentProcess();
                if SymInitializeW(h, ptr::null(), 0) == 0 {
                    return Err(std::io::Error::last_os_error().into());
                }
                for (i, item) in fs::read_dir(dir)?.enumerate() {
                    let path = item?.path();
                    if !path
                        .extension()
                        .is_some_and(|x| x.eq_ignore_ascii_case("pdb"))
                    {
                        continue;
                    }
                    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
                    let base = SymLoadModuleExW(
                        h,
                        ptr::null_mut(),
                        name.as_ptr(),
                        ptr::null(),
                        (i as u64 + 1) << 32,
                        path.metadata()?.len().try_into()?,
                        ptr::null(),
                        0,
                    );
                    if base != 0 {
                        symbols.0.insert(
                            path.file_stem().unwrap().to_string_lossy().to_lowercase(),
                            base,
                        );
                    }
                }
            }
        }
        Ok(symbols)
    }
    pub fn find(&self, module: &str, offset: u64) -> Option<String> {
        let base = *self.0.get(&module.to_lowercase())?;
        // SAFETY: aligned buffer includes space for the variable-length UTF-16 name.
        unsafe {
            let mut storage = [0u64; 544];
            let info = storage.as_mut_ptr().cast::<SYMBOL_INFOW>();
            (*info).SizeOfStruct = std::mem::size_of::<SYMBOL_INFOW>() as u32;
            (*info).MaxNameLen = 2048;
            if SymFromAddrW(
                GetCurrentProcess(),
                base.checked_add(offset)?,
                ptr::null_mut(),
                info,
            ) == 0
                || (*info).ModBase != base
            {
                return None;
            }
            let chars = std::slice::from_raw_parts(
                ptr::addr_of!((*info).Name).cast::<u16>(),
                (*info).NameLen.min(2048) as usize,
            );
            Some(String::from_utf16_lossy(chars))
        }
    }
}
impl Drop for Symbols {
    fn drop(&mut self) {
        // SAFETY: this process exits immediately after export.
        if !self.0.is_empty() {
            unsafe {
                SymCleanup(GetCurrentProcess());
            }
        }
    }
}
