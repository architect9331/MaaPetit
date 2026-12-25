//! Account HTTP endpoints.
use super::*;

pub(super) async fn get_account_state() -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_account_state()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct RedeemCodesQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    #[serde(rename = "forceRefresh")]
    force_refresh: Option<bool>,
}

#[derive(serde::Deserialize)]
pub(super) struct RedeemCodeStatusPayload {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    code: String,
    redeemed: bool,
}

pub(super) async fn get_redeem_codes_state(
    Query(query): Query<RedeemCodesQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_redeem_codes_state(
        &maapetit_platform::build_user_agent(),
        query.account_key,
        query.force_refresh,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn set_redeem_code_status(
    State(state): State<WebState>,
    Json(payload): Json<RedeemCodeStatusPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::set_redeem_code_status(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::RedeemCodesChanged);
        },
        payload.account_key,
        payload.code,
        payload.redeemed,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct CuisineRecordQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
}

#[derive(serde::Deserialize)]
pub(super) struct CuisineRecordPayload {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    patch: serde_json::Value,
}

pub(super) async fn get_cuisine_record(
    Query(query): Query<CuisineRecordQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_cuisine_record(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn update_cuisine_record(
    State(state): State<WebState>,
    Json(payload): Json<CuisineRecordPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_cuisine_record(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.account_key,
        payload.patch,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn get_backpack(
    Query(query): Query<CuisineRecordQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_backpack(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct BackpackScanPayload {
    #[serde(rename = "accountKey")]
    account_key: String,
    sections: serde_json::Map<String, serde_json::Value>,
    ingredients: Option<serde_json::Value>,
}

#[derive(serde::Deserialize)]
pub(super) struct BackpackEditPayload {
    #[serde(rename = "accountKey")]
    account_key: String,
    changes: serde_json::Map<String, serde_json::Value>,
}

pub(super) async fn edit_backpack(
    State(state): State<WebState>,
    Json(payload): Json<BackpackEditPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::edit_backpack(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.account_key,
        payload.changes,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn save_backpack_scan(
    State(state): State<WebState>,
    Json(payload): Json<BackpackScanPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::save_backpack_scan(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.account_key,
        payload.sections,
        payload.ingredients,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct IngredientGroupsPayload {
    groups: serde_json::Map<String, serde_json::Value>,
}

pub(super) async fn get_ingredient_groups()
-> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_ingredient_groups()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn update_ingredient_groups(
    State(state): State<WebState>,
    Json(payload): Json<IngredientGroupsPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_ingredient_groups(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.groups,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct AccountChanges {
    #[serde(rename = "accountKey")]
    account_key: String,
    changes: serde_json::Map<String, serde_json::Value>,
}

pub(super) async fn get_neighbors()
-> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_neighbors()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn update_neighbors(
    State(state): State<WebState>,
    Json(payload): Json<AccountChanges>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_neighbors(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::NeighborsChanged);
        },
        payload.account_key,
        payload.changes,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn get_wishlist()
-> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_wishlist()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn update_wishlist(
    State(state): State<WebState>,
    Json(payload): Json<AccountChanges>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_wishlist(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::WishlistChanged);
        },
        payload.account_key,
        payload.changes,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct FishingStatsQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
}

pub(super) async fn get_fertilizer_timer(
    State(state): State<WebState>,
) -> Result<Json<Option<maapetit_app::fertilizer::TimerView>>, (StatusCode, String)> {
    maapetit_app::fertilizer::get(&state.app_config)
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct ClearTimer {
    id: String,
}

pub(super) async fn clear_fertilizer_timer(
    State(state): State<WebState>,
    Json(request): Json<ClearTimer>,
) -> Result<Json<()>, (StatusCode, String)> {
    maapetit_app::fertilizer::clear(&state.app_config, &state.events, &request.id)
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn get_fishing_stats(
    Query(query): Query<FishingStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_fishing_stats(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct FlickReset {
    mode: String,
    confirmed: bool,
}

pub(super) async fn reset_flick_calibration(
    State(state): State<WebState>,
    Json(request): Json<FlickReset>,
) -> Result<Json<usize>, (StatusCode, String)> {
    maapetit_maa::reset_flick_calibration(&state.maa_state, &request.mode, request.confirmed)
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn reset_cast_aim_calibration(
    State(state): State<WebState>,
    Json(request): Json<FlickReset>,
) -> Result<Json<usize>, (StatusCode, String)> {
    maapetit_maa::reset_cast_aim_calibration(&state.maa_state, &request.mode, request.confirmed)
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn clear_fishing_stats(
    State(state): State<WebState>,
    Query(query): Query<FishingStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::clear_fishing_stats(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::FishingStatsChanged);
        },
        query.account_key,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct HarvestStatsQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    kind: Option<String>,
}

pub(super) async fn get_harvest_stats(
    Query(query): Query<HarvestStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_harvest_stats(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct ScanReportQuery {
    session: String,
}

type ScanReportResponse = Result<Json<Option<serde_json::Value>>, (StatusCode, String)>;

fn scan_report_error(error: maapetit_account::ScanReportError) -> (StatusCode, String) {
    let status = match error {
        maapetit_account::ScanReportError::InvalidSession => StatusCode::BAD_REQUEST,
        maapetit_account::ScanReportError::Io(_)
        | maapetit_account::ScanReportError::InvalidData(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, error.to_string())
}

pub(super) async fn read_album_sync(Query(query): Query<ScanReportQuery>) -> ScanReportResponse {
    maapetit_account::read_album_sync(query.session)
        .await
        .map(Json)
        .map_err(scan_report_error)
}

pub(super) async fn read_bag_scan(Query(query): Query<ScanReportQuery>) -> ScanReportResponse {
    maapetit_account::read_bag_scan(query.session)
        .await
        .map(Json)
        .map_err(scan_report_error)
}

pub(super) async fn read_neighbor_scan(
    Query(query): Query<ScanReportQuery>,
) -> ScanReportResponse {
    maapetit_account::read_neighbor_scan(query.session)
        .await
        .map(Json)
        .map_err(scan_report_error)
}

pub(super) async fn read_craft_queue(
    Query(query): Query<ScanReportQuery>,
) -> ScanReportResponse {
    maapetit_account::read_craft_queue(query.session)
        .await
        .map(Json)
        .map_err(scan_report_error)
}

pub(super) async fn clear_harvest_stats(
    State(state): State<WebState>,
    Query(query): Query<HarvestStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::clear_harvest_stats(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::HarvestStatsChanged);
        },
        query.account_key,
        query.kind,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct DeleteStatsAccountPayload {
    #[serde(rename = "accountKey")]
    account_key: String,
}

pub(super) async fn delete_stats_account(
    State(state): State<WebState>,
    Json(payload): Json<DeleteStatsAccountPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::delete_stats_account(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::FishingStatsChanged);
            state
                .events
                .emit(maapetit_maa::CoreEvent::HarvestStatsChanged);
        },
        payload.account_key,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}
