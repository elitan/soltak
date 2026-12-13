//! Integration tests for reports, through the real HTTP router.
//! Each test gets a fresh database from `northstack::testing::db`. More patterns:
//! server/tests/notes.rs (errors, jobs, cron).

use std::time::Duration;

use northstack::testing::{Client, TestDb};
use serde_json::json;
use server::features::reports::types::*;
use server::{AppState, MIGRATOR};

async fn setup() -> (TestDb, Client) {
    let db = northstack::testing::db(&MIGRATOR).await;
    let router =
        server::build().router(AppState::new(db.pool()), db.pool(), Duration::from_secs(30));
    (db, Client::new(router))
}

#[tokio::test]
async fn a_saved_report_is_read_back_by_its_id() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (_db, client) = setup().await;
    let input = json!({
        "address": "Storgatan 1, Lund", "lat": 55.7, "lon": 13.19,
        "config": { "zone": "SE4", "disabled": [3, 4] },
    });
    let made: ReportId = client.call("reports.create", &input).await.unwrap();
    assert_eq!(made.id.len(), 12);

    let got: Report = client.call("reports.get", &made).await.unwrap();
    assert_eq!(got.address, "Storgatan 1, Lund");
    assert_eq!(got.config["disabled"], json!([3, 4]));
}

#[tokio::test]
async fn bad_input_and_unknown_ids_are_refused() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (_db, client) = setup().await;
    let bad = json!({ "address": "", "lat": 55.7, "lon": 13.19, "config": {} });
    let made: Result<ReportId, _> = client.call("reports.create", &bad).await;
    let err = made.unwrap_err();
    assert_eq!(err.code, northstack::ErrorCode::BadRequest);

    let missing = json!({ "id": "nope" });
    let got: Result<Report, _> = client.call("reports.get", &missing).await;
    let err = got.unwrap_err();
    assert_eq!(err.code, northstack::ErrorCode::NotFound);
}
