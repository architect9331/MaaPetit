use super::*;
use super::qq::{
    chunk_text, markdown_chunks, qq_payload, send_qq_bot, split_markdown_lines, QqService,
    QQ_MARKDOWN_LIMIT, QQ_TEXT_CHUNK_LIMIT, QQ_TOKEN_CACHE,
};
use super::submission::{before_deadline, Progress};
use std::sync::atomic::Ordering;
use super::webhook::{escape_json_string, render_custom_body, parse_custom_headers};

#[test]
fn markdown_escape_keeps_midline_hashes_and_escapes_block_markers() {
    assert_eq!(markdown_escape("Job #1 & #2 (ok)"), "Job #1 & #2 (ok)");
    assert_eq!(markdown_escape("12-16 · 09:00–09:30"), "12-16 · 09:00–09:30");
    assert_eq!(
        markdown_escape("# heading\n  > quote\n- item\n[a] *b* _c_ `d`"),
        "\\# heading\n  \\> quote\n\\- item\n\\[a\\] \\*b\\* \\_c\\_ \\`d\\`"
    );
    assert_eq!(
        report_markdown("[Report] *today*", "# Title\nJob #1"),
        "**\\[Report\\] \\*today\\***\n\n\\# Title\nJob #1"
    );
}

#[test]
fn plain_test_notifications_keep_the_source_in_every_locale() {
    for locale in ["zh-CN", "zh-TW", "en-US", "ja-JP", "ko-KR", "vi-VN"] {
        for kind in ["customWebhook", "qqBot"] {
            let mut config = delivery_config(kind);
            let date = chrono::NaiveDate::from_ymd_opt(2024, 2, 29).unwrap();
            let (title, body) = test_message(&mut config, Some(locale), date);
            assert!(title.starts_with("02-29"));
            assert!(body.contains("MaaPetit"));
            assert!(config.qq_markdown.is_none());
        }
    }
}

#[test]
fn test_title_uses_the_local_calendar_day() {
    let instant = chrono::DateTime::parse_from_rfc3339("2025-12-31T23:30:00Z").unwrap();
    for (hours, expected) in [(-8, "12-31"), (8, "01-01")] {
        let zone = chrono::FixedOffset::east_opt(hours * 3600).unwrap();
        let date = instant.with_timezone(&zone).date_naive();
        let (title, _) = test_message(&mut delivery_config("qqBot"), Some("en-US"), date);
        assert!(title.starts_with(expected));
    }
}

