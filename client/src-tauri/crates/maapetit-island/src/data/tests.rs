use super::*;
use crate::Capsule;
fn fixture() -> Value {
    let sessions:Vec<_>=(0..4).map(|i|json!({"mode":"inland_lake","session_id":format!("s{i}"),"meta":{"maa_run_id":format!("run{i}"),"target_quality":"all","patrol_strategy":if i<2{"white_line"}else{"inner_bank"},"cast_strategy":"adaptive_flick"},
 "started_at":format!("2026-12-20T1{i}:00:00+08:00"),"duration_secs":300,"app_version":if i<2{"0.3.0"}else{"0.3.1"},
 "casts":if i<2{10}else{20},"catches":if i<2{8}else{10},"escaped":1,"timeouts":2,"status":"finished","hourly":{"13":{"active_secs":300,"catches":10}}})).collect();
    json!({"stats":{"days":{"2026-12-20":{"sessions":sessions,"summary":{"catches":36}}}}})
}
fn view(sel: Selection, run: &str) -> Value {
    project(
        &fixture(),
        &json!({"theme":"dark","more":"more","unpriced":"—","words":{"countUnit":"条","perHour":"/时","seriesCatches":"钓鱼数","seriesFails":"失败数"}}),
        sel,
        Some(run),
        true,
        DateTime::parse_from_rfc3339("2026-12-20T13:00:00+08:00")
            .unwrap()
            .to_utc(),
    )
}
#[test]
fn isolates_accounts_sessions_and_hourly_data() {
    let sel = Selection::default();
    let frame = view(sel, "run3");
    let c: Capsule = serde_json::from_value(frame.clone()).unwrap();
    assert_eq!(c.values, ["10条", "120.0/时", "120.0/时", "—"]);
    assert_eq!(frame["trend"][0][3], 10.0);
    assert_eq!(frame["trend"][0][4], 3.0);
    assert_eq!(view(sel, "different")["values"][0], "0条");
    assert_eq!(
        view(Selection { today: true, ..sel }, "run3")["values"][0],
        "36条"
    );
    assert!(!frame.to_string().contains("run3"));
}
#[test]
fn sessions_filters_and_version_totals() {
    let sel = Selection {
        tab: 1,
        ..Default::default()
    };
    let v = view(sel, "run3");
    assert_eq!(v["analysis"]["history"]["count"], 4);
    assert_eq!(v["analysis"]["history"]["recent"][3]["key"], 0);
    assert_eq!(v["analysis"]["pair"][0]["catches"], 10.);
    assert!(view(Selection { mode: 1, ..sel }, "run3")["analysis"]["pair"].is_null());
    let v = view(Selection { tab: 2, ..sel }, "run3");
    assert_eq!(v["analysis"]["versions"][0]["title"], "v0.3.1");
    assert_eq!(v["analysis"]["versions"][0]["validSeconds"], 600.);
    assert_eq!(v["analysis"]["versions"][1]["validCatches"], 16.);
}
#[test]
fn strategy_chooses_observed_pairs_only() {
    for (goal, name) in [(0, "分段环塘内岸"), (1, "白线寻路")] {
        let v = view(
            Selection {
                tab: 3,
                goal,
                ..Default::default()
            },
            "run3",
        );
        let s = &v["analysis"]["strategy"];
        assert!(s["candidates"][0]["name"]
            .as_str()
            .unwrap()
            .starts_with(name));
        assert_eq!(s["candidates"].as_array().unwrap().len(), 2);
        assert!(crate::strategy::recommend(s, &mut 0).is_some());
    }
}
#[test]
fn weighted_soup_leaves_cheapest_and_excludes_radiant() {
    let mut c = json!({"weights":[1,0,0],"multiplier":2,"prices":{"a":{"soup":true,"prices":[1,2,3]},"b":{"soup":true,"prices":[10,20,30]}}});
    let doc = json!({"fish":{"a":1,"b":3},"radiant_fish":{"b":1}});
    assert_eq!(prices::estimate(&doc, &Value::Null, &c).0, "≈41");
    c["sellRadiant"] = json!(true);
    assert_eq!(prices::estimate(&doc, &Value::Null, &c).0, "≈71");
}
#[test]
fn phase_overrides_stale_nested_state() {
    let mut frame = Capsule::default();
    let words = json!({"reelAlert":"danger","reelDone":"done","liveHooked":"hook","livePatrolShore":"shore","liveLocked":"lock","goldShadow":"gold"});
    let mut v = json!({"category":"fishing","phase":"reeling","fishing":{"patrol":{},"fish_shadow":{"state":"locked","is_gold":true,"x":3,"y":5},"reel":{"line_state":"red_danger"}}});
    live::apply(&mut frame, &v, &words);
    assert!(frame.danger);
    v["fishing"]["reel"]["line_state"] = json!("done");
    for (phase, badge) in [
        ("reeling", "done"),
        ("patrolling", "shore"),
        ("bite_detected", "hook"),
        ("aiming", "lock"),
    ] {
        v["phase"] = json!(phase);
        live::apply(&mut frame, &v, &words);
        assert_eq!(frame.status, badge);
        assert!(!frame.danger);
    }
    assert!(frame.detail.contains("(3,5)"));
    assert!(frame.detail.contains("gold"));
    v["category"] = json!("other");
    v["phase"] = json!("reeling");
    live::apply(&mut frame, &v, &words);
    assert_eq!(frame.status, "lock");
}
#[test]
fn service_day_and_unambiguous_legacy_owner() {
    let now = DateTime::parse_from_rfc3339("2026-12-20T05:59:59+08:00")
        .unwrap()
        .to_utc();
    assert_eq!(game_day(now), "2026-12-19");
    assert_eq!(game_day(now + Duration::seconds(1)), "2026-12-20");
    let mut ledger = json!({"sessions":[{"status":"running"}]});
    assert!(owned(&ledger, "abc").is_some());
    ledger["sessions"]
        .as_array_mut()
        .unwrap()
        .push(json!({"status":"running"}));
    assert!(owned(&ledger, "abc").is_none());
}

#[test]
fn unowned_run_cannot_read_today_or_analysis() {
    for tab in 0..4 {
        let frame = view(
            Selection {
                today: true,
                tab,
                ..Default::default()
            },
            "unknown",
        );
        assert_eq!(frame["values"][0], "0条");
        assert!(!frame["analysis"].to_string().contains("0.3.1"));
        assert!(frame["trend"].as_array().unwrap().is_empty());
    }
}
#[test]
fn last_catch_uses_game_clock_and_localized_alias() {
    let mut doc = fixture();
    doc["stats"]["days"]["2026-12-20"]["sessions"][3]["last_catch"] =
        json!({"name":"ocr","time":"2026-12-20T02:45:00Z","radiant":true});
    let frame = project(
        &doc,
        &json!({"aliases":{"ocr":"fish"},"prices":{"fish":{"name":"Bass"}},"words":{"liveLastCatch":"{{name}} {{time}}"}}),
        Selection::default(),
        Some("run3"),
        false,
        "2026-12-20T04:00:00Z".parse().unwrap(),
    );
    assert!(frame["detail"].as_str().unwrap().starts_with("Bass 10:45"));
    assert_eq!(frame["catchNotice"]["label"], "Bass");
}
#[test]
fn missing_timestamp_never_creates_an_eight_am_bucket() {
    assert!(hourly(&json!({"duration_secs":300,"catches":1}), false).is_empty());
    assert_eq!(
        hourly(
            &json!({"started_at":"2026-12-20T03:00:00Z","catches":1}),
            false
        ),
        vec![[11., 0., 0., 1., 0.]]
    );
}
