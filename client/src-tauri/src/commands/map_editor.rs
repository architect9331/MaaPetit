//! The editor owns its own workspace. Only the local minimap may use this bridge.
use serde_json::Value;
use std::io::Write;
use std::process::{Command, Stdio};

#[tauri::command]
pub async fn map_editor_request(
    window: tauri::WebviewWindow,
    request: Value,
) -> Result<Value, String> {
    if window.label() != super::minimap::MINIMAP_WINDOW_LABEL {
        return Err("wrong_window".into());
    }
    tauri::async_runtime::spawn_blocking(move || dispatch(request))
        .await
        .map_err(|_| "bridge".to_string())?
}

fn dispatch(request: Value) -> Result<Value, String> {
    let root = maapetit_storage::get_exe_directory()?;
    let data = maapetit_storage::get_app_data_dir()?;
    let mut python =
        maapetit_maa::resolve_agent_exec_path("./python/python.exe", &root.to_string_lossy());
    if !python.is_file() && root.join(".venv/Scripts/python.exe").is_file() {
        python = root.join(".venv/Scripts/python.exe");
    }
    let mut command = Command::new(python);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .args(["-I", "-B", "-m", "maapetit.map_editor"])
        .env("MAAPETIT_DATA_DIR", data)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "python_missing".to_string())?;
    let bytes = serde_json::to_vec(&request).map_err(|_| "invalid_request".to_string())?;
    let sent = child.stdin.take().ok_or("bridge")?.write_all(&bytes);
    let output = child.wait_with_output().map_err(|_| "bridge".to_string())?;
    if sent.is_err() || !output.status.success() {
        return Err("bridge".into());
    }
    let mut reply: Value = serde_json::from_slice(&output.stdout).map_err(|_| "bridge".to_string())?;
    if let Some(error) = reply["error"].as_str() {
        return Err(error.to_string());
    }
    Ok(reply["value"].take())
}