#[test]
fn markdown_keeps_paragraphs_inside_messages_only() {
    let body = "\n标题\n\n🎣 钓鱼小结\n用时\n\nMaaPetit敬上\n";
    assert_eq!(
        markdown_chunks(body).unwrap(),
        ["标题\n\n🎣 钓鱼小结  \n用时\n\nMaaPetit敬上"]
    );
    let full = "x".repeat(1800);
    assert_eq!(markdown_chunks(&full).unwrap(), [full.as_str()]);
    assert!(markdown_chunks(&format!("{full}\n\n🎣 钓鱼小结")).is_err());
    let first = "🐟".repeat(896);
    let chunks = markdown_chunks(&format!("{first}\n\n🎣 钓鱼小结")).unwrap();
    assert_eq!(
        chunks,
        [
            format!("（1/2）  \n{first}"),
            "（2/2）  \n🎣 钓鱼小结".into()
        ]
    );
    assert_eq!(
        markdown_chunks(&format!("{}\n\nA", "x".repeat(1797)))
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn qq_formats_and_line_boundaries() {
    let plain = qq_payload(false, "test".into());
    assert_eq!(plain["msg_type"], 0);
    assert_eq!(plain["content"], "test");
    assert!(plain.get("markdown").is_none());
    let body = format!("**{}**\n{}", "🐟".repeat(800), "x".repeat(201));
    let chunks = markdown_chunks(&body).unwrap();
    assert_eq!(chunks.len(), 2);
    assert_eq!(chunks[0], format!("（1/2）  \n**{}**", "🐟".repeat(800)));
    assert_eq!(chunks[1], format!("（2/2）  \n{}", "x".repeat(201)));
    let md = qq_payload(true, chunks[0].clone());
    assert_eq!(md["msg_type"], 2);
    assert_eq!(md["markdown"]["content"], chunks[0]);
    assert!(md.get("content").is_none());
    assert!(markdown_chunks(&"🐟".repeat(901)).is_err());
}

#[test]
fn markdown_recounts_prefixes_when_nine_segments_become_ten() {
    let mut lines = vec!["🐟".repeat(895); 8];
    lines.extend(["a".repeat(900), "b".repeat(897)]);
    let body = lines.join("\n");
    assert_eq!(
        split_markdown_lines(&body, QQ_MARKDOWN_LIMIT)
            .unwrap()
            .len(),
        9
    );
    let chunks = markdown_chunks(&body).unwrap();
    assert_eq!(chunks.len(), 10);
    for (i, chunk) in chunks.iter().enumerate() {
        assert!(chunk.encode_utf16().count() <= QQ_MARKDOWN_LIMIT);
        assert_eq!(*chunk, format!("（{}/10）  \n{}", i + 1, lines[i]));
    }
}

fn delivery_config(kind: &str) -> NotificationConfig {
    serde_json::from_value(serde_json::json!({ "id": "channel", "type": kind })).unwrap()
}

#[test]
fn weixin_rejection_and_missing_ack_have_distinct_feedback() {
    let config = delivery_config("clawbotLive");
    for (code, status) in [
        (DeliveryCode::WeixinCandidate, DeliveryStatus::Unknown),
        (DeliveryCode::WeixinRejected, DeliveryStatus::Failed),
        (DeliveryCode::WeixinUnconfirmed, DeliveryStatus::Unknown),
    ] {
        let mut progress = DeliveryProgress::simulated_response();
        progress.finish(Err((code, "fixture".into())));
        let result = progress.snapshot(&config.id, &config.kind, false);
        assert_eq!(result.status, status);
        check_diagnostic(&result);
        if !matches!(code, DeliveryCode::WeixinCandidate) {
            assert!(result.legacy.error.unwrap().contains("fixture"));
        }
    }
}

#[test]
fn expired_weixin_consent_never_reports_a_broken_binding_or_an_in_flight_send() {
    let config = delivery_config("clawbotLive");
    let mut progress = DeliveryProgress::default();
    progress.prepare(1, 1, DeliveryPhase::Connect);
    let result = progress.begin_send(Deadline::now() + Duration::from_secs(1), || false);
    progress.finish(result);
    let receipt = progress.snapshot(&config.id, &config.kind, false);
    assert_eq!(receipt.status, DeliveryStatus::NotAttempted);
    assert_eq!(receipt.current_segment.state, SegmentState::NotStarted);
    assert!(matches!(
        receipt.safe_error_code,
        Some(DeliveryCode::Interrupted)
    ));
}

#[test]
fn legacy_test_cannot_supply_arbitrary_weixin_content() {
    let result = run_async(test_external_notification(
        delivery_config("clawbotLive"), "title".into(), "custom content".into(),
    ));
    assert_eq!(result.unwrap_err(), "请使用微信渠道的发送测试按钮。");
}

#[test]
fn clawbot_offline_cases_never_claim_delivery() {
    let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!(
        "../../../../../tests/fixtures/clawbot/delivery.json"
    )).unwrap();
    for case in cases {
        let mut config = delivery_config("clawbotOffline");
        config.id = case["id"].as_str().unwrap().to_owned();
        let result = run_async(test_external_notification_v2(config, None));
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(json["status"], case["expected"]);
        assert_eq!(json["success"], false);
        assert_eq!(json["acceptedSegments"], 0);
    }
    let invalid = offline_clawbot_test(&delivery_config("clawbotOffline"));
    assert_eq!(invalid.status, DeliveryStatus::Failed);
}

#[test]
fn delivery_snapshot_keeps_legacy_shape_and_prioritizes_in_flight() {
    let config = delivery_config("qqBot");
    let mut progress = DeliveryProgress::default();
    progress.prepare(1, 2, DeliveryPhase::Response);
    progress.accept();
    progress.prepare(2, 2, DeliveryPhase::Token);
    assert_eq!(
        progress.snapshot(&config.id, &config.kind, true).status,
        DeliveryStatus::Partial
    );

    progress
        .begin_send(Deadline::now() + Duration::from_secs(1), || true)
        .unwrap();
    let result = progress.snapshot(&config.id, &config.kind, true);
    assert_eq!(result.status, DeliveryStatus::Unknown);
    assert_eq!(result.accepted_segments, 1);
    assert_eq!(result.current_segment.state, SegmentState::Unknown);
    assert_eq!(
        serde_json::to_value(&result.legacy).unwrap(),
        serde_json::json!({
            "id": "channel", "type": "qqBot", "success": false,
            "error": "投递结果未知，请先确认是否收到，以免重复发送。"
        })
    );
    let wire = serde_json::to_value(&result).unwrap();
    assert_eq!(wire["acceptedSegments"], 1);
    assert_eq!(wire["totalSegments"], 2);
    assert_eq!(
        wire["currentSegment"],
        serde_json::json!({ "index": 2, "state": "unknown" })
    );
    assert_eq!(wire["safeErrorCode"], "deadline");
    check_diagnostic(&result);

    progress.accept();
    assert_eq!(
        progress.snapshot(&config.id, &config.kind, true).status,
        DeliveryStatus::Accepted
    );
}

#[test]
fn expired_deadline_never_polls_a_request() {
    run_async(async {
        let result =
            before_deadline(Deadline::now(), async { panic!("expired request started") }).await;
        assert!(matches!(result, Err((DeliveryCode::Deadline, _))));
        let result = deliver_batch(
            [(delivery_config("qqBot"), None)],
            "test".into(),
            "test".into(),
            false,
            Deadline::now(),
        )
        .await;
        assert_eq!(result[0].status, DeliveryStatus::NotAttempted);
    });
}

#[test]
fn validates_channel_config_before_sending() {
    run_async(async {
        let mut webhook = delivery_config("customWebhook");
        webhook.url = Some("http://".into());
        let results = send_external_notifications_v2(
            vec![delivery_config("qqBot"), webhook, delivery_config("legacyWebhook")],
            "test".into(),
            "test".into(),
        )
        .await;
        for result in &results {
            assert_eq!(result.status, DeliveryStatus::Failed);
            assert!(matches!(result.phase, DeliveryPhase::Validation));
        }
        assert!(matches!(
            results[0].safe_error_code,
            Some(DeliveryCode::InvalidConfig)
        ));
        assert!(matches!(
            results[1].safe_error_code,
            Some(DeliveryCode::InvalidUrl)
        ));
        assert!(matches!(results[2].safe_error_code, Some(DeliveryCode::InvalidConfig)));
    });
}

// Multi-segment mock sessions share the single process-wide QQ token cache.
static MOCK_QQ_SESSION: Mutex<()> = Mutex::new(());

#[test]
fn qq_mock_covers_receipt_and_stops_on_ambiguous_response() {
    let _session = MOCK_QQ_SESSION.lock().unwrap();
    use std::io::Write;
    let cases: &[(&str, u16, &[u8], DeliveryStatus)] = &[
        (
            "receipt",
            200,
            br#"{"id":"mock-id","timestamp":"1710000000"}"#,
            DeliveryStatus::Accepted,
        ),
        ("empty", 200, b"", DeliveryStatus::Unknown),
        ("invalid", 200, b"invalid JSON", DeliveryStatus::Unknown),
        (
            "missing",
            200,
            br#"{"timestamp":1710000000}"#,
            DeliveryStatus::Unknown,
        ),
        ("auth", 401, br#"{"code":11200}"#, DeliveryStatus::Failed),
        ("forbidden", 403, b"", DeliveryStatus::Unknown),
        (
            "auth_with_invalid_id",
            200,
            br#"{"id":123,"code":"11201"}"#,
            DeliveryStatus::Failed,
        ),
        (
            "friend",
            400,
            br#"{"code":40054004}"#,
            DeliveryStatus::Failed,
        ),
        (
            "friend_after_receipt",
            400,
            br#"{"code":40054004}"#,
            DeliveryStatus::Partial,
        ),
        (
            "conflicting_code",
            200,
            br#"{"id":"mock-id","timestamp":"1710000000","code":0,"retcode":11200}"#,
            DeliveryStatus::Unknown,
        ),
        (
            "malformed_code",
            200,
            br#"{"id":"mock-id","timestamp":"1710000000","code":{}}"#,
            DeliveryStatus::Unknown,
        ),
        (
            "duplicate_code",
            200,
            br#"{"id":"mock-id","timestamp":"1710000000","code":11200,"code":0}"#,
            DeliveryStatus::Unknown,
        ),
        (
            "invalid_utf8",
            200,
            b"{\"id\":\"\xff\",\"timestamp\":\"1710000000\"}",
            DeliveryStatus::Unknown,
        ),
        ("url", 400, br#"{"code":40054010}"#, DeliveryStatus::Unknown),
        ("token_failure", 403, b"", DeliveryStatus::Failed),
    ];
    for (markdown, &(case, status, body, expected)) in [false, true]
        .into_iter()
        .flat_map(|md| cases.iter().map(move |case| (md, case)))
    {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut token =
                accept_with_timeout(listener.try_clone().unwrap()).expect("token request");
            assert!(read_full_http_request(&mut token).starts_with(b"POST /token "));
            let (token_status, token_body) = if case == "token_failure" {
                (403, "{}")
            } else {
                (200, r#"{"access_token":"mock-token","expires_in":3600}"#)
            };
            write!(token, "HTTP/1.1 {token_status} Mock\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{token_body}", token_body.len()).unwrap();
            drop(token);

            let requests = match expected {
                DeliveryStatus::Accepted | DeliveryStatus::Partial => 2,
                _ if case == "token_failure" => 0,
                _ => 1,
            };
            for index in 0..requests {
                let mut request = accept_with_timeout(listener.try_clone().unwrap())
                    .expect("message request");
                let message = read_full_http_request(&mut request);
                assert!(message.starts_with(b"POST /v2/users/mock-user/messages "));
                let raw = std::str::from_utf8(&message)
                    .unwrap()
                    .split_once("\r\n\r\n")
                    .unwrap()
                    .1;
                let payload: serde_json::Value = serde_json::from_str(raw).unwrap();
                assert_eq!(payload["msg_type"], if markdown { 2 } else { 0 });
                if markdown {
                    let text = payload["markdown"]["content"].as_str().unwrap();
                    assert!(text.encode_utf16().count() <= QQ_MARKDOWN_LIMIT);
                    assert!(text.ends_with(if index == 0 { "first" } else { "second" }));
                    assert!(payload.get("content").is_none());
                }
                let (status, body) = if case == "friend_after_receipt" && index == 0 {
                    (
                        200,
                        br#"{"id":"mock-id","timestamp":"1710000000"}"#.as_slice(),
                    )
                } else {
                    (status, body)
                };
                write!(
                    request,
                    "HTTP/1.1 {status} Mock\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                request.write_all(body).unwrap();
            }
            listener.set_nonblocking(true).unwrap();
            (listener, case)
        });
        let service = QqService {
            token_url: &format!("{url}/token"),
            api_url: &url,
        };
        let config = NotificationConfig {
            format: markdown.then(|| "markdown".into()),
            qq_markdown: markdown.then(|| format!("{}first\nsecond", "x".repeat(1787))),
            app_id: Some(format!("mock-{case}-{markdown}")),
            app_secret: Some("mock-secret".into()),
            user_openid: Some("mock-user".into()),
            ..delivery_config("qqBot")
        };
        let long_message = "a".repeat(QQ_TEXT_CHUNK_LIMIT + 1);
        // A confirmed receipt advances the batch; ambiguity stops replay and the next segment.
        let content = long_message.as_str();
        let progress = Progress::default();
        run_async(async {
            let result = send_qq_bot(
                &qq::Qq::from(config.clone()),
                "test",
                content,
                Deadline::now() + Duration::from_secs(3),
                &progress,
                service,
            )
            .await;
            progress.lock().unwrap().finish(result);
        });
        let (listener, case) = server.join().unwrap();
        assert!(
            matches!(listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
        );
        let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
        assert_eq!(result.status, expected, "{case}");
        if matches!(case, "friend" | "friend_after_receipt") {
            assert_eq!(result.current_segment.state, SegmentState::Rejected);
            assert!(result.legacy.error.unwrap().contains("添加机器人为好友"));
            assert!(matches!(
                result.safe_error_code,
                Some(DeliveryCode::QqRejected)
            ));
        }
        if matches!(
            case,
            "auth" | "auth_with_invalid_id" | "conflicting_code" | "forbidden"
        ) {
            assert!(QQ_TOKEN_CACHE
                .lock()
                .unwrap()
                .as_ref()
                .is_none_or(|(app, _, _)| { Some(app.as_str()) != config.app_id.as_deref() }));
        }
    }
}

#[test]
fn qq_revocation_during_token_or_first_reply_stops_the_next_submission() {
    use std::io::Write;
    use std::sync::atomic::AtomicBool;

    let _session = MOCK_QQ_SESSION.lock().unwrap();
    let mut nonce = [0u8; 16];
    getrandom::getrandom(&mut nonce).unwrap();
    let root = std::env::temp_dir().join(format!("qq-revoke-{}", u128::from_le_bytes(nonce)));
    std::fs::create_dir(&root).unwrap();
    let host = maapetit_config::AppConfigState::open(&root, &root);
    for (stage, expected, index, state) in [
        (
            "token",
            DeliveryStatus::NotAttempted,
            1,
            SegmentState::NotStarted,
        ),
        (
            "accepted",
            DeliveryStatus::Partial,
            2,
            SegmentState::NotStarted,
        ),
        ("lost", DeliveryStatus::Unknown, 1, SegmentState::Unknown),
    ] {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let active = Arc::new(AtomicBool::new(true));
        let permission = Arc::clone(&active);
        let progress = DeliveryProgress::shared(Some(
            host.notification_guard(move |_| permission.load(Ordering::SeqCst)),
        ));
        let server = std::thread::spawn(move || {
            let reply = |mut stream: std::net::TcpStream, body: &str| {
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            };
            let mut token = accept_with_timeout(listener.try_clone().unwrap()).unwrap();
            assert!(read_full_http_request(&mut token).starts_with(b"POST /token "));
            if stage == "token" {
                active.store(false, Ordering::SeqCst);
            }
            reply(token, r#"{"access_token":"mock-token","expires_in":3600}"#);
            if stage != "token" {
                let mut first = accept_with_timeout(listener.try_clone().unwrap()).unwrap();
                assert!(read_full_http_request(&mut first)
                    .starts_with(b"POST /v2/users/mock/messages "));
                // The sender cannot observe a receipt until after this revocation.
                active.store(false, Ordering::SeqCst);
                if stage == "accepted" {
                    reply(first, r#"{"id":"mock-id","timestamp":"1710000000"}"#);
                }
            }
            listener.set_nonblocking(true).unwrap();
            listener
        });
        let config = NotificationConfig {
            app_id: Some(format!("mock-revoke-{stage}")),
            app_secret: Some("mock-secret".into()),
            user_openid: Some("mock".into()),
            ..delivery_config("qqBot")
        };
        run_async(async {
            let result = send_qq_bot(
                &qq::Qq::from(config.clone()),
                "test",
                &"a".repeat(QQ_TEXT_CHUNK_LIMIT + 1),
                Deadline::now() + Duration::from_secs(3),
                &progress,
                QqService {
                    token_url: &format!("{url}/token"),
                    api_url: &url,
                },
            )
            .await;
            progress.lock().unwrap().finish(result);
        });
        let listener = server.join().unwrap();
        assert!(matches!(listener.accept(), Err(e) if e.kind() == std::io::ErrorKind::WouldBlock));
        let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
        assert_eq!(result.status, expected, "{stage}");
        assert_eq!(result.accepted_segments, usize::from(stage == "accepted"));
        assert_eq!(result.current_segment.index, Some(index));
        assert_eq!(result.current_segment.state, state);
    }
    drop(host);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn token_deadline_leaves_message_unattempted() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        use std::io::Read;
        let mut socket =
            accept_with_timeout(listener.try_clone().unwrap()).expect("token request");
        assert!(read_full_http_request(&mut socket).starts_with(b"POST /token "));
        socket.set_nonblocking(false).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        assert_eq!(
            socket.read(&mut [0]).unwrap(),
            0,
            "deadline closes token request"
        );
        listener.set_nonblocking(true).unwrap();
        assert!(
            matches!(listener.accept(), Err(err) if err.kind() == std::io::ErrorKind::WouldBlock)
        );
    });
    let config = NotificationConfig {
        app_id: Some("mock-token-timeout".into()),
        app_secret: Some("mock-secret".into()),
        user_openid: Some("mock-user".into()),
        ..delivery_config("qqBot")
    };
    let progress = Progress::default();
    run_async(async {
        let service = QqService {
            token_url: &format!("{url}/token"),
            api_url: &url,
        };
        let result = send_qq_bot(
            &qq::Qq::from(config.clone()),
            "test",
            "test",
            Deadline::now() + Duration::from_secs(1),
            &progress,
            service,
        )
        .await;
        progress.lock().unwrap().finish(result);
    });
    server.join().unwrap();
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    assert_eq!(result.status, DeliveryStatus::NotAttempted);
    assert!(matches!(result.phase, DeliveryPhase::Token));
    assert!(matches!(
        result.safe_error_code,
        Some(DeliveryCode::Deadline)
    ));
}

#[test]
fn batch_deadline_keeps_completed_webhook_and_drops_in_flight_request() {
    use std::io::{Read, Write};
    let slow = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let fast = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let configs = [&slow, &fast].map(|socket| NotificationConfig {
        url: Some(format!("http://{}/notify", socket.local_addr().unwrap())),
        body: Some(r#"{"content":"{content}"}"#.into()),
        ..delivery_config("customWebhook")
    });
    let slow_server = std::thread::spawn(move || {
        let mut socket = accept_with_timeout(slow).expect("slow webhook request");
        assert!(read_full_http_request(&mut socket).starts_with(b"POST /notify "));
        socket.set_nonblocking(false).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        assert_eq!(
            socket.read(&mut [0]).unwrap(),
            0,
            "batch must drop the pending request"
        );
    });
    let fast_server = std::thread::spawn(move || {
        let mut socket = accept_with_timeout(fast).expect("fast webhook request");
        read_full_http_request(&mut socket);
        socket
            .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
            .unwrap();
    });
    let results = run_async(async {
        deliver_batch(
            configs.map(|config| (config, None)),
            "test".into(),
            "a b".into(),
            false,
            Deadline::now() + Duration::from_secs(1),
        )
        .await
    });
    slow_server.join().unwrap();
    fast_server.join().unwrap();
    assert_eq!(results[0].status, DeliveryStatus::Unknown);
    assert_eq!(results[1].status, DeliveryStatus::Accepted);
}

#[test]
fn escape_preserves_chinese_and_quotes() {
    assert_eq!(escape_json_string("标题\"测试\""), "标题\\\"测试\\\"");
}

#[test]
fn escape_backslash_not_doubled_wrongly() {
    assert_eq!(escape_json_string("a\\b"), "a\\\\b");
}

#[test]
fn escape_keeps_cr_and_lf_semantics() {
    // CRLF 应转义为 \r\n 字面量，而不是丢弃 \r
    assert_eq!(escape_json_string("a\r\nb"), "a\\r\\nb");
    assert_eq!(escape_json_string("a\nb"), "a\\nb");
}

#[test]
fn escape_tab_and_control_chars() {
    assert_eq!(escape_json_string("a\tb"), "a\\tb");
    assert_eq!(escape_json_string("a\u{1}b"), "a\\u0001b");
}

#[test]
fn render_body_valid_json_with_special_chars() {
    let body = render_custom_body(
        "{\"title\":\"{title}\",\"content\":\"{content}\"}",
        "含\"引号\"",
        "第一行\r\n第二行\t制表",
        "2026-12-07 15:00:00",
    )
    .expect("应生成合法 JSON");
    let value: serde_json::Value = serde_json::from_str(&body).expect("应可解析");
    assert_eq!(value["title"], "含\"引号\"");
    assert_eq!(value["content"], "第一行\r\n第二行\t制表");
}

#[test]
fn render_body_rejects_placeholder_outside_string() {
    let result = render_custom_body("{\"count\":{title}}", "3", "x", "t");
    assert!(result.is_err());
}

#[test]
fn render_body_rejects_invalid_template() {
    let result = render_custom_body("not json {title}", "x", "y", "t");
    assert!(result.is_err());
}

#[test]
fn headers_parse_ok_and_skip_blank_lines() {
    let parsed =
        parse_custom_headers("Authorization: Bearer xxx\n\nX-Env: prod").expect("应解析成功");
    assert_eq!(parsed.len(), 2);
}

#[test]
fn headers_reject_line_without_colon() {
    assert!(parse_custom_headers("Authorization Bearer xxx").is_err());
}

#[test]
fn headers_reject_duplicate_names_case_insensitive() {
    assert!(parse_custom_headers("X-Token: a\nx-token: b").is_err());
}

#[test]
fn qq_secret_decrypt_roundtrip() {
    use aes_gcm::aead::{Aead, KeyInit};
    use aes_gcm::{Aes256Gcm, Key, Nonce};
    use base64::{engine::general_purpose::STANDARD, Engine};

    let key = [3u8; 32];
    let nonce = Nonce::from_slice(&[7u8; 12]);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let combined = cipher
        .encrypt(nonce, b"test-client-secret".as_ref())
        .expect("加密应成功");
    let mut raw = nonce.to_vec();
    raw.extend_from_slice(&combined);
    let encoded = STANDARD.encode(raw);
    assert_eq!(
        decrypt_qq_client_secret(&encoded, &key).expect("解密应成功"),
        "test-client-secret"
    );
    // 密钥错误时必须失败而不是返回乱码
    assert!(decrypt_qq_client_secret(&encoded, &[9u8; 32]).is_err());
}

#[test]
fn chunk_text_short_text_unchanged() {
    assert_eq!(
        chunk_text("一小段文字", 3800),
        vec!["一小段文字".to_string()]
    );
}

#[test]
fn chunk_text_long_text_lossless() {
    let text = "第一行日志\n".repeat(500) + &"尾".repeat(100);
    let chunks = chunk_text(&text, 100);
    assert!(chunks.len() > 1);
    assert!(chunks.iter().all(|c| c.chars().count() <= 100));
    assert_eq!(chunks.concat(), text);
}

#[test]
fn render_body_does_not_re_substitute_inserted_values() {
    // 标题里恰好含有 {time} 字样时不得被二次替换
    let body = render_custom_body(
        "{\"t\":\"{title}\",\"c\":\"{content}\"}",
        "标题 {time} 字面量",
        "正文",
        "2026-12-07 12:00:00",
    )
    .expect("渲染应成功");
    let parsed: serde_json::Value = serde_json::from_str(&body).expect("应为合法 JSON");
    assert_eq!(parsed["t"], "标题 {time} 字面量");
    assert_eq!(parsed["c"], "正文");
}

#[test]
fn render_body_rejects_placeholder_in_key() {
    assert!(render_custom_body("{\"{title}\":\"x\"}", "t", "c", "now").is_err());
}

fn run_async<F: std::future::Future>(future: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("测试运行时创建失败")
        .block_on(future)
}

/// 限时接受一个连接，避免客户端提前失败时测试线程永久阻塞在 accept 上。
fn accept_with_timeout(listener: std::net::TcpListener) -> Option<std::net::TcpStream> {
    listener.set_nonblocking(true).ok()?;
    let timeout = Duration::from_secs(5);
    let stream = run_async(async {
        let listener = tokio::net::TcpListener::from_std(listener).ok()?;
        let (socket, _) = tokio::time::timeout(timeout, listener.accept()).await.ok()?.ok()?;
        socket.into_std().ok()
    })?;
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    Some(stream)
}

/// 读取完整 HTTP 请求（含按 Content-Length 声明的正文），用于确认服务端已收到请求。
fn read_full_http_request(stream: &mut std::net::TcpStream) -> Vec<u8> {
    use std::io::Read;

    let mut data = Vec::new();
    let mut buffer = [0u8; 1024];
    loop {
        let read = match stream.read(&mut buffer) {
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => panic!("读取请求失败: {error}"),
        };
        if read == 0 {
            break;
        }
        data.extend_from_slice(&buffer[..read]);
        if let Some(header_end) = data.windows(4).position(|window| window == b"\r\n\r\n") {
            let headers = String::from_utf8_lossy(&data[..header_end]).to_ascii_lowercase();
            let content_length = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if data.len() >= header_end + 4 + content_length {
                break;
            }
        }
    }
    data
}

#[test]
fn custom_post_keeps_headers_and_expands_json_strings_once() {
    use std::io::Write;

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let mut stream = accept_with_timeout(listener).expect("missing POST request");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let request = String::from_utf8(read_full_http_request(&mut stream)).unwrap();
        stream
            .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
            .unwrap();
        request
    });
    let config: NotificationConfig = serde_json::from_value(serde_json::json!({
        "id": "mock",
        "type": "customWebhook",
        "url": format!("http://{address}/notify"),
        "headers": "X-Existing: old-value\nContent-Type: application/json",
        "body": r#"{"__MXU_PH_TITLE__":"{title}","content":"{content}","time":"{time}"}"#,
    }))
    .unwrap();
    let title = "\"header\" 🦀";
    let content = "line one\nline two\\{time} {title} {content}";
    run_async(async {
        // A new event supplies only its payload. Exercise the public batch
        // entry point, including target preparation and the v2 receipt.
        let results = send_external_notifications_v2(vec![config], title.into(), content.into()).await;
        assert_eq!(results.len(), 1);
        let receipt = serde_json::to_value(&results[0]).unwrap();
        assert_eq!(receipt["id"], "mock");
        assert_eq!(receipt["type"], "customWebhook");
        assert_eq!(receipt["status"], "accepted");
        assert_eq!(receipt["acceptedSegments"], 1);
        assert_eq!(receipt["currentSegment"]["state"], "accepted");
    });

    let request = server.join().unwrap();
    let (headers, body) = request.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with("POST /notify HTTP/1.1\r\n"));
    assert_eq!(headers.to_ascii_lowercase().matches("\r\ncontent-type:").count(), 1);
    assert!(headers
        .to_ascii_lowercase()
        .contains("\r\nx-existing: old-value"));
    let body: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["__MXU_PH_TITLE__"], title);
    assert_eq!(body["content"], content);
    assert!(body["time"]
        .as_str()
        .is_some_and(|time| !time.is_empty() && time != "{time}"));
}

fn test_diagnostic(
    operation: NotificationOperation,
    stage: RequestStage,
    is_timeout: bool,
    is_connect: bool,
    is_request: bool,
) -> NetworkDiagnostic {
    NetworkDiagnostic {
        operation,
        stage,
        is_timeout,
        is_connect,
        is_request,
        io_kind: None,
        os_error: None,
        http_status: None,
    }
}

#[test]
fn network_error_messages_are_actionable_and_do_not_claim_tls() {
    let timeout = test_diagnostic(
        NotificationOperation::QqBindPoll,
        RequestStage::RequestSend,
        true,
        false,
        false,
    );
    assert_eq!(timeout.user_message(), "请求超时，请检查网络后重试。");

    let connect = test_diagnostic(
        NotificationOperation::QqBindStart,
        RequestStage::RequestSend,
        false,
        true,
        false,
    );
    assert_eq!(
        connect.user_message(),
        "无法建立网络连接，请检查网络或代理设置。"
    );

    // 连接失败可能是 DNS、TCP、TLS、代理等任一原因，提示不得推断为证书问题。
    for diagnostic in [&timeout, &connect] {
        let message = diagnostic.user_message();
        assert!(!message.contains("证书"));
        assert!(!message.contains("TLS"));
        assert!(!message.contains("SSL"));
    }

    let read = test_diagnostic(
        NotificationOperation::QqSend,
        RequestStage::ResponseRead,
        false,
        false,
        true,
    );
    assert_eq!(
        read.user_message(),
        "读取服务响应失败，具体诊断信息已记录到日志。"
    );

    let unknown = test_diagnostic(
        NotificationOperation::CustomWebhook,
        RequestStage::RequestSend,
        false,
        false,
        false,
    );
    assert_eq!(
        unknown.user_message(),
        "请求发送失败，具体诊断信息已记录到日志。"
    );

    let build = test_diagnostic(
        NotificationOperation::CustomWebhook,
        RequestStage::ClientBuild,
        false,
        false,
        false,
    );
    assert_eq!(
        build.user_message(),
        "无法初始化网络请求，具体诊断信息已记录到日志。"
    );
}

#[test]
fn diagnostic_log_line_is_whitelisted_and_has_status() {
    let diagnostic = NetworkDiagnostic {
        operation: NotificationOperation::QqSend,
        stage: RequestStage::ResponseRead,
        is_timeout: false,
        is_connect: false,
        is_request: true,
        io_kind: Some("UnexpectedEof".to_string()),
        os_error: Some(10054),
        http_status: Some(503),
    };
    assert_eq!(
        diagnostic.log_line(7),
        "notification_network_error operation=qq_send stage=response_read is_timeout=false is_connect=false is_request=true io_kind=UnexpectedEof os_error=10054 http_status=503 suppressed=7"
    );
}

#[test]
fn unknown_request_error_uses_generic_prompt() {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .no_proxy()
        .build()
        .expect("构建客户端失败");
    // 相对 URL 无法构造请求，但既不是超时也不是连接失败，必须保留为未知原因。
    let error = run_async(async { client.get("not-a-valid-url").send().await })
        .expect_err("非法 URL 应失败");
    let diagnostic = NetworkDiagnostic::from_reqwest(
        NotificationOperation::CustomWebhook,
        RequestStage::RequestSend,
        &error,
        None,
    );
    assert!(!diagnostic.is_timeout);
    assert!(!diagnostic.is_connect);
    assert_eq!(
        diagnostic.user_message(),
        "请求发送失败，具体诊断信息已记录到日志。"
    );
    let line = diagnostic.log_line(0);
    assert!(line.contains("stage=request_send"));
    assert!(line.contains("is_timeout=false"));
    assert!(line.contains("is_connect=false"));
    assert!(!line.contains("not-a-valid-url"));
}

#[test]
fn local_connect_failure_uses_connect_prompt_without_leaking_url() {
    // Keep the port bound but never listen. A concurrent webhook fixture must
    // not claim it between address selection and the connection attempt.
    // Windows 上拒绝连接可能耗时约 2 秒，所以请求超时留足余量；connect_timeout 单独限制建连。
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let addr = socket.local_addr().unwrap();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(5))
        .no_proxy()
        .build()
        .expect("构建客户端失败");
    let error = run_async(async {
        client
            .get(format!(
                "http://{addr}/super-secret-token?openid=secret-openid"
            ))
            .send()
            .await
    })
    .expect_err("本地关闭端口应连接失败");

    let diagnostic = NetworkDiagnostic::from_reqwest(
        NotificationOperation::QqBindStart,
        RequestStage::RequestSend,
        &error,
        None,
    );
    assert!(
        diagnostic.is_connect,
        "本地连接失败应标记 is_connect: {}",
        diagnostic.log_line(0)
    );
    assert!(!diagnostic.is_timeout, "不应把连接失败标记为超时");
    assert_eq!(
        diagnostic.user_message(),
        "无法建立网络连接，请检查网络或代理设置。"
    );
    let line = diagnostic.log_line(0);
    assert!(line.contains("stage=request_send"));
    assert!(!line.contains("super-secret-token"));
    assert!(!line.contains("secret-openid"));
    assert!(!line.contains(&format!("{addr}")));
    assert!(!line.contains("证书"));
    assert!(!line.contains("TLS"));
}

