//! Multi-server Community Market adapter for gameta.gg (Asia / US / EU / CHT).
//!
//! Fetches public JSON feeds from `https://gameta.gg/petit-planet/api/*` and normalizes
//! them into the exact `AggregatorListData` / `AggregatorItem` contract used by the UI.

use super::{
    read_bounded_body, window_key, AggregatorEndpoint, AggregatorError, AggregatorFetchRequest,
    AggregatorFetchResponse, COOLDOWN,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap},
    sync::OnceLock,
};
use tokio::sync::Mutex;

const GAMETA_ORIGIN: &str = "https://gameta.gg";
const RAW_CACHE_CAPACITY: usize = 32;

struct RawCacheEntry {
    expires_at: i64,
    value: Value,
}

fn item_names_map() -> &'static HashMap<u64, String> {
    static MAP: OnceLock<HashMap<u64, String>> = OnceLock::new();
    MAP.get_or_init(|| {
        let raw: HashMap<String, String> =
            serde_json::from_str(include_str!("gameta_item_names.json")).unwrap_or_default();
        raw.into_iter()
            .filter_map(|(k, v)| k.parse::<u64>().ok().map(|id| (id, v)))
            .collect()
    })
}

fn raw_cache() -> &'static Mutex<HashMap<String, RawCacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, RawCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn gameta_server_code(source: Option<&str>) -> Option<&'static str> {
    match source {
        Some("gameta_asia") => Some("asia"),
        Some("gameta_us") => Some("us"),
        Some("gameta_eu") => Some("eu"),
        Some("gameta_cht") => Some("cht"),
        _ => None,
    }
}

pub(super) async fn clear_gameta_cache() {
    raw_cache().lock().await.clear();
}

fn resolve_item_name(id: u64) -> String {
    item_names_map()
        .get(&id)
        .cloned()
        .unwrap_or_else(|| format!("#{id}"))
}

fn matches_search_terms(haystack: &str, search: &str) -> bool {
    let trimmed = search.trim();
    if trimmed.is_empty() {
        return true;
    }
    let hay = haystack.to_lowercase();
    // Frontend may pass multiple localized aliases separated by `|`
    trimmed
        .split('|')
        .map(str::trim)
        .filter(|term| !term.is_empty())
        .any(|term| hay.contains(&term.to_lowercase()))
}

async fn fetch_gameta_json(
    client: &reqwest::Client,
    path: &str,
    ttl_ms: i64,
    force_refresh: bool,
    now: i64,
) -> Result<(Value, bool), AggregatorError> {
    if !force_refresh {
        let guard = raw_cache().lock().await;
        if let Some(entry) = guard.get(path) {
            if now < entry.expires_at {
                return Ok((entry.value.clone(), true));
            }
        }
    }

    let req = client
        .get(format!("{GAMETA_ORIGIN}{path}"))
        .header(reqwest::header::USER_AGENT, "Mozilla/5.0")
        .header(reqwest::header::ACCEPT_ENCODING, "gzip");
    let resp = req
        .send()
        .await
        .map_err(|_| AggregatorError::upstream(503, 0))?;
    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        return Err(AggregatorError::upstream(status, 0));
    }
    let body = read_bounded_body(resp).await?;
    let parsed: Value =
        serde_json::from_slice(&body).map_err(|_| AggregatorError::upstream(502, 0))?;

    let mut guard = raw_cache().lock().await;
    if guard.len() >= RAW_CACHE_CAPACITY {
        guard.retain(|_, v| v.expires_at > now);
        if guard.len() >= RAW_CACHE_CAPACITY {
            if let Some(oldest_key) = guard.keys().next().cloned() {
                guard.remove(&oldest_key);
            }
        }
    }
    guard.insert(
        path.to_owned(),
        RawCacheEntry {
            expires_at: now + ttl_ms,
            value: parsed.clone(),
        },
    );
    Ok((parsed, false))
}

fn paginate(items: Vec<Value>, page: usize, limit: usize) -> Value {
    let total = items.len();
    let total_pages = if total == 0 {
        0
    } else {
        total.div_ceil(limit.max(1))
    };
    let start = page.saturating_sub(1).saturating_mul(limit);
    let sliced: Vec<Value> = if start >= total {
        Vec::new()
    } else {
        items.into_iter().skip(start).take(limit).collect()
    };
    json!({
        "items": sliced,
        "pagination": {
            "page": page,
            "limit": limit,
            "total": total,
            "totalPages": total_pages,
        }
    })
}

