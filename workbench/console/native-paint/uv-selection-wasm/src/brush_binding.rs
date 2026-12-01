//! Resolve a canvas's saved and temporary brush parameters.

use super::material_graph::brush_settings;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use std::rc::Rc;

#[derive(Default)]
struct GraphCache {
    graph: Option<Box<RawValue>>,
    settings: Rc<Value>,
}

impl GraphCache {
    fn evaluate(&mut self, graph: Box<RawValue>) -> Result<Rc<Value>, String> {
        if self
            .graph
            .as_ref()
            .is_none_or(|cached| cached.get() != graph.get())
        {
            let input = serde_json::from_str(graph.get()).map_err(|error| error.to_string())?;
            let settings = brush_settings(input)?;
            self.graph = Some(graph);
            self.settings = Rc::new(settings);
        }
        Ok(self.settings.clone())
    }
}

struct Snapshot {
    base: Rc<Value>,
    local: Value,
}

#[derive(Default)]
pub struct BrushBinding {
    selection: Option<(String, String)>,
    applied: Option<Rc<Value>>,
    snapshot: Option<Snapshot>,
    reselect: bool,
    saved: GraphCache,
    preview: GraphCache,
}

#[derive(Deserialize)]
struct Brush {
    project: String,
    revision: u64,
    id: String,
    graph: Box<RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Sync,
    Snapshot,
}

#[derive(Deserialize)]
struct Request {
    action: Action,
    #[serde(default)]
    editing: bool,
    #[serde(default)]
    reselect: bool,
    brush: Option<Brush>,
    preview: Option<Brush>,
    #[serde(default)]
    settings: Value,
}

fn apply_step(settings: &Value, persist: bool) -> Value {
    json!({"settings":settings,"persist":persist})
}

impl BrushBinding {
    fn sync(
        &mut self,
        editing: bool,
        reselect: bool,
        brush: Option<Brush>,
        preview: Option<Brush>,
    ) -> Result<Vec<Value>, String> {
        self.reselect |= reselect;
        let mut steps = Vec::new();
        if editing {
            return Ok(steps);
        }
        let next = brush
            .as_ref()
            .map(|brush| (brush.project.clone(), brush.id.clone()));
        let evaluated = brush
            .map(|brush| {
                let saved = self.saved.evaluate(brush.graph)?;
                let preview = preview
                    .filter(|draft| {
                        (draft.project.as_str(), draft.revision, draft.id.as_str())
                            == (brush.project.as_str(), brush.revision, brush.id.as_str())
                    })
                    .map(|draft| self.preview.evaluate(draft.graph))
                    .transpose()?;
                Ok::<_, String>((saved, preview))
            })
            .transpose()?;
        if self.selection != next || self.reselect {
            if let Some(snapshot) = self.snapshot.take() {
                steps.push(apply_step(&snapshot.local, true));
            }
            self.selection = next;
            self.applied = None;
            self.reselect = false;
        }
        let Some((saved, preview)) = evaluated else {
            return Ok(steps);
        };
        if let Some(preview) = preview {
            if self.snapshot.is_none() {
                if self.applied.is_none() {
                    steps.push(apply_step(&saved, true));
                    self.applied = Some(saved.clone());
                }
                self.snapshot = Some(Snapshot {
                    base: saved,
                    local: Value::Null,
                });
                steps.push(json!({"snapshot":true}));
            }
            if self.applied.as_ref() != Some(&preview) {
                steps.push(apply_step(&preview, false));
                self.applied = Some(preview);
            }
        } else if let Some(snapshot) = self.snapshot.take() {
            let settings = if snapshot.base == saved {
                &snapshot.local
            } else {
                &saved
            };
            steps.push(apply_step(settings, true));
            self.applied = Some(saved);
        } else if self.applied.as_ref() != Some(&saved) {
            steps.push(apply_step(&saved, true));
            self.applied = Some(saved);
        }
        Ok(steps)
    }

    pub(super) fn process(&mut self, bytes: &[u8]) -> Value {
        let Ok(request) = serde_json::from_slice::<Request>(bytes) else {
            return json!({"error":"无法读取笔刷绑定状态"});
        };
        match request.action {
            Action::Sync => match self.sync(
                request.editing,
                request.reselect,
                request.brush,
                request.preview,
            ) {
                Ok(steps) => json!(steps),
                Err(error) => json!({"error":error}),
            },
            Action::Snapshot => {
                if let Some(snapshot) = &mut self.snapshot {
                    snapshot.local = request.settings;
                }
                Value::Null
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn new_brush_binding() -> *mut BrushBinding {
    Box::into_raw(Box::new(BrushBinding::default()))
}

/// # Safety
/// The host releases its brush binding once when the editor closes.
#[no_mangle]
pub unsafe extern "C" fn free_brush_binding(binding: *mut BrushBinding) {
    drop(unsafe { Box::from_raw(binding) });
}