#[test]
fn local_timeout_is_classified_as_timeout() {
    use std::io::Read;

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("绑定本地端口失败");
    let addr = listener.local_addr().expect("读取本地端口失败");
    let server = std::thread::spawn(move || {
        let mut stream = accept_with_timeout(listener).expect("timeout request");
        assert!(read_full_http_request(&mut stream).starts_with(b"GET "));
        assert_eq!(stream.read(&mut [0]).unwrap(), 0, "client must close on timeout");
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(100))
        .no_proxy()
        .build()
        .expect("构建客户端失败");
    let error = run_async(async {
        client
            .get(format!("http://{addr}/super-secret-token"))
            .send()
            .await
    })
    .expect_err("服务端不响应应超时");
    server.join().expect("服务线程失败");

    let diagnostic = NetworkDiagnostic::from_reqwest(
        NotificationOperation::QqToken,
        RequestStage::RequestSend,
        &error,
        None,
    );
    assert!(diagnostic.is_timeout, "应标记 is_timeout");
    assert_eq!(diagnostic.user_message(), "请求超时，请检查网络后重试。");
    let line = diagnostic.log_line(0);
    assert!(line.contains("operation=qq_token"));
    assert!(!line.contains("super-secret-token"));
}

#[test]
fn qq_send_timeout_after_full_request_is_uncertain() {
    use std::io::Read;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("绑定本地端口失败");
    let addr = listener.local_addr().expect("读取本地端口失败");
    let accepted = Arc::new(AtomicUsize::new(0));
    let accepted_server = accepted.clone();
    let server = std::thread::spawn(move || {
        if let Some(mut stream) = accept_with_timeout(listener) {
            accepted_server.fetch_add(1, Ordering::SeqCst);
            let request = read_full_http_request(&mut stream);
            assert!(
                String::from_utf8_lossy(&request).contains("super-secret-body"),
                "服务端应在超时前收到完整请求"
            );
            assert_eq!(stream.read(&mut [0]).unwrap(), 0, "client must abandon the request");
        }
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(300))
        .no_proxy()
        .build()
        .expect("构建客户端失败");
    let error = run_async(async {
        client
            .post(format!("http://{addr}/v2/users/secret-openid/messages"))
            .header("Authorization", "QQBot super-secret-token")
            .json(&serde_json::json!({ "content": "super-secret-body" }))
            .send()
            .await
    })
    .expect_err("服务端延迟响应应超时");
    server.join().expect("服务线程失败");
    assert_eq!(accepted.load(Ordering::SeqCst), 1, "超时后不得自动重发");

    assert!(error.is_timeout());
}

#[test]
fn truncated_response_is_classified_as_response_read() {
    use std::io::{Read, Write};

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("绑定本地端口失败");
    let addr = listener.local_addr().expect("读取本地端口失败");
    let server = std::thread::spawn(move || {
        if let Some(mut stream) = accept_with_timeout(listener) {
            let mut request = [0u8; 1024];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: close\r\n\r\nshort",
            );
            let _ = stream.flush();
        }
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .no_proxy()
        .build()
        .expect("构建客户端失败");
    let status = run_async(async {
        let response = client
            .post(format!("http://{addr}/super-secret-path"))
            .header("Authorization", "Bearer super-secret-header")
            .body("super-secret-body")
            .send()
            .await
            .expect("响应头应成功");
        let status = response.status().as_u16();
        let error = response.text().await.expect_err("截断的响应体应读取失败");
        (status, error)
    });
    server.join().expect("服务线程失败");

    let diagnostic = NetworkDiagnostic::from_reqwest(
        NotificationOperation::CustomWebhook,
        RequestStage::ResponseRead,
        &status.1,
        Some(status.0),
    );
    assert!(!diagnostic.is_timeout);
    assert!(!diagnostic.is_connect);
    assert_eq!(
        diagnostic.user_message(),
        "读取服务响应失败，具体诊断信息已记录到日志。"
    );
    let line = diagnostic.log_line(0);
    assert!(line.contains("stage=response_read"));
    assert!(line.contains("http_status=200"));
    for secret in [
        "super-secret-path",
        "super-secret-header",
        "super-secret-body",
    ] {
        assert!(!line.contains(secret), "日志不应包含 {secret}");
        assert!(!diagnostic.user_message().contains(secret));
    }
}

#[test]
fn poll_log_throttle_limits_repeats_and_respects_reset() {
    let start = Instant::now();
    let mut throttle = PollErrorLogThrottle::default();
    assert_eq!(throttle.allow(start), Some(0));
    assert_eq!(throttle.allow(start + Duration::from_secs(1)), None);
    assert_eq!(throttle.allow(start + Duration::from_secs(2)), None);
    // 到达间隔后放行一条摘要，并带上此前被抑制的 2 条。
    assert_eq!(throttle.allow(start + Duration::from_secs(30)), Some(2));
    assert_eq!(throttle.allow(start + Duration::from_secs(31)), None);

    throttle.reset();
    assert_eq!(throttle.allow(start + Duration::from_secs(31)), Some(0));
}

#[test]
fn poll_log_throttle_is_isolated_per_session() {
    let start = Instant::now();
    let session_a = Mutex::new(PollErrorLogThrottle::default());
    let session_b = Mutex::new(PollErrorLogThrottle::default());

    // 两个会话各自的首条失败都必须可见，不能互相压制。
    assert_eq!(session_a.lock().unwrap().allow(start), Some(0));
    assert_eq!(session_b.lock().unwrap().allow(start), Some(0));
    assert_eq!(
        session_a
            .lock()
            .unwrap()
            .allow(start + Duration::from_secs(1)),
        None
    );
    assert_eq!(
        session_b
            .lock()
            .unwrap()
            .allow(start + Duration::from_secs(1)),
        None
    );

    // A 恢复只重置 A；B 的持续失败仍保持静默，不会被 A 的成功意外放行。
    reset_poll_error_log_throttle(&session_a);
    assert_eq!(
        session_a
            .lock()
            .unwrap()
            .allow(start + Duration::from_secs(2)),
        Some(0)
    );
    assert_eq!(
        session_b
            .lock()
            .unwrap()
            .allow(start + Duration::from_secs(2)),
        None
    );

    // B 到达间隔后仍输出自己的摘要，包含此前被抑制的条数。
    assert_eq!(
        session_b
            .lock()
            .unwrap()
            .allow(start + Duration::from_secs(30)),
        Some(2)
    );
}

#[test]
#[ignore = "manual: point MAA_TLS_TEST_ENDPOINT at a local HTTPS server with an untrusted certificate"]
fn tls_failure_is_not_misreported_as_certificate_error() {
    let endpoint = std::env::var("MAA_TLS_TEST_ENDPOINT")
        .expect("请设置 MAA_TLS_TEST_ENDPOINT 指向使用不受信任证书的本地 HTTPS 服务");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .no_proxy()
        .build()
        .expect("构建客户端失败");
    let error = run_async(async { client.get(&endpoint).send().await })
        .expect_err("不受信任证书应导致 TLS 失败");

    let diagnostic = NetworkDiagnostic::from_reqwest(
        NotificationOperation::QqBindStart,
        RequestStage::RequestSend,
        &error,
        None,
    );
    let line = diagnostic.log_line(0);
    assert!(line.contains("stage=request_send"));
    // 平台无法可靠区分证书、握手、代理等具体 TLS 原因时，只能保留为未知 / 连接失败，
    // 提示与日志都不得声称是证书问题。
    assert!(!diagnostic.user_message().contains("证书"));
    assert!(!diagnostic.user_message().contains("TLS"));
    assert!(!line.contains("证书"));
    assert!(!line.contains("TLS"));
    assert!(!line.contains("https://"));
    eprintln!("TLS diagnostic (sanitized): {line}");
}

#[test]
fn weixin_length_uses_unicode_scalars_including_title_and_separator() {
    assert!(!weixin::too_long("🐟".repeat(1800).chars()));
    let mut config = delivery_config("clawbotLive");
    config.id = "private-binding".into();
    let receipts = run_async(send_external_notifications_v2(
        vec![config], "题".into(), "🐟".repeat(1799),
    ));
    let wire = serde_json::to_value(&receipts[0]).unwrap();
    assert_eq!(wire["status"], "failed");
    assert_eq!(wire["phase"], "validation");
    assert_eq!(wire["currentSegment"]["state"], "not_started");
    assert_eq!(wire["safeErrorCode"], "weixin_too_long");
    check_diagnostic(&receipts[0]);
    assert_eq!(wire["success"], false);
}

fn check_diagnostic(result: &ChannelDeliveryResult) {
    let line = result.evidence().2.diagnostic();
    let safe: serde_json::Value = serde_json::from_str(&line).unwrap();
    let wire = serde_json::to_value(result).unwrap();
    assert_eq!(wire["success"], wire["status"] == "accepted");
    assert_eq!(safe.as_object().unwrap().len(), 6);
    for key in ["status", "phase", "acceptedSegments", "totalSegments", "currentSegment", "safeErrorCode"] {
        assert_eq!(safe[key], wire[key]);
    }
    for forbidden in ["private-binding", "fixture", "private-body", "unique.invalid", "Authorization", "Bearer"] {
        assert!(!line.contains(forbidden));
    }
}

#[test]
fn explicit_second_rejection_preserves_first_acceptance_in_diagnostics() {
    let mut progress = DeliveryProgress::default();
    progress.prepare(1, 2, DeliveryPhase::Response);
    progress.accept();
    progress.prepare(2, 2, DeliveryPhase::Response);
    progress.finish(Err((
        DeliveryCode::QqRejected,
        "private-body https://unique.invalid Authorization: Bearer token".into(),
    )));
    let result = progress.snapshot("fixture", "qqBot", false);
    let wire = serde_json::to_value(&result).unwrap();
    assert_eq!(wire["status"], "partial");
    assert_eq!(wire["acceptedSegments"], 1);
    assert_eq!(wire["currentSegment"]["state"], "rejected");
    check_diagnostic(&result);
}

fn try_accept_within(
    listener: std::net::TcpListener,
    timeout: Duration,
) -> Option<std::net::TcpStream> {
    listener.set_nonblocking(true).unwrap();
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false).unwrap();
                return Some(stream);
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(error) => panic!("accept failed: {error}"),
        }
    }
    None
}

