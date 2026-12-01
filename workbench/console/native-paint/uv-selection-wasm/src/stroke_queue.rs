//! Persisted stroke lineage. The caller retains the stroke bodies and UI state.

use super::preview_request::Operation;
use crate::file_hash::digest_hex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub(super) const QUEUE_LIMIT: usize = 16;
const RECEIPT_LIMIT: usize = 64;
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

#[derive(Deserialize, Serialize)]
struct Lineage {
    target: [String; 4],
    expected: u64,
}

impl Lineage {
    fn at_revision(&self, expected: u64) -> Self {
        Self {
            target: self.target.clone(),
            expected,
        }
    }

    fn matches(&self, domain: &str, target: [Option<&str>; 4]) -> bool {
        // Drawing layers share one composite. Surface strokes stay on their
        // original layer and target because their samples are in model space.
        let count = if domain == "image" { 2 } else { 4 };
        self.target[..count]
            .iter()
            .zip(target)
            .all(|(value, part)| part == Some(value.as_str()))
    }

    fn view_offset(&self, domain: &str, origin: &Value, receipt: &Value) -> i32 {
        if origin["id"] != self.target[0]
            || origin.get("layerId").is_some() && !self.matches(domain, origin_target(domain, origin))
        {
            return -1;
        }
        let shown = revision(&origin["revision"]);
        if shown == Some(self.expected) {
            0
        } else if shown == Some(self.expected + 1) && shown == revision(receipt) {
            1
        } else {
            -1
        }
    }

    fn confirms(&self, current: &Value, receipt: &Value) -> bool {
        let saved = self.expected + 1;
        current["id"] == self.target[0]
            && revision(receipt) == Some(saved)
            && revision(&current["revision"]).is_some_and(|value| value >= saved)
    }
}

fn origin_target<'a>(domain: &str, origin: &'a Value) -> [Option<&'a str>; 4] {
    [
        origin["id"].as_str(),
        if domain == "material" {
            Some("surface")
        } else {
            origin["documentId"].as_str()
        },
        origin["layerId"].as_str(),
        origin["target"].as_str(),
    ]
}

