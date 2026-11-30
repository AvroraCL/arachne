//! Return an owned JSON response across Blender's native extension boundary.

use serde_json::{json, Value};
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

// Blender's JSON uses float spellings for some numbers written as integers by
// JavaScript. Compare the values at the same precision the workbench uses.
pub(crate) fn equal_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| equal_value(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| equal_value(a, b)))
        }
        _ => a == b,
    }
}