fn serverchan_max_config(send_key: &str) -> NotificationConfig {
    serde_json::from_value(serde_json::json!({
        "id": "serverchan-max",
        "type": "serverChanMax",
        "sendKey": send_key,
    }))
    .unwrap()
}

fn serverchan_max_response(status_line: &str, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status_line}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn serverchan_max_test_key() -> String {
    format!("scx-475415-{}", "Ab3".repeat(8))
}

fn serverchan_max_truncated_response(
    status_line: &str,
    headers: &str,
    partial_body: &str,
    declared_length: usize,
) -> String {
    format!(
        "HTTP/1.1 {status_line}\r\n{headers}Content-Length: {declared_length}\r\nConnection: close\r\n\r\n{partial_body}"
    )
}

fn run_serverchan_max_exchange(response: &str) -> (ChannelDeliveryResult, String) {
    use std::io::Write;

    let key = serverchan_max_test_key();
    let response = response.to_owned();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let mut stream = accept_with_timeout(listener).expect("missing ServerChan Max request");
        let request = String::from_utf8_lossy(&read_full_http_request(&mut stream)).into_owned();
        stream.write_all(response.as_bytes()).unwrap();
        stream.flush().unwrap();
        request
    });
    let endpoint = format!("http://{address}/v1/send");
    let config = serverchan_max_config(&key);
    let progress = Progress::default();
    run_async(async {
        let result = serverchan_max::send_server_chan_max_to(
            &key,
            &endpoint,
            "Test title",
            "Test body",
            Deadline::now() + Duration::from_secs(5),
            &progress,
        )
        .await;
        progress.lock().unwrap().finish(result);
    });
    let request = server.join().unwrap();
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    (result, request)
}

