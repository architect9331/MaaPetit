//! The login window shows a page from the internet (`capabilities/pearpal-login.json`), and it must not get at what the pages of ours
//! ask. All of that is behind the one command `api`. Tauri keeps every command from a page that is not ours, unless a capability
//! allows it. Version 2.9.5 did not, so this fails with one as old as that, and with a capability that allows too much.
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY},
    webview::InvokeRequest,
    WebviewWindow, WebviewWindowBuilder,
};

/// In place of ours, which needs a real window. Who may call is settled before anybody looks what it does.
#[tauri::command]
fn api() {}

#[test]
fn a_page_from_the_internet_calls_no_command() {
    // With the capabilities that the app is built with
    let context = tauri::tauri_build_context!();
    let app = mock_builder().invoke_handler(tauri::generate_handler![api]).build(context).unwrap();
    let window = |label| WebviewWindowBuilder::new(&app, label, Default::default()).build().unwrap();
    let is_answered = |window: &WebviewWindow<MockRuntime>, page: &str| {
        let request = InvokeRequest {
            cmd: "api".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: page.parse().unwrap(),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        get_ipc_response(window, request).is_ok()
    };
    let [main, login] = ["main", "pearpal-login"].map(window);
    let ours = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" };
    assert!(is_answered(&main, ours));
    for page in ["https://myl.nuanpaper.com/", "https://example.com/"] {
        assert!(!is_answered(&login, page), "{page} in the login window");
        assert!(!is_answered(&main, page), "{page} in the main window");
    }
}
