//! Compare scene inputs at workbench JSON precision.

use serde_json::Value;

// Blender's JSON uses float spellings for some numbers written as integers by
// JavaScript. Compare the values at the same precision the workbench uses.
pub fn equal_value(a: &Value, b: &Value) -> bool {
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