fn restore(draft: Restore) -> Option<Lineage> {
    let target: [String; 4] = serde_json::from_value(draft.target).ok()?;
    let [id, document, layer, destination] = &target;
    let expected = revision(&draft.expected)?;
    if id != &draft.id || !(1..=QUEUE_LIMIT).contains(&draft.pending.len()) {
        return None;
    }
    let mut seen = BTreeSet::new();
    let valid = draft.pending.iter().all(|entry| {
        request_id(&entry.request_id).is_some_and(|id| seen.insert(id))
            && entry.attempted.is_boolean()
            && entry
                .operation
                .stroke()
                .is_some_and(|[domain, source, layer_id, edit_target]| {
                    domain == draft.domain
                        && document == source
                        && (domain == "image" || layer == layer_id && destination == edit_target)
                })
    });
    valid.then_some(Lineage { target, expected })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Retry {
    lineage: Lineage,
    current: Value,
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
}

#[derive(Deserialize, Serialize)]
struct SavedReceipt {
    id: String,
    revision: u64,
    digest: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReceiptRequest {
    request: Value,
    operation: Operation,
    expected: Value,
    current: Value,
    receipts: Vec<Value>,
}

#[derive(Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum ReceiptPlan {
    Replay,
    Conflict,
    Stale,
    Save { receipt: SavedReceipt },
}

fn plan_receipt(input: ReceiptRequest, contents: &[u8]) -> Result<ReceiptPlan, &'static str> {
    let id = request_id(&input.request)
        .filter(|_| input.operation.stroke().is_some() && !contents.is_empty())
        .ok_or("笔触保存编号无效")?;
    let expected = revision(&input.expected);
    // Hash the original JSON byte sequence so receipts written by the old
    // service keep the same identity, including key order and float formatting.
    let digest = || digest_hex(Sha256::digest(contents));
    // Replay may legitimately refer to a revision older than the project head.
    if let Some(saved) = input.receipts.iter().find(|item| item["id"] == id) {
        let matches = expected
            .zip(revision(&saved["revision"]))
            .is_some_and(|(expected, saved)| expected + 1 == saved);
        return Ok(if matches && saved["digest"] == digest() {
            ReceiptPlan::Replay
        } else {
            ReceiptPlan::Conflict
        });
    }
    let Some(expected) = expected.filter(|&value| revision(&input.current) == Some(value)) else {
        return Ok(ReceiptPlan::Stale);
    };
    Ok(ReceiptPlan::Save {
        receipt: SavedReceipt {
            id: id.to_owned(),
            revision: expected + 1,
            digest: digest(),
        },
    })
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Recovery {
    confirmed: Option<Lineage>,
    rebased: Option<Lineage>,
    can_rebase: bool,
    message: Option<String>,
}

fn retry(input: Retry) -> Recovery {
    let mut result = Recovery::default();
    let recover = |result: &mut Recovery| -> Result<(), String> {
        let invalid = "无法核对工程的最新修订";
        let mut expected = input.lineage.expected;
        let latest = revision(&input.current["revision"])
            .filter(|&latest| latest >= expected && input.current["id"] == input.lineage.target[0])
            .ok_or(invalid)?;
        let attempted = if let Some(receipt) = input.receipt {
            let saved = revision(&receipt.revision)
                .filter(|&value| value == expected + 1 && value <= latest)
                .ok_or("笔触保存记录与预期修订不一致")?;
            result.confirmed = Some(input.lineage.at_revision(saved));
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
        result.can_rebase = !attempted || latest.saturating_sub(expected) <= RECEIPT_LIMIT as u64;
        if !result.can_rebase {
            return Err("修订间隔过大，无法确认原笔触是否写入。".into());
        }
        if !input.rebase {
            return Err(format!(
                "当前工程为 r{latest}，待保存笔触基于 r{expected}。"
            ));
        }
        result.rebased = Some(input.lineage.at_revision(latest));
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
    Accept {
        domain: String,
        lineage: Option<Lineage>,
        origin: Value,
        pending: usize,
    },
    Bind {
        domain: String,
        lineage: Option<Lineage>,
        origin: Value,
        current_id: Value,
        operation: Operation,
        pending: usize,
    },
    View {
        domain: String,
        lineage: Lineage,
        origin: Value,
        #[serde(default)]
        receipt_revision: Value,
    },
    Write {
        lineage: Lineage,
        current: Value,
    },
    Confirm {
        lineage: Lineage,
        current: Value,
        #[serde(default)]
        receipt_revision: Value,
    },
    Retry(Retry),
    PlanReceipt(ReceiptRequest),
    AppendReceipt {
        receipts: Vec<Value>,
        receipt: SavedReceipt,
    },
}

pub(super) fn process(bytes: &[u8], contents: &[u8]) -> Value {
    match serde_json::from_slice(bytes) {
        Ok(Request::Restore(draft)) => json!(restore(draft)),
        Ok(Request::Accept { domain, lineage, origin, pending }) => json!(pending < QUEUE_LIMIT
            && lineage.is_none_or(|state| state.matches(&domain, origin_target(&domain, &origin)))),
        Ok(Request::Bind { domain, lineage, origin, current_id, operation, pending }) =>
            json!(bind(&domain, lineage, &origin, current_id, &operation, pending)),
        Ok(Request::View { domain, lineage, origin, receipt_revision }) => {
            json!(lineage.view_offset(&domain, &origin, &receipt_revision))
        }
        Ok(Request::Write { lineage, current }) => json!(
            current["id"] == lineage.target[0] && revision(&current["revision"]) == Some(lineage.expected)
        ),
        Ok(Request::Confirm { mut lineage, current, receipt_revision }) => {
            if !lineage.confirms(&current, &receipt_revision) {
                return Value::Null;
            }
            lineage.expected += 1;
            json!(lineage)
        }
        Ok(Request::Retry(check)) => json!(retry(check)),
        Ok(Request::PlanReceipt(input)) => match plan_receipt(input, contents) {
            Ok(plan) => json!(plan),
            Err(error) => json!({ "error": error }),
        },
        Ok(Request::AppendReceipt { mut receipts, receipt }) => {
            let expired = (receipts.len() + 1).saturating_sub(RECEIPT_LIMIT);
            receipts.drain(..expired);
            receipts.push(json!(receipt));
            json!(receipts)
        }
        Err(_) => json!({ "error": "无法读取待保存笔触状态" }),
    }
}

fn bind(
    domain: &str,
    lineage: Option<Lineage>,
    origin: &Value,
    current_id: Value,
    operation: &Operation,
    pending: usize,
) -> Option<Lineage> {
    let id = origin["id"].as_str()?;
    let [kind, document, layer, target] = operation.stroke()?;
    if kind != domain || current_id != id || pending >= QUEUE_LIMIT {
        return None;
    }
    let target = [id, document, layer, target];
    if let Some(state) = lineage {
        return state.matches(domain, target.map(Some)).then_some(state);
    }
    Some(Lineage {
        target: target.map(str::to_owned),
        expected: revision(&origin["revision"])?,
    })
}

#[no_mangle]
pub extern "C" fn image_stroke_queue_limit() -> usize {
    QUEUE_LIMIT
}

#[no_mangle]
pub extern "C" fn image_stroke_receipt_limit() -> usize {
    RECEIPT_LIMIT
}
