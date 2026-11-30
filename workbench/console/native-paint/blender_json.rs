//! Return an owned JSON response across Blender's native extension boundary.

use serde_json::json;
use std::ptr::null_mut;

pub(crate) fn return_plan(
    reply: Result<serde_json::Result<Vec<u8>>, &'static str>,
    size: &mut usize,
) -> *mut u8 {
    let reply = match reply {
        Ok(value) => value,
        Err(error) => serde_json::to_vec(&json!({"error": error})),
    };
    let Ok(reply) = reply else { return null_mut() };
    *size = reply.len();
    Box::into_raw(reply.into_boxed_slice()).cast()
}
