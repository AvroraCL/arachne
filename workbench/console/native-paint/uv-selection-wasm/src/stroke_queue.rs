//! Persisted stroke lineage. The caller retains the stroke bodies and UI state.

use super::preview_request::Operation;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;

pub(super) const QUEUE_LIMIT: usize = 16;
const RECEIPT_LIMIT: u64 = 64;
const MAX_REVISION: u64 = (1 << 53) - 1;

fn revision(value: &Value) -> Option<u64> {
    value.as_u64().filter(|&n| n <= MAX_REVISION)
}

fn request_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        id.len() == 36
            && id.bytes().enumerate().all(|(index, byte)| match index {
                8 | 13 | 18 | 23 => byte == b'-',
                _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
            })
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(default)]
    request_id: Value,
    #[serde(default)]
    attempted: Value,
    operation: Operation,
}

#[derive(Deserialize)]
struct Restore {
    id: String,
    domain: String,
    target: Value,
    expected: Value,
    pending: Vec<Entry>,
}

fn restore(draft: Restore) -> bool {
    let Some([id, document, layer, target]) = draft.target.as_array().map(Vec::as_slice) else {
        return false;
    };
    if id != &draft.id
        || [document, layer, target]
            .iter()
            .any(|value| !value.is_string())
        || revision(&draft.expected).is_none()
        || !(1..=QUEUE_LIMIT).contains(&draft.pending.len())
    {
        return false;
    }
    let mut seen = BTreeSet::new();
    draft.pending.iter().all(|entry| {
        request_id(&entry.request_id).is_some_and(|id| seen.insert(id))
            && entry.attempted.is_boolean()
            && entry
                .operation
                .stroke()
                .is_some_and(|[domain, source, layer_id, destination]| {
                    domain == draft.domain
                        && document == source
                        && (domain == "image" || layer == layer_id && target == destination)
                })
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Write {
    id: String,
    expected: Value,
    #[serde(default)]
    current_id: Value,
    #[serde(default)]
    current_revision: Value,
    #[serde(default)]
    receipt_revision: Value,
}

fn can_write(check: Write) -> bool {
    revision(&check.expected).is_some()
        && check.current_id == check.id
        && check.current_revision == check.expected
}

fn confirmed(check: Write) -> bool {
    check.current_id == check.id
        && revision(&check.expected)
            .zip(revision(&check.receipt_revision))
            .is_some_and(|(expected, saved)| {
                expected + 1 == saved
                    && revision(&check.current_revision).is_some_and(|current| current >= saved)
            })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Retry {
    id: String,
    expected: Value,
    #[serde(default)]
    current_id: Value,
    #[serde(default)]
    current_revision: Value,
    #[serde(default)]
    receipt: Option<Receipt>,
    first_attempted: bool,
    second_attempted: Option<bool>,
    allow_rebase: bool,
    rebase: bool,
}

#[derive(Default, Deserialize)]
struct Receipt {
    #[serde(default)]
    revision: Value,
    #[serde(default)]
    digest: Value,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Recovery {
    confirmed_revision: Option<u64>,
    rebased_revision: Option<u64>,
    can_rebase: bool,
    message: Option<String>,
}

fn retry(input: Retry) -> Recovery {
    let mut result = Recovery::default();
    let recover = |result: &mut Recovery| -> Result<(), String> {
        let invalid = "无法核对工程的最新修订";
        let mut expected = revision(&input.expected).ok_or(invalid)?;
        let latest = revision(&input.current_revision)
            .filter(|&latest| latest >= expected && input.current_id == input.id)
            .ok_or(invalid)?;
        let attempted = if let Some(receipt) = input.receipt {
            let saved = revision(&receipt.revision)
                .filter(|&value| value == expected + 1 && value <= latest)
                .ok_or("笔触保存记录与预期修订不一致")?;
            result.confirmed_revision = Some(saved);
            expected = saved;
            let Some(attempted) = input.second_attempted else {
                return Ok(());
            };
            attempted
        } else {
            input.first_attempted
        };
        if latest == expected {
            return Ok(());
        }
        if !input.allow_rebase {
            return Err(format!(
                "当前工程为 r{latest}，材质笔触基于 r{expected}，无法确认表面仍一致。"
            ));
        }
        result.can_rebase = !attempted || latest.saturating_sub(expected) <= RECEIPT_LIMIT;
        if !result.can_rebase {
            return Err("修订间隔过大，无法确认原笔触是否写入。".into());
        }
        if !input.rebase {
            return Err(format!(
                "当前工程为 r{latest}，待保存笔触基于 r{expected}。"
            ));
        }
        result.rebased_revision = Some(latest);
        Ok(())
    };
    result.message = recover(&mut result).err();
    result
}

#[derive(Deserialize)]
#[serde(
    tag = "check",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Restore(Restore),
    Write(Write),
    Confirm(Write),
    Retry(Retry),
    ReceiptTarget {
        request: Value,
        operation: Operation,
    },
    ReceiptReplay {
        expected: Value,
        digest: String,
        saved: Receipt,
    },
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes) {
        Ok(Request::Restore(draft)) => json!(restore(draft)),
        Ok(Request::Write(check)) => json!(can_write(check)),
        Ok(Request::Confirm(check)) => json!(confirmed(check)),
        Ok(Request::Retry(check)) => json!(retry(check)),
        Ok(Request::ReceiptTarget { request, operation }) => {
            json!(request_id(&request).is_some() && operation.stroke().is_some())
        }
        Ok(Request::ReceiptReplay {
            expected,
            digest,
            saved,
        }) => json!(
            saved.digest == digest
                && revision(&expected)
                    .zip(revision(&saved.revision))
                    .is_some_and(|(expected, saved)| expected + 1 == saved)
        ),
        Err(_) => json!({ "error": "无法读取待保存笔触状态" }),
    }
}

#[no_mangle]
pub extern "C" fn image_stroke_queue_limit() -> usize {
    QUEUE_LIMIT
}

#[no_mangle]
pub extern "C" fn image_stroke_receipt_limit() -> usize {
    RECEIPT_LIMIT as usize
}

#[no_mangle]
pub extern "C" fn stroke_draft_offset(expected: f64, displayed: f64, receipt: f64) -> i32 {
    if expected == displayed {
        0
    } else if receipt == displayed && receipt == expected + 1.0 {
        1
    } else {
        -1
    }
}