#[test]
fn serverchan_max_key_parsing_derives_endpoint_and_validates_destination() {
    use serverchan_max::{server_chan_max_endpoint, server_chan_max_uid};

    let key = serverchan_max_test_key();
    let token = key.rsplit_once('-').unwrap().1;
    assert_eq!(token.len(), 24);
    assert_eq!(server_chan_max_uid(&key), Ok("475415"));
    assert_eq!(server_chan_max_uid(&format!("  {key}  ")), Ok("475415"));
    assert_eq!(
        server_chan_max_uid(&format!("scx-1-{token}")),
        Ok("1")
    );
    let uid_20 = "1".repeat(20);
    assert_eq!(
        server_chan_max_uid(&format!("scx-{uid_20}-{token}")),
        Ok(uid_20.as_str())
    );
    assert_eq!(
        server_chan_max_endpoint("475415"),
        "https://475415.max.ft07.com/v1/send"
    );
    let too_short = format!("scx-475415-{}", &token[..23]);
    let too_long = format!("scx-475415-{token}x");
    let bad_char = format!("scx-475415-{}_", &token[..23]);
    let invalid_keys = vec![
        String::new(),
        format!("sct-203059-{}", "NmTe".repeat(6)),
        format!("SCX-167461-{}", "JeIh".repeat(6)),
        format!("scx-myi-{}", "KzXg".repeat(6)),
        "scx-475415-".to_string(),
        format!("scx--{token}"),
        "scx-475415-abc-def".to_string(),
        "scx-475415-abc_def".to_string(),
        format!("scx-{}-{token}", "1".repeat(21)),
        too_short,
        too_long,
        bad_char,
    ];
    for invalid in &invalid_keys {
        let error = server_chan_max_uid(invalid).unwrap_err();
        assert!(error.contains("SendKey 格式无效"));
        if invalid.len() >= 4 {
            assert!(!error.contains(invalid), "error leaked key: {error}");
        }
    }
    let valid = serverchan_max_config(&key);
    assert!(valid.valid_automatic_destination());
    assert!(!serverchan_max_config("").valid_automatic_destination());
    assert!(!serverchan_max_config("scx-475415-bad-key").valid_automatic_destination());
    for invalid in &invalid_keys {
        assert!(!serverchan_max_config(invalid).valid_automatic_destination());
    }
    assert!(!delivery_config("serverChanMax").valid_automatic_destination());
}

