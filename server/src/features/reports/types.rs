//! API types for saved roof analyses. The row type comes from the database (`crate::db`).

pub use crate::db::Report;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CreateReportInput {
    pub address: String,
    pub lat: f64,
    pub lon: f64,
    /// Building, panels and economy settings (the web app's `ReportConfig`).
    #[ts(type = "unknown")]
    pub config: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ReportId {
    pub id: String,
}
