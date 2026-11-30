//! Track the command acknowledgments and displayable frames of a Cycles viewport.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::slice::from_raw_parts;

const WORKER_PREFIX: &[u8] = b"ARACHNE_CYCLES_VIEW ";
const JS_INTEGER_MAX: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Default)]
struct Target {
    sequence: u64,
    revision: u64,
    paused: bool,
}

#[derive(Default)]
pub(super) struct Session {
    target: Target,
    applied: u64,
    commands: BTreeMap<u64, String>,
    leases: BTreeMap<String, u64>,
    displayed: Option<(u64, u64)>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Quality {
    Draft,
    Detail,
}

#[derive(Deserialize, Serialize)]
struct Frame {
    sequence: u64,
    revision: u64,
    number: u64,
    width: u32,
    height: u32,
    device: String,
    quality: Quality,
    session: String,
    sha256: String,
}

fn lower_hex(text: &str, length: usize) -> bool {
    text.len() == length
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

impl Session {
    fn register(&mut self, sequence: u64, lease: String) {
        self.commands.insert(sequence, lease.clone());
        self.leases.insert(lease, sequence);
    }

    fn acknowledge(&mut self, sequence: u64) -> Value {
        if sequence <= self.applied {
            return json!({"kind":"ignore"});
        }
        let Some(current) = self.commands.get(&sequence) else {
            return json!({"kind":"ignore"});
        };
        self.applied = sequence;
        let mut released = Vec::new();
        self.leases.retain(|lease, sent| {
            let keep = lease == current || *sent > sequence;
            if !keep {
                released.push(lease.clone());
            }
            keep
        });
        self.commands.retain(|sent, _| *sent >= sequence);
        json!({"kind":"applied","released":released})
    }

    fn accepts_frame(&self, sequence: u64, revision: u64, number: u64) -> bool {
        (1..=JS_INTEGER_MAX).contains(&number)
            && sequence != 0
            && sequence <= self.target.sequence
            && revision == self.target.revision
            && !self.target.paused
            && self
                .displayed
                .is_none_or(|(displayed, _)| number > displayed)
    }

    fn frame_event(&self, event: Value) -> Value {
        let Ok(frame) = serde_json::from_value::<Frame>(event) else {
            return json!({"kind":"ignore"});
        };
        if !self.accepts_frame(frame.sequence, frame.revision, frame.number)
            || !lower_hex(&frame.sha256, 64)
            || !lower_hex(&frame.session, 32)
            || !matches!(
                frame.device.as_str(),
                "CPU" | "METAL" | "OPTIX" | "CUDA" | "HIP" | "ONEAPI"
            )
        {
            return json!({"kind":"ignore"});
        }
        json!({"kind":"frame","frame":frame})
    }

    fn event(&mut self, line: &[u8]) -> Value {
        let Some(payload) = line.strip_prefix(WORKER_PREFIX) else {
            return Value::Null;
        };
        let Ok(event) = serde_json::from_slice::<Value>(payload) else {
            return json!({"error":"Blender 视口返回了无效的事件"});
        };
        match event["kind"].as_str() {
            Some("error") => json!({"kind":"error","message":event["message"].as_str()}),
            Some("applied") => self.acknowledge(event["sequence"].as_u64().unwrap_or(0)),
            Some("frame") => self.frame_event(event),
            _ => json!({"kind":"ignore"}),
        }
    }
}

#[no_mangle]
pub extern "C" fn new_cycles_session() -> *mut Session {
    Box::into_raw(Box::new(Session::default()))
}

/// # Safety
/// Release a session created by new_cycles_session after its last use.
#[no_mangle]
pub unsafe extern "C" fn free_cycles_session(session: *mut Session) {
    drop(unsafe { Box::from_raw(session) });
}

#[no_mangle]
pub extern "C" fn target_cycles_session(
    session: &mut Session,
    sequence: u64,
    revision: u64,
    paused: bool,
) -> bool {
    if sequence <= session.target.sequence {
        return false;
    }
    session.target = Target {
        sequence,
        revision,
        paused,
    };
    true
}

/// # Safety
/// The lease points to length UTF-8 bytes for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn register_cycles_session(
    session: &mut Session,
    sequence: u64,
    lease: *const u8,
    length: usize,
) {
    if let Ok(lease) = std::str::from_utf8(unsafe { from_raw_parts(lease, length) }) {
        session.register(sequence, lease.to_owned());
    }
}

#[no_mangle]
pub extern "C" fn publish_cycles_session_frame(
    session: &mut Session,
    sequence: u64,
    revision: u64,
    number: u64,
) -> bool {
    if !session.accepts_frame(sequence, revision, number) {
        return false;
    }
    session.displayed = Some((number, revision));
    true
}

#[no_mangle]
pub extern "C" fn cycles_session_has_frame(session: &Session, after: f64) -> bool {
    !session.target.paused
        && session.displayed.is_some_and(|(number, revision)| {
            revision == session.target.revision && number as f64 > after
        })
}

pub(super) fn process(session: &mut Session, line: &[u8]) -> Value {
    session.event(line)
}
