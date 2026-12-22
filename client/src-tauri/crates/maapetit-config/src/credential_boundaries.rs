//! Use the actual host transaction and projections with the shared synthetic schema.
use crate::AppConfigState;
use serde_json::{json, Value};
use std::fs;

#[test]
fn credential_boundaries_for_desktop_web_and_restore() {
    let sample: Value =
        serde_json::from_str(include_str!("../../../../tests/credentialBoundaries.json")).unwrap();
    for case in sample["forms"].as_array().unwrap() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let project = json!({"name":"privacy-cases","option":{"form":sample["definition"]}});
        fs::write(dir.join("interface.json"), project.to_string()).unwrap();
        let config = json!({
            "version":"1", "settings":{}, "instances":[],
            "globalOptionValues":{"form":case["value"]}
        });
        let path = dir.join("config/mxu-privacy-cases.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, config.to_string()).unwrap();
        let state = AppConfigState::acquire(dir, dir).unwrap();
        let view = state.desktop_config().unwrap();
        let form = &view["config"]["globalOptionValues"]["form"];
        assert_eq!(form["values"]["label"], "visible");
        match case["name"].as_str().unwrap() {
            "legacy" => assert_eq!(form["values"]["pin"], "sample-private"),
            "sealed" => {
                assert_eq!(view["lockedSecrets"].as_array().unwrap().len(), 1);
                assert_eq!(form["values"]["pin"], "");
                assert!(!view.to_string().contains("foreign-private"));
            }
            "empty" => assert_eq!(form["values"]["pin"], ""),
            "obfuscated" => assert_eq!(form["values"]["pin"], "sample"),
            _ => panic!("unexpected fixture"),
        }
        let backup = state.backup().unwrap();
        let stored = state.read_backup(&backup).unwrap();
        assert!(!stored.to_string().contains("sample-private"));
        if case["name"] != "empty" {
            assert!(
                stored["globalOptionValues"]["form"]["encryptedValues"]["pin"]
                    .as_str()
                    .unwrap()
                    .starts_with("enc:v2:")
            );
        }
        if case["name"] == "sealed" {
            assert_eq!(stored["globalOptionValues"]["form"], case["value"]);
        }
        drop(state);
        let state = AppConfigState::acquire(dir, dir).unwrap();
        assert_eq!(
            state.desktop_config().unwrap()["config"]["globalOptionValues"]["form"],
            *form
        );
        for public in [
            state.web_config()["config"].clone(),
            state.export_config(Some(&backup)).unwrap(),
        ] {
            let visible = &public["globalOptionValues"]["form"];
            assert_eq!(visible["values"], json!({"label":"visible"}));
            assert!(visible.get("encryptedValues").is_none());
        }
    }
}