fn extract_market_rows(
    market: &Value,
    crop_filter: &str,
    search: &str,
    sort_asc: bool,
) -> (Vec<String>, Vec<Value>) {
    let planets = market
        .get("planets")
        .and_then(|v| v.as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let mut all_crops = BTreeSet::new();
    let mut rows: Vec<(i64, Value)> = Vec::new();

    for planet in planets {
        if planet.get("current").and_then(|v| v.as_bool()) != Some(true) {
            continue;
        }
        let Some(gm) = planet.get("greenmarket") else {
            continue;
        };
        if gm.get("open").and_then(|v| v.as_bool()) == Some(false) {
            continue;
        }
        let Some(crops) = gm.get("crops").and_then(|v| v.as_array()) else {
            continue;
        };
        let code = planet
            .get("code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let pid = planet
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or(code);
        let planet_name = planet
            .get("planet")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                planet
                    .get("name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or(code);

        let mut crop_entries: Vec<(String, i64, i64)> = Vec::new();
        for c in crops {
            let Some(cid) = c.get("item_id").and_then(|v| v.as_u64()) else {
                continue;
            };
            let coin = c.get("coin").and_then(|v| v.as_i64()).unwrap_or(0);
            let pct = c.get("pct").and_then(|v| v.as_i64()).unwrap_or(0);
            if coin <= 0 {
                continue;
            }
            let cname = resolve_item_name(cid);
            all_crops.insert(cname.clone());
            crop_entries.push((cname, coin, pct));
        }
        if crop_entries.is_empty() {
            continue;
        }

        let filtered: Vec<(String, i64, i64)> = if crop_filter.is_empty() {
            crop_entries
        } else {
            crop_entries
                .into_iter()
                .filter(|(name, _, _)| name == crop_filter)
                .collect()
        };
        if filtered.is_empty() {
            continue;
        }

        let mut best_coin = 0_i64;
        let mut best_pct = i64::MIN;
        let mut best_name = String::new();
        let mut crops_json = Vec::with_capacity(filtered.len());
        let mut search_blob = format!("{code} {planet_name}");
        for (cname, coin, pct) in &filtered {
            crops_json.push(json!({ "crop": cname, "price": coin }));
            search_blob.push(' ');
            search_blob.push_str(cname);
            if *coin > best_coin {
                best_coin = *coin;
                best_name = cname.clone();
            }
            if *pct > best_pct {
                best_pct = *pct;
            }
        }

        if !matches_search_terms(&search_blob, search) {
            continue;
        }

        let crops_data = serde_json::to_string(&crops_json).unwrap_or_else(|_| "[]".into());
        let note = if best_pct > i64::MIN {
            if best_pct >= 0 {
                format!("+{best_pct}%")
            } else {
                format!("{best_pct}%")
            }
        } else {
            String::new()
        };

        rows.push((
            best_coin,
            json!({
                "id": format!("gm-{pid}"),
                "star_code": code,
                "author_name": planet_name,
                "related_name": best_name,
                "related_value": best_coin,
                "price": best_coin,
                "crops_data": crops_data,
                "notes": note,
                "status": "active",
            }),
        ));
    }

    if sort_asc {
        rows.sort_by_key(|(price, _)| *price);
    } else {
        rows.sort_by_key(|(price, _)| std::cmp::Reverse(*price));
    }

    let items = rows.into_iter().map(|(_, v)| v).collect();
    (all_crops.into_iter().collect(), items)
}

pub(super) async fn fetch_gameta(
    client: &reqwest::Client,
    request: &AggregatorFetchRequest,
    server: &str,
    cache_key: String,
    now: i64,
) -> Result<AggregatorFetchResponse, AggregatorError> {
    let endpoint = request.endpoint;
    let page = request.page.unwrap_or(1).clamp(1, 1000) as usize;
    let limit = request
        .limit
        .unwrap_or(match endpoint {
            AggregatorEndpoint::VegetablePrices | AggregatorEndpoint::FeaturedFlowers => 30,
            _ => 24,
        })
        .clamp(1, 50) as usize;
    let force = request.force_refresh == Some(true);
    let search = request.search.as_deref().unwrap_or("").trim();
    let crop_filter = request.crop.as_deref().unwrap_or("").trim();
    let sort_asc = request.order.as_deref() == Some("asc");

    let (data, from_cache, ttl) = match endpoint {
        AggregatorEndpoint::VegetablePreset => {
            let (raw, hit) = fetch_gameta_json(
                client,
                &format!("/petit-planet/api/planets/market?server={server}"),
                90_000,
                force,
                now,
            )
            .await?;
            let (crops, _) = extract_market_rows(&raw, "", "", false);
            (json!({ "crops": crops, "locked": false }), hit, 90_000)
        }
        AggregatorEndpoint::VegetablePrices => {
            let (raw, hit) = fetch_gameta_json(
                client,
                &format!("/petit-planet/api/planets/market?server={server}"),
                90_000,
                force,
                now,
            )
            .await?;
            let (_, items) = extract_market_rows(&raw, crop_filter, search, sort_asc);
            (paginate(items, page, limit), hit, 90_000)
        }
        AggregatorEndpoint::VegetableExport => {
            let (raw, hit) = fetch_gameta_json(
                client,
                &format!("/petit-planet/api/planets/market?server={server}"),
                90_000,
                force,
                now,
            )
            .await?;
            let (_, items) = extract_market_rows(&raw, crop_filter, search, false);
            let lines: Vec<String> = items
                .into_iter()
                .take(20)
                .map(|item| {
                    let crop = item
                        .get("related_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let price = item
                        .get("related_value")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let code = item
                        .get("star_code")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    format!("{crop}: {price} · {code}")
                })
                .collect();
            (json!({ "text": lines.join("\n") }), hit, 30_000)
        }
        AggregatorEndpoint::ShopItems => {
            let (raw, hit) = fetch_gameta_json(
                client,
                &format!("/petit-planet/api/planets/glenn?server={server}"),
                120_000,
                force,
                now,
            )
            .await?;
            let glenn_items = raw
                .get("items")
                .and_then(|v| v.as_array())
                .map(Vec::as_slice)
                .unwrap_or(&[]);

            if !search.is_empty() {
                let mut matched: Vec<(u64, String, i64, i64)> = Vec::new();
                for entry in glenn_items {
                    let Some(id) = entry.get("id").and_then(|v| v.as_u64()) else {
                        continue;
                    };
                    let name = resolve_item_name(id);
                    let hay = format!("{name} #{id}");
                    if matches_search_terms(&hay, search) {
                        let price = entry.get("price").and_then(|v| v.as_i64()).unwrap_or(0);
                        let count = entry.get("n").and_then(|v| v.as_i64()).unwrap_or(0);
                        matched.push((id, name, price, count));
                    }
                }
                matched.sort_by_key(|(_, _, _, count)| *count);

                let mut seller_cards: Vec<Value> = Vec::new();
                for (id, name, default_price, _) in matched.into_iter().take(4) {
                    if let Ok((seller_raw, _)) = fetch_gameta_json(
                        client,
                        &format!("/petit-planet/api/planets/glenn/item?server={server}&id={id}"),
                        120_000,
                        force,
                        now,
                    )
                    .await
                    {
                        if let Some(sellers) =
                            seller_raw.get("sellers").and_then(|v| v.as_array())
                        {
                            for seller in sellers.iter().take(30) {
                                let code = seller
                                    .get("code")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                let sid = seller
                                    .get("id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or(code);
                                let price = seller
                                    .get("price")
                                    .and_then(|v| v.as_i64())
                                    .unwrap_or(default_price);
                                seller_cards.push(json!({
                                    "id": format!("glenn-{id}-{sid}"),
                                    "item_name": name,
                                    "price": price,
                                    "item_count": 1,
                                    "star_code": code,
                                    "author_name": format!("gameta · {}", server.to_uppercase()),
                                    "status": "active",
                                }));
                            }
                        }
                    }
                }
                (paginate(seller_cards, page, limit), hit, 120_000)
            } else {
                let mut catalog_rows: Vec<(i64, Value)> = Vec::new();
                for entry in glenn_items {
                    let Some(id) = entry.get("id").and_then(|v| v.as_u64()) else {
                        continue;
                    };
                    let price = entry.get("price").and_then(|v| v.as_i64()).unwrap_or(0);
                    let planet_count = entry.get("n").and_then(|v| v.as_i64()).unwrap_or(0);
                    let name = resolve_item_name(id);
                    catalog_rows.push((
                        planet_count,
                        json!({
                            "id": format!("glenn-cat-{id}"),
                            "item_name": name,
                            "price": price,
                            "item_count": planet_count,
                            "author_name": format!("{} ({})", server.to_uppercase(), planet_count),
                            "gameta_catalog_item": true,
                            "status": "active",
                        }),
                    ));
                }
                catalog_rows.sort_by_key(|(count, _)| *count);
                let items = catalog_rows.into_iter().map(|(_, v)| v).collect();
                (paginate(items, page, limit), hit, 120_000)
            }
        }
        AggregatorEndpoint::ConsignmentItems => {
            let (raw, hit) = fetch_gameta_json(
                client,
                &format!("/petit-planet/api/trading/listings?server={server}"),
                90_000,
                force,
                now,
            )
            .await?;
            let listings = raw
                .get("listings")
                .and_then(|v| v.as_array())
                .map(Vec::as_slice)
                .unwrap_or(&[]);

            let mut items: Vec<Value> = Vec::new();
            for entry in listings {
                if entry.get("sold").is_some_and(|v| !v.is_null()) {
                    continue;
                }
                let Some(item_id) = entry.get("item").and_then(|v| v.as_u64()) else {
                    continue;
                };
                let name = resolve_item_name(item_id);
                let code = entry
                    .get("code")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let author = entry
                    .get("name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| {
                        entry
                            .get("planet")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                    })
                    .unwrap_or(code);
                let hay = format!("{name} {code} {author} #{item_id}");
                if !matches_search_terms(&hay, search) {
                    continue;
                }
                let id = entry
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(code);
                let count = entry.get("n").and_then(|v| v.as_i64()).unwrap_or(1);
                let price = entry.get("price").and_then(|v| v.as_i64());
                let added = entry
                    .get("added")
                    .or_else(|| entry.get("checked"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                items.push(json!({
                    "id": format!("rack-{id}"),
                    "item_name": name,
                    "item_count": count,
                    "price": price,
                    "star_code": code,
                    "author_name": author,
                    "created_at": added,
                    "status": "active",
                }));
            }
            (paginate(items, page, limit), hit, 90_000)
        }
        AggregatorEndpoint::WantedItems => {
            let (raw, hit) = fetch_gameta_json(
                client,
                &format!("/petit-planet/api/trading/requests?server={server}"),
                90_000,
                force,
                now,
            )
            .await?;
            let requests = raw
                .get("requests")
                .and_then(|v| v.as_array())
                .map(Vec::as_slice)
                .unwrap_or(&[]);

            let mut items: Vec<Value> = Vec::new();
            for entry in requests {
                let want = entry
                    .get("want")
                    .and_then(|v| v.as_array())
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let Some(first) = want.first().and_then(|v| v.as_array()) else {
                    continue;
                };
                let Some(first_id) = first.first().and_then(|v| v.as_u64()) else {
                    continue;
                };
                let first_qty = first.get(1).and_then(|v| v.as_i64()).unwrap_or(1);
                let first_name = resolve_item_name(first_id);

                let mut extra_parts: Vec<String> = Vec::new();
                for pair in want.iter().skip(1) {
                    if let Some(arr) = pair.as_array() {
                        if let Some(iid) = arr.first().and_then(|v| v.as_u64()) {
                            let qty = arr.get(1).and_then(|v| v.as_i64()).unwrap_or(1);
                            extra_parts.push(format!("{} ×{}", resolve_item_name(iid), qty));
                        }
                    }
                }

                let uid = entry.get("uid").and_then(|v| v.as_str()).unwrap_or("");
                let author = entry
                    .get("name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(uid);
                let hay = format!("{first_name} {} {uid} {author}", extra_parts.join(" "));
                if !matches_search_terms(&hay, search) {
                    continue;
                }

                let give = entry.get("give");
                let give_kind = give
                    .and_then(|g| g.get("kind"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let price = if give_kind == "dough" {
                    give.and_then(|g| g.get("n")).and_then(|v| v.as_i64())
                } else {
                    None
                };

                let notes = extra_parts.join(", ");
                let id = entry
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(uid);
                let at = entry.get("at").and_then(|v| v.as_str()).unwrap_or("");
                items.push(json!({
                    "id": format!("req-{id}"),
                    "item_name": first_name,
                    "item_count": first_qty,
                    "price": price,
                    "author_uid": uid,
                    "author_name": author,
                    "notes": notes,
                    "created_at": at,
                    "status": "active",
                }));
            }
            (paginate(items, page, limit), hit, 90_000)
        }
        AggregatorEndpoint::FeaturedFlowers => (paginate(Vec::new(), page, limit), true, 120_000),
        AggregatorEndpoint::ShopHot => (json!({ "searched": [], "copied": [] }), true, 120_000),
        AggregatorEndpoint::ShopItemCatalog => (json!({ "items": [] }), true, 120_000),
        AggregatorEndpoint::MyPosts => (json!({ "items": [] }), true, 0),
        AggregatorEndpoint::WantedOffers => (json!({ "offers": [] }), true, 0),
    };

    Ok(AggregatorFetchResponse {
        endpoint,
        cache_key,
        source: if from_cache {
            "memory_cache".into()
        } else {
            "network_fresh".into()
        },
        stale: false,
        degraded_reason: None,
        fetched_at: now,
        expires_at: now + ttl,
        cooldown_until: now + COOLDOWN,
        etag: None,
        upstream_status: Some(200),
        window_key: window_key(endpoint, now),
        data,
    })
}
