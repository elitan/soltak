//! Saved roof analyses: `reports.create` stores one and returns its id, `reports.get` reads it
//! back for the shareable link (/rapport/<id>).

mod db;
mod jobs;
mod procedures;
pub mod types;

use crate::AppState;
use northstack::{Cron, Jobs, Rpc};

pub fn rpc() -> Rpc<AppState> {
    Rpc::new()
        .mutation("reports.create", procedures::create)
        .query("reports.get", procedures::get)
}

pub fn jobs() -> Jobs<AppState> {
    Jobs::new()
}

pub fn cron() -> Cron {
    Cron::new()
}