#[test]
fn serverchan_max_validates_title_and_body_size_before_network() {
    use serverchan_max::{validate_server_chan_max_payload, ServerChanMaxDelivery};

    assert!(validate_server_chan_max_payload("Title", &"x".repeat(32 * 1024)).is_ok());
    assert!(validate_server_chan_max_payload("Title", &"🐟".repeat(8 * 1024)).is_ok());
    assert!(
        validate_server_chan_max_payload("Title", &"x".repeat(32 * 1024 + 1))
            .unwrap_err()
            .contains("32 KB")
    );
    assert!(validate_server_chan_max_payload("   ", "body")
        .unwrap_err()
        .contains("标题"));

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let endpoint = format!("http://{address}/v1/send");
    let cases = [
        (String::new(), "body".to_string()),
        ("Title".to_string(), "x".repeat(32 * 1024 + 1)),
    ];
    for (title, content) in &cases {
        let key = serverchan_max_test_key();
        let config = serverchan_max_config(&key);
        let progress = Progress::default();
        run_async(async {
            let result = ServerChanMaxDelivery {
                send_key: &key,
                endpoint: &endpoint,
                title,
                content,
                deadline: Deadline::now() + Duration::from_secs(5),
                progress: &progress,
            }
            .send(Duration::from_secs(1))
            .await;
            progress.lock().unwrap().finish(result);
        });
        let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
        assert_eq!(result.status, DeliveryStatus::Failed);
        assert_eq!(result.safe_error_code, Some(DeliveryCode::InvalidConfig));
        let error = result.legacy.error.unwrap();
        if title.is_empty() {
            assert!(error.contains("标题"));
        } else {
            assert!(error.contains("32 KB"));
        }
    }
    assert!(
        try_accept_within(listener, Duration::from_millis(100)).is_none(),
        "payload validation must fail before opening a network request"
    );
}

#[test]
fn serverchan_max_receipt_requires_non_empty_unique_push_and_message_ids() {
    use serverchan_max::server_chan_max_confirms_acceptance;

    for accepted in [
        r#"{"pushid":"401","message_id":"401"}"#,
        r#"  {"pushid":"abc","message_id":"def","extra":123}"#,
    ] {
        assert!(server_chan_max_confirms_acceptance(accepted.as_bytes()), "{accepted}");
    }
    for rejected in [
        "",
        "not json",
        r#"["401","402"]"#,
        r#"  ["401","402"]"#,
        r#"{"pushid":"401"}"#,
        r#"{"message_id":"402"}"#,
        r#"{"pushid":"","message_id":"402"}"#,
        r#"{"pushid":"   ","message_id":"402"}"#,
        r#"{"pushid":"401","message_id":""}"#,
        r#"{"pushid":"401","pushid":"402","message_id":"403"}"#,
        r#"{"pushid":"401","message_id":"402","message_id":"403"}"#,
    ] {
        assert!(!server_chan_max_confirms_acceptance(rejected.as_bytes()), "{rejected}");
    }
}

#[test]
fn serverchan_max_posts_bearer_key_as_json_to_v1_send() {
    let key = serverchan_max_test_key();
    let response = serverchan_max_response(
        "200 OK",
        "Content-Type: application/json\r\n",
        r#"{"pushid":"401","message_id":"msg-9"}"#,
    );
    let (result, request) = run_serverchan_max_exchange(&response);
    assert_eq!(result.status, DeliveryStatus::Accepted);
    assert!(result.legacy.success);
    assert!(result.legacy.error.is_none());
    assert_eq!(result.accepted_segments, 1);
    assert_eq!(result.total_segments, Some(1));
    assert_eq!(result.phase, DeliveryPhase::Finished);
    assert!(request.starts_with("POST /v1/send HTTP/1.1\r\n"));
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    let lower = head.to_ascii_lowercase();
    assert!(head.contains(&format!("Bearer {key}")), "{head}");
    assert!(lower.contains("content-type: application/json"));
    let body: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["title"], "Test title");
    assert_eq!(body["desp"], "Test body");
}

