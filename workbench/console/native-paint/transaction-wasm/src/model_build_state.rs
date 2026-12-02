//! Track model surface builds by cache key. Node owns the native child and
//! promises, while a generation identifies the latest attempt for each key.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Event {
    Status,
    Claim {
        frozen: bool,
    },
    NeedsRevision {
        id: u32,
    },
    Start {
        id: u32,
        matches_revision: bool,
    },
    Stage {
        id: u32,
        stage: String,
    },
    Complete {
        id: u32,
    },
    Fail {
        id: u32,
        cancelled: bool,
        error: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Queued,
    Running,
    Ready,
    Failed,
    Cancelled,
}

#[derive(Serialize)]
struct Build {
    id: u32,
    status: Status,
    stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip)]
    frozen: bool,
}

impl Build {
    fn is_pending(&self) -> bool {
        matches!(self.status, Status::Queued | Status::Running)
    }
}

#[derive(Default)]
pub(crate) struct Builds {
    entries: HashMap<String, Build>,
    sequence: u32,
}

impl Builds {
    pub(crate) fn apply(&mut self, key: String, event: Event) -> Option<Value> {
        let value = match event {
            Event::Status => json!({"build": self.entries.get(&key)}),
            Event::Claim { frozen } => {
                if let Some(build) = self
                    .entries
                    .get_mut(&key)
                    .filter(|build| build.is_pending())
                {
                    build.frozen |= frozen;
                    return Some(json!({"id": build.id, "started": false}));
                }
                self.sequence = self.sequence.checked_add(1)?;
                self.entries.insert(
                    key,
                    Build {
                        id: self.sequence,
                        status: Status::Queued,
                        stage: "等待模型表面准备".into(),
                        error: None,
                        frozen,
                    },
                );
                json!({"id": self.sequence, "started": true})
            }
            Event::NeedsRevision { id } => {
                json!(self.entries.get(&key).is_some_and(|build| build.id == id
                    && matches!(build.status, Status::Queued)
                    && !build.frozen))
            }
            Event::Start {
                id,
                matches_revision,
            } => {
                let Some(build) = self.entries.get_mut(&key).filter(|build| {
                    build.id == id
                        && matches!(build.status, Status::Queued)
                        && (build.frozen || matches_revision)
                }) else {
                    return Some(Value::Bool(false));
                };
                build.status = Status::Running;
                build.stage = "保存模型副本".into();
                Value::Bool(true)
            }
            Event::Stage { id, stage } => {
                if let Some(build) = self.entries.get_mut(&key).filter(|build| {
                    build.id == id && matches!(build.status, Status::Running)
                }) {
                    build.stage = stage;
                }
                Value::Null
            }
            Event::Complete { id } => {
                if let Some(build) = self
                    .entries
                    .get_mut(&key)
                    .filter(|build| build.id == id && matches!(build.status, Status::Running))
                {
                    build.status = Status::Ready;
                    build.stage = "模型表面已就绪".into();
                }
                Value::Null
            }
            Event::Fail {
                id,
                cancelled,
                error,
            } => {
                if let Some(build) = self.entries.get_mut(&key).filter(|build| build.id == id) {
                    build.status = if cancelled {
                        Status::Cancelled
                    } else {
                        Status::Failed
                    };
                    build.error = Some(error);
                }
                Value::Null
            }
        };
        Some(value)
    }
}
