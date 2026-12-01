use crate::mesh_map_request;
use serde_json::{json, Value};
use std::slice::from_raw_parts;

#[no_mangle]
pub unsafe extern "C" fn project_mesh_map_plan(
    _operation: u32,
    pointer: *const u8,
    length: usize,
) -> u64 {
    let bytes = unsafe { from_raw_parts(pointer, length) };
    let result = serde_json::from_slice::<(&str, Value)>(bytes)
        .map_err(|_| "不支持的属性")
        .and_then(|(operation, request)| mesh_map_request::validate(operation, &request));
    let reply = match result {
        Ok(plan) => serde_json::to_vec(&plan),
        Err(error) => serde_json::to_vec(&json!({"error":error})),
    };
    crate::output(reply.ok())
}
