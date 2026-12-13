//! RPC handlers for saved roof analyses.

use northstack::{Ctx, RpcResult};

use super::db;
use super::types::*;
use crate::AppState;

/// A saved analysis is small: a building, a few hundred panel ids and some settings.
const MAX_CONFIG_BYTES: usize = 32 * 1024;

pub async fn create(ctx: Ctx<AppState>, input: CreateReportInput) -> RpcResult<ReportId> {
    let len = input.address.trim().chars().count();
    northstack::ensure!((1..=200).contains(&len), "address must be 1-200 characters");
    northstack::ensure!(
        input.lat.abs() <= 90.0 && input.lon.abs() <= 180.0,
        "lat/lon out of range"
    );
    northstack::ensure!(input.config.is_object(), "config must be an object");
    northstack::ensure!(
        input.config.to_string().len() <= MAX_CONFIG_BYTES,
        "config is too large"
    );
    // 12 hex characters (48 random bits): short enough to share, long enough not to be guessed.
    let id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    db::insert(&ctx.state.db, &id, &input).await?;
    Ok(ReportId { id })
}

pub async fn get(ctx: Ctx<AppState>, input: ReportId) -> RpcResult<Report> {
    Ok(db::get(&ctx.state.db, &input.id).await?)
}