#[test]
fn serverchan_max_missing_receipt_and_other_2xx_stay_unknown_with_detail() {
    let key = serverchan_max_test_key();
    for (status, body, expected_detail) in [
        ("200 OK", r#"{"pushid":"401"}"#, "有效受理凭据"),
        ("200 OK", r#"["401","402"]"#, "有效受理凭据"),
        ("202 Accepted", r#"{"pushid":"401","message_id":"402"}"#, "HTTP 202"),
        ("204 No Content", "", "HTTP 204"),
    ] {
        let response = serverchan_max_response(status, "Content-Type: application/json\r\n", body);
        let (result, request) = run_serverchan_max_exchange(&response);
        assert!(request.contains(&key));
        assert_eq!(result.status, DeliveryStatus::Unknown, "{status}: {result:?}");
        assert!(!result.legacy.success);
        assert_eq!(result.current_segment.state, SegmentState::Unknown);
        assert_eq!(
            result.safe_error_code,
            Some(DeliveryCode::ServerChanMaxUnconfirmed)
        );
        let error = result.legacy.error.unwrap();
        assert!(error.contains(expected_detail), "{status}: {error}");
        assert!(error.contains("投递结果未知"), "{status}: {error}");
        assert!(!error.contains(&key));
    }
}

#[test]
fn serverchan_max_classifies_explicit_rejections_without_leaking_key() {
    use serverchan_max::server_chan_max_error_code;

    let key = serverchan_max_test_key();
    let cases = [
        ("400 Bad Request", r#"{"error":"invalid_title"}"#, "标题无效"),
        ("400 Bad Request", r#"{"code":"invalid_body"}"#, "32 KB"),
        ("401 Unauthorized", r#"{"error":"invalid_key"}"#, "SendKey 无效"),
        ("403 Forbidden", r#"{"error":"host_mismatch"}"#, "域名不匹配"),
        ("403 Forbidden", r#"{"error":"key_disabled"}"#, "已停用"),
        ("403 Forbidden", r#"{"error":"banned"}"#, "封禁"),
        ("403 Forbidden", r#"{"error":"forbidden"}"#, "forbidden"),
        ("404 Not Found", "missing", "HTTP 404"),
    ];
    for (status, response_body, expected) in cases {
        let response =
            serverchan_max_response(status, "Content-Type: application/json\r\n", response_body);
        let (result, request) = run_serverchan_max_exchange(&response);
        assert!(request.contains(&key));
        assert_eq!(result.status, DeliveryStatus::Failed, "{status}: {result:?}");
        assert_eq!(result.current_segment.state, SegmentState::Rejected);
        assert_eq!(
            result.safe_error_code,
            Some(DeliveryCode::ServerChanMaxRejected)
        );
        let error = result.legacy.error.unwrap();
        assert!(error.contains(expected), "{status}: {error}");
        assert!(!error.contains(&key), "error leaked key: {error}");
    }
    assert_eq!(server_chan_max_error_code(br#"{"error":"banned"}"#), Some("banned"));
    assert_eq!(
        server_chan_max_error_code(br#"{"code":"key_disabled"}"#),
        Some("key_disabled")
    );
    assert_eq!(server_chan_max_error_code(br#"{"error":"secret-looking"}"#), None);
}

#[test]
fn serverchan_max_429_reports_retry_after_without_retrying() {
    let key = serverchan_max_test_key();
    let response = serverchan_max_response(
        "429 Too Many Requests",
        "Retry-After: 17\r\nContent-Type: application/json\r\n",
        r#"{"error":"too_many_requests","scope":"sendkey"}"#,
    );
    let (result, request) = run_serverchan_max_exchange(&response);
    assert!(request.contains(&key));
    assert_eq!(result.status, DeliveryStatus::Failed);
    assert_eq!(result.current_segment.state, SegmentState::Rejected);
    assert_eq!(
        result.safe_error_code,
        Some(DeliveryCode::ServerChanMaxRateLimited)
    );
    let error = result.legacy.error.unwrap();
    assert!(error.contains("17 秒"), "{error}");
    assert!(error.contains("429"), "{error}");
    assert!(!error.contains(&key));

    for (headers, expected) in [
        ("Content-Type: application/json\r\n", "稍后重试"),
        ("Retry-After: 0\r\nContent-Type: application/json\r\n", "稍后重试"),
    ] {
        let response = serverchan_max_response("429 Too Many Requests", headers, "");
        let (result, _) = run_serverchan_max_exchange(&response);
        assert_eq!(result.status, DeliveryStatus::Failed);
        assert_eq!(
            result.safe_error_code,
            Some(DeliveryCode::ServerChanMaxRateLimited)
        );
        let error = result.legacy.error.unwrap();
        assert!(error.contains(expected), "{error}");
        if headers.contains("Retry-After: 0") {
            assert!(!error.contains("0 秒"), "{error}");
        }
    }
}

#[test]
fn serverchan_max_5xx_returns_unknown_immediately_without_retrying() {
    use std::io::Write;

    for (status, code) in [
        ("500 Internal Server Error", "500"),
        ("502 Bad Gateway", "502"),
        ("503 Service Unavailable", "503"),
        ("504 Gateway Timeout", "504"),
    ] {
        let key = serverchan_max_test_key();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let response = serverchan_max_response(status, "Content-Type: text/plain\r\n", "busy");
        let server = std::thread::spawn(move || {
            let mut stream = accept_with_timeout(listener.try_clone().unwrap())
                .expect("missing ServerChan Max request");
            let request = String::from_utf8_lossy(&read_full_http_request(&mut stream)).into_owned();
            stream.write_all(response.as_bytes()).unwrap();
            stream.flush().unwrap();
            let retried = try_accept_within(listener, Duration::from_millis(150)).is_some();
            (request, retried)
        });
        let endpoint = format!("http://{address}/v1/send");
        let config = serverchan_max_config(&key);
        let progress = Progress::default();
        run_async(async {
            let result = serverchan_max::send_server_chan_max_to(
                &key,
                &endpoint,
                "Test title",
                "Test body",
                Deadline::now() + Duration::from_secs(5),
                &progress,
            )
            .await;
            progress.lock().unwrap().finish(result);
        });
        let (request, retried) = server.join().unwrap();
        assert!(request.contains(&key));
        assert!(!retried, "{status} must not be retried");
        let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
        assert_eq!(result.status, DeliveryStatus::Unknown, "{status}: {result:?}");
        assert_eq!(result.current_segment.state, SegmentState::Unknown, "{status}");
        assert_eq!(
            result.safe_error_code,
            Some(DeliveryCode::ServerChanMaxUnavailable),
            "{status}"
        );
        let error = result.legacy.error.unwrap();
        assert!(error.contains(&format!("HTTP {code}")), "{status}: {error}");
        assert!(error.contains("投递结果未知"), "{status}: {error}");
        assert!(!error.contains(&key));
    }
}

#[test]
fn serverchan_max_5xx_does_not_wait_for_response_body() {
    use std::io::Write;

    let key = serverchan_max_test_key();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let mut stream = accept_with_timeout(listener.try_clone().unwrap())
            .expect("missing ServerChan Max request");
        let _ = read_full_http_request(&mut stream);
        let partial = serverchan_max_truncated_response(
            "502 Bad Gateway",
            "Content-Type: text/plain\r\n",
            "",
            1024,
        );
        stream.write_all(partial.as_bytes()).unwrap();
        stream.flush().unwrap();
        // Hold the body open until the client has already returned.
        let _ = done_rx.recv_timeout(Duration::from_secs(3));
        try_accept_within(listener, Duration::from_millis(120)).is_some()
    });
    let endpoint = format!("http://{address}/v1/send");
    let config = serverchan_max_config(&key);
    let progress = Progress::default();
    let started = std::time::Instant::now();
    run_async(async {
        let result = serverchan_max::ServerChanMaxDelivery {
            send_key: &key,
            endpoint: &endpoint,
            title: "Test title",
            content: "Test body",
            deadline: Deadline::now() + Duration::from_secs(5),
            progress: &progress,
        }
        .send(Duration::from_secs(4))
        .await;
        progress.lock().unwrap().finish(result);
    });
    let elapsed = started.elapsed();
    let _ = done_tx.send(());
    let retried = server.join().unwrap();
    assert!(!retried, "502 must not be retried");
    assert!(elapsed < Duration::from_secs(2), "502 must not wait for body: {elapsed:?}");
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    assert_eq!(result.status, DeliveryStatus::Unknown);
    assert_eq!(
        result.safe_error_code,
        Some(DeliveryCode::ServerChanMaxUnavailable)
    );
    let error = result.legacy.error.unwrap();
    assert!(error.contains("HTTP 502"), "{error}");
    assert!(error.contains("投递结果未知"), "{error}");
}

#[test]
fn serverchan_max_does_not_retry_network_failure_after_send_start() {
    let key = serverchan_max_test_key();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let mut first = accept_with_timeout(listener.try_clone().unwrap())
            .expect("missing ServerChan Max request");
        let request = String::from_utf8_lossy(&read_full_http_request(&mut first)).into_owned();
        drop(first);
        let retried = try_accept_within(listener, Duration::from_millis(200)).is_some();
        (request, retried)
    });
    let endpoint = format!("http://{address}/v1/send");
    let config = serverchan_max_config(&key);
    let progress = Progress::default();
    run_async(async {
        let result = serverchan_max::send_server_chan_max_to(
            &key,
            &endpoint,
            "Test title",
            "Test body",
            Deadline::now() + Duration::from_secs(5),
            &progress,
        )
        .await;
        progress.lock().unwrap().finish(result);
    });
    let (request, retried) = server.join().unwrap();
    assert!(request.contains(&key));
    assert!(!retried, "a lost response after Send must not be retried");
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    assert_eq!(result.status, DeliveryStatus::Unknown);
    assert_eq!(result.current_segment.state, SegmentState::Unknown);
    assert_eq!(result.safe_error_code, Some(DeliveryCode::RequestFailed));
    let error = result.legacy.error.unwrap();
    assert!(error.contains("投递结果未知"), "{error}");
    assert!(!error.contains(&key));
}

#[test]
fn serverchan_max_does_not_retry_2xx_response_read_failure() {
    use std::io::Write;

    let key = serverchan_max_test_key();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let mut stream = accept_with_timeout(listener.try_clone().unwrap())
            .expect("missing ServerChan Max request");
        let request = String::from_utf8_lossy(&read_full_http_request(&mut stream)).into_owned();
        let truncated = serverchan_max_truncated_response(
            "200 OK",
            "Content-Type: application/json\r\n",
            r#"{"pushid":"401""#,
            64,
        );
        stream.write_all(truncated.as_bytes()).unwrap();
        stream.flush().unwrap();
        drop(stream);
        let retried = try_accept_within(listener, Duration::from_millis(200)).is_some();
        (request, retried)
    });
    let endpoint = format!("http://{address}/v1/send");
    let config = serverchan_max_config(&key);
    let progress = Progress::default();
    run_async(async {
        let result = serverchan_max::send_server_chan_max_to(
            &key,
            &endpoint,
            "Test title",
            "Test body",
            Deadline::now() + Duration::from_secs(5),
            &progress,
        )
        .await;
        progress.lock().unwrap().finish(result);
    });
    let (request, retried) = server.join().unwrap();
    assert!(request.contains(&key));
    assert!(!retried, "2xx response read failure must not be retried");
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    assert_eq!(result.status, DeliveryStatus::Unknown);
    assert_eq!(result.current_segment.state, SegmentState::Unknown);
    assert_eq!(result.safe_error_code, Some(DeliveryCode::ResponseReadFailed));
    let error = result.legacy.error.unwrap();
    assert!(error.contains("投递结果未知"), "{error}");
    assert!(!error.contains(&key));
}

#[test]
fn serverchan_max_does_not_retry_2xx_response_read_timeout() {
    use std::io::{Read, Write};

    let key = serverchan_max_test_key();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let mut stream = accept_with_timeout(listener.try_clone().unwrap())
            .expect("missing ServerChan Max request");
        let request = String::from_utf8_lossy(&read_full_http_request(&mut stream)).into_owned();
        let partial = serverchan_max_truncated_response(
            "200 OK",
            "Content-Type: application/json\r\n",
            r#"{"pushid":"401""#,
            64,
        );
        stream.write_all(partial.as_bytes()).unwrap();
        stream.flush().unwrap();
        assert_eq!(
            stream.read(&mut [0]).unwrap(),
            0,
            "client must close after response read timeout"
        );
        let retried = try_accept_within(listener, Duration::from_millis(150)).is_some();
        (request, retried)
    });
    let endpoint = format!("http://{address}/v1/send");
    let config = serverchan_max_config(&key);
    let progress = Progress::default();
    run_async(async {
        let result = serverchan_max::ServerChanMaxDelivery {
            send_key: &key,
            endpoint: &endpoint,
            title: "Test title",
            content: "Test body",
            deadline: Deadline::now() + Duration::from_secs(5),
            progress: &progress,
        }
        .send(Duration::from_millis(150))
        .await;
        progress.lock().unwrap().finish(result);
    });
    let (request, retried) = server.join().unwrap();
    assert!(request.contains(&key));
    assert!(!retried, "2xx response read timeout must not be retried");
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    assert_eq!(result.status, DeliveryStatus::Unknown);
    assert_eq!(result.current_segment.state, SegmentState::Unknown);
    assert_eq!(result.safe_error_code, Some(DeliveryCode::Deadline));
}

#[test]
fn serverchan_max_does_not_retry_body_read_failure_for_4xx_or_429() {
    use std::io::Write;

    let cases = [
        ("400 Bad Request", "Content-Type: application/json\r\n", DeliveryCode::ServerChanMaxRejected, "HTTP 400"),
        ("401 Unauthorized", "Content-Type: application/json\r\n", DeliveryCode::ServerChanMaxRejected, "SendKey 无效"),
        ("403 Forbidden", "Content-Type: application/json\r\n", DeliveryCode::ServerChanMaxRejected, "HTTP 403"),
        ("429 Too Many Requests", "Retry-After: 17\r\nContent-Type: application/json\r\n", DeliveryCode::ServerChanMaxRateLimited, "17 秒"),
        ("429 Too Many Requests", "Retry-After: 0\r\nContent-Type: application/json\r\n", DeliveryCode::ServerChanMaxRateLimited, "稍后重试"),
    ];
    for (status_line, headers, expected_code, expected_message) in cases {
        let key = serverchan_max_test_key();
        let server_key = key.clone();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut first = accept_with_timeout(listener.try_clone().unwrap())
                .expect("missing ServerChan Max request");
            let request = String::from_utf8_lossy(&read_full_http_request(&mut first)).into_owned();
            let truncated =
                serverchan_max_truncated_response(status_line, headers, r#"{"error":"x""#, 64);
            first.write_all(truncated.as_bytes()).unwrap();
            first.flush().unwrap();
            drop(first);
            let retried = try_accept_within(listener, Duration::from_millis(150)).is_some();
            (request, retried)
        });
        let endpoint = format!("http://{address}/v1/send");
        let config = serverchan_max_config(&key);
        let progress = Progress::default();
        run_async(async {
            let result = serverchan_max::send_server_chan_max_to(
                &key,
                &endpoint,
                "Test title",
                "Test body",
                Deadline::now() + Duration::from_secs(5),
                &progress,
            )
            .await;
            progress.lock().unwrap().finish(result);
        });
        let (request, retried) = server.join().unwrap();
        assert!(request.contains(&server_key));
        assert!(!retried, "{status_line} must not be retried");
        let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
        assert_eq!(result.status, DeliveryStatus::Failed, "{status_line}: {result:?}");
        assert_eq!(result.current_segment.state, SegmentState::Rejected);
        assert_eq!(result.safe_error_code, Some(expected_code));
        let error = result.legacy.error.unwrap();
        assert!(error.contains(expected_message), "{status_line}: {error}");
        assert!(!error.contains(&key));
    }
}

#[test]
fn serverchan_max_batch_deadline_keeps_explicit_rejection_while_reading_body() {
    use std::io::{Read, Write};

    for (status_line, expected_message) in [
        ("400 Bad Request", "HTTP 400"),
        ("403 Forbidden", "HTTP 403"),
    ] {
        let key = serverchan_max_test_key();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut stream = accept_with_timeout(listener).expect("missing ServerChan Max request");
            let request = String::from_utf8_lossy(&read_full_http_request(&mut stream)).into_owned();
            let partial = serverchan_max_truncated_response(
                status_line,
                "Content-Type: application/json\r\n",
                r#"{"error":"x""#,
                64,
            );
            stream.write_all(partial.as_bytes()).unwrap();
            stream.flush().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            assert_eq!(stream.read(&mut [0]).unwrap(), 0);
            request
        });
        let endpoint = format!("http://{address}/v1/send");
        let task_key = key.clone();
        let results = run_async(async move {
            let outer_deadline = Deadline::now() + Duration::from_millis(200);
            let inner_deadline = Deadline::now() + Duration::from_secs(5);
            let job = executor::Job {
                id: "serverchan-max".into(),
                kind: "serverChanMax".into(),
                guard: None,
                send: move |progress: Progress| async move {
                    serverchan_max::ServerChanMaxDelivery {
                        send_key: &task_key,
                        endpoint: &endpoint,
                        title: "Test title",
                        content: "Test body",
                        deadline: inner_deadline,
                        progress: &progress,
                    }
                    .send(Duration::from_secs(5))
                    .await
                },
            };
            executor::execute([job], outer_deadline).await
        });
        let request = server.join().unwrap();
        assert!(request.contains(&key));
        assert_eq!(results.len(), 1);
        let result = &results[0];
        assert_eq!(result.status, DeliveryStatus::Failed, "{status_line}: {result:?}");
        assert_eq!(result.current_segment.state, SegmentState::Rejected);
        assert_eq!(result.safe_error_code, Some(DeliveryCode::ServerChanMaxRejected));
        let error = result.legacy.error.as_deref().unwrap();
        assert!(error.contains(expected_message), "{status_line}: {error}");
        assert!(!error.contains(&key));
    }
}

#[test]
fn serverchan_max_timeout_remains_unknown_without_leaking_key() {
    use std::io::Read;

    let key = serverchan_max_test_key();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let mut stream =
            accept_with_timeout(listener.try_clone().unwrap()).expect("missing timeout request");
        let request = String::from_utf8_lossy(&read_full_http_request(&mut stream)).into_owned();
        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        assert_eq!(stream.read(&mut [0]).unwrap(), 0, "client must close on timeout");
        let retried = try_accept_within(listener, Duration::from_millis(150)).is_some();
        (request, retried)
    });
    let endpoint = format!("http://{address}/v1/send");
    let config = serverchan_max_config(&key);
    let progress = Progress::default();
    run_async(async {
        let result = serverchan_max::send_server_chan_max_to(
            &key,
            &endpoint,
            "Test title",
            "Test body",
            Deadline::now() + Duration::from_millis(300),
            &progress,
        )
        .await;
        progress.lock().unwrap().finish(result);
    });
    let (request, retried) = server.join().unwrap();
    assert!(request.contains(&key));
    assert!(!retried, "send timeout must not be retried");
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    assert_eq!(result.status, DeliveryStatus::Unknown);
    assert_eq!(result.current_segment.state, SegmentState::Unknown);
    assert_eq!(result.safe_error_code, Some(DeliveryCode::Deadline));
    let error = result.legacy.error.unwrap();
    assert!(error.contains("投递结果未知"));
    assert!(!error.contains(&key));
}

#[test]
fn serverchan_max_invalid_key_fails_before_network_and_never_echoes_key() {
    let key = "scx-123456-not-valid";
    let config = serverchan_max_config(key);
    let scm = serverchan_max::ServerChanMax {
        send_key: key.to_string(),
    };
    let progress = Progress::default();
    run_async(async {
        let result = serverchan_max::send_server_chan_max(
            &scm,
            "Test title",
            "Test body",
            Deadline::now() + Duration::from_secs(5),
            &progress,
        )
        .await;
        progress.lock().unwrap().finish(result);
    });
    let result = progress.lock().unwrap().snapshot(&config.id, &config.kind, false);
    assert_eq!(result.status, DeliveryStatus::Failed);
    assert_eq!(result.safe_error_code, Some(DeliveryCode::InvalidConfig));
    let error = result.legacy.error.unwrap();
    assert!(error.contains("SendKey 格式无效"));
    assert!(!error.contains(key));
}

#[test]
fn serverchan_max_sealed_send_key_is_rejected_before_network() {
    let config = serverchan_max_config("enc:v2:sealed-value");
    let results = run_async(deliver_batch(
        [(config, None)],
        "Test title".into(),
        "Test body".into(),
        true,
        Deadline::now() + Duration::from_secs(5),
    ));
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].status, DeliveryStatus::Failed);
    assert_eq!(results[0].safe_error_code, Some(DeliveryCode::InvalidConfig));
    assert!(!results[0].legacy.error.as_deref().unwrap().contains("sealed-value"));
}
