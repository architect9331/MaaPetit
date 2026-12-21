//! DXGI ordinals are DirectML device IDs, not persistent hardware identities.

#[derive(serde::Serialize)]
pub struct DirectmlAdapter {
    id: Option<String>,
    index: u32,
    name: String,
}

#[cfg(not(windows))]
pub async fn directml_adapters() -> Result<Vec<DirectmlAdapter>, String> {
    Ok(Vec::new())
}

#[cfg(windows)]
pub async fn directml_adapters() -> Result<Vec<DirectmlAdapter>, String> {
    tokio::task::spawn_blocking(enumerate)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn enumerate() -> windows::core::Result<Vec<DirectmlAdapter>> {
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_ERROR_NOT_FOUND,
    };
    // SAFETY: windows-rs owns and releases the factory and each returned adapter.
    let factory = unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }?;
    let mut devices = Vec::new();
    for index in 0.. {
        let adapter = match unsafe { factory.EnumAdapters1(index) } {
            Ok(adapter) => adapter,
            Err(error) if error.code() == DXGI_ERROR_NOT_FOUND => break,
            Err(error) => return Err(error),
        };
        let desc = unsafe { adapter.GetDesc1() }?;
        let name = decode_wide_string(&desc.Description);
        if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 || name.contains("Basic Render") {
            continue;
        }
        devices.push(DirectmlAdapter {
            id: adapter_id(&desc),
            index,
            name,
        });
    }
    Ok(devices)
}

/// Match ctypes WCHAR fields even when the buffer contains data after the terminator.
#[cfg(any(windows, test))]
fn decode_wide_string(buffer: &[u16]) -> String {
    let end = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}

/// Match ort_ctypes._adapter_id. Never expose the PnP path to clients or logs.
#[cfg(windows)]
fn adapter_id(desc: &windows::Win32::Graphics::Dxgi::DXGI_ADAPTER_DESC1) -> Option<String> {
    use windows::Win32::Devices::Display::{
        DisplayConfigGetDeviceInfo, DISPLAYCONFIG_ADAPTER_NAME,
        DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME,
    };
    let mut info = DISPLAYCONFIG_ADAPTER_NAME::default();
    info.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME;
    info.header.size = std::mem::size_of_val(&info) as u32;
    info.header.adapterId = desc.AdapterLuid;
    // SAFETY: header starts the correctly sized DISPLAYCONFIG_ADAPTER_NAME packet.
    let status = unsafe { DisplayConfigGetDeviceInfo(&mut info.header) };
    let path = decode_wide_string(&info.adapterDevicePath);
    // A LUID may be reused on reboot. Keep unidentifiable devices automatic-only.
    if status != 0 || path.is_empty() {
        return None;
    }
    Some(fingerprint(
        desc.VendorId,
        desc.DeviceId,
        desc.SubSysId,
        &path,
    ))
}

#[cfg(any(windows, test))]
fn fingerprint(vendor: u32, device: u32, subsystem: u32, path: &str) -> String {
    use sha2::{Digest, Sha256};
    let identity = path.to_ascii_lowercase();
    let key = format!("{vendor:08x}:{device:08x}:{subsystem:08x}:{identity}");
    format!("{:x}", Sha256::digest(key.as_bytes()))
}

#[test]
fn wide_strings_stop_at_the_first_nul() {
    let name: Vec<_> = "显卡\0Basic Render\0".encode_utf16().collect();
    assert_eq!(decode_wide_string(&name), "显卡");
    assert_eq!(decode_wide_string(&[0, 65]), "");
    assert_eq!(decode_wide_string(&[65, 66]), "AB");
}

#[test]
fn fingerprint_matches_agent() {
    assert_eq!(
        fingerprint(0x10de, 0x1234, 5, "PCI#TEST"),
        "aff85b8472b8a0acf8e4e5571f5d4890091a73f30e8e34f23ce033fe7d946690"
    );
}
