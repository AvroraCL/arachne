//! Recover and commit the project and its undo history as one transaction.

#[cfg(target_arch = "wasm32")]
#[path = "../../file_hash.rs"]
mod file_hash;
#[cfg(target_arch = "wasm32")]
mod history;
#[cfg(target_arch = "wasm32")]
mod transaction;

#[cfg(target_arch = "wasm32")]
pub use transaction::*;
