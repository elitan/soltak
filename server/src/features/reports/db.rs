//! All SQL for saved roof analyses.

use sqlx::SqliteExecutor;

use super::types::*;

pub async fn insert(
    db: impl SqliteExecutor<'_>,
    id: &str,
    input: &CreateReportInput,
) -> sqlx::Result<()> {
    sqlx::query!(
        "INSERT INTO reports (id, address, lat, lon, config) VALUES ($1, $2, $3, $4, $5)",
        id,
        input.address,
        input.lat,
        input.lon,
        input.config
    )
    .execute(db)
    .await?;
    Ok(())
}

pub async fn get(db: impl SqliteExecutor<'_>, id: &str) -> sqlx::Result<Report> {
    sqlx::query_as!(
        Report,
        "SELECT id, address, lat, lon, config, created_at FROM reports WHERE id = $1",
        id
    )
    .fetch_one(db)
    .await
}
