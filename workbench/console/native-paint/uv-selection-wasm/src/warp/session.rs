//! The uncommitted warp, including one undo step per completed drag.
use super::{
    drag_control, saved_warp, valid_geometry, MeshAxis, MeshEdit, SavedGeometry, CORNERS,
    REGULAR_MESH,
};
use crate::Point;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::rc::Rc;

#[derive(Clone)]
struct Edit {
    geometry: Rc<SavedGeometry>,
    index: usize,
    reset: bool,
}

impl Edit {
    fn differs(&self, other: &Self) -> bool {
        self.reset != other.reset || self.geometry != other.geometry
    }
}

struct Drag {
    before: Edit,
    start: Point,
}

pub(crate) struct Session {
    original: Option<Rc<SavedGeometry>>,
    current: Edit,
    drag: Option<Drag>,
    undo: Vec<Edit>,
    redo: Vec<Edit>,
    invalid: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Command {
    StartDrag { index: usize, point: Point },
    EndDrag,
    Coordinate { axis: usize, value: f64 },
    Switch { mode: String },
    Resize { cells: usize },
    Insert { axis: MeshAxis },
    Reset,
    Travel { redo: bool },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View<'a> {
    warp: &'a SavedGeometry,
    index: usize,
    reset: bool,
    changed: bool,
    invalid: bool,
    can_undo: bool,
    can_redo: bool,
}

fn default_geometry(mode: String) -> Option<SavedGeometry> {
    saved_warp(&MeshEdit::Switch { mode, source: None }.plan().ok()?)
}

impl Session {
    pub(crate) fn open(bytes: &[u8]) -> Option<Self> {
        #[derive(Deserialize)]
        struct Start {
            mode: String,
            original: Option<Value>,
        }
        let Start { mode, original } = serde_json::from_slice(bytes).ok()?;
        let (original, geometry) = if let Some(original) = original {
            let saved = Rc::new(saved_warp(&original)?);
            (Some(saved.clone()), saved)
        } else {
            (None, Rc::new(default_geometry(mode)?))
        };
        Some(Self {
            original,
            current: Edit {
                geometry,
                index: 0,
                reset: false,
            },
            drag: None,
            undo: Vec::new(),
            redo: Vec::new(),
            invalid: false,
        })
    }

    pub(crate) fn view(&self) -> View<'_> {
        let Edit {
            geometry,
            index,
            reset,
        } = &self.current;
        let changed = if *reset {
            self.original.is_some()
        } else if let Some(original) = &self.original {
            original != geometry
        } else {
            let points = match geometry.mode.as_str() {
                "mesh" => &REGULAR_MESH[..],
                "smooth" if geometry.u == [0., 0.5, 1.] && geometry.v == [0., 0.5, 1.] => {
                    &REGULAR_MESH[..]
                }
                "smooth" => &[],
                _ => &CORNERS[..],
            };
            geometry.points != points
        };
        View {
            warp: geometry,
            index: *index,
            reset: *reset,
            changed,
            invalid: self.invalid,
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
        }
    }

    fn remember(&mut self, previous: Edit) {
        if previous.differs(&self.current) {
            self.undo.push(previous);
            self.redo.clear();
        }
    }

    fn install(&mut self, geometry: SavedGeometry, index: usize) {
        self.invalid = !valid_geometry(geometry.kind, &geometry.points, &geometry.u, &geometry.v);
        if self.invalid {
            return;
        }
        let previous = std::mem::replace(
            &mut self.current,
            Edit {
                geometry: Rc::new(geometry),
                index,
                reset: false,
            },
        );
        if self.drag.is_none() {
            self.remember(previous);
        }
    }

    fn move_control(
        &mut self,
        mut geometry: SavedGeometry,
        index: usize,
        point: Point,
        start: Option<Point>,
        shift: bool,
    ) {
        let mode = match geometry.mode.as_str() {
            "skew" => 1,
            "perspective" => 2,
            _ => 0,
        };
        drag_control(&mut geometry.points, mode, index, point, start, shift);
        self.install(geometry, index);
    }

    pub(crate) fn move_drag(&mut self, point: Point, shift: bool) {
        if let Some(drag) = &self.drag {
            self.move_control(
                (*drag.before.geometry).clone(),
                drag.before.index,
                point,
                Some(drag.start),
                shift,
            );
        }
    }

    fn mesh(&mut self, edit: MeshEdit, inserted: bool) -> Result<(), &'static str> {
        let result = edit.plan()?;
        let (grid, index) = if inserted {
            (
                &result["warp"],
                result["index"].as_u64().ok_or("变形控制点无效")? as usize,
            )
        } else {
            (&result, 0)
        };
        if let Some(next) = saved_warp(grid) {
            self.install(next, index);
        } else {
            self.invalid = true;
        }
        Ok(())
    }

    pub(crate) fn command(&mut self, bytes: &[u8]) -> Result<View<'_>, &'static str> {
        let command: Command = serde_json::from_slice(bytes).map_err(|_| "变形编辑命令无效")?;
        match command {
            Command::StartDrag { index, point } => {
                if self.drag.is_none() && index < self.current.geometry.points.len() {
                    self.current.index = index;
                    self.drag = Some(Drag {
                        before: self.current.clone(),
                        start: point,
                    });
                }
            }
            Command::EndDrag => {
                if let Some(drag) = self.drag.take() {
                    self.remember(drag.before);
                }
            }
            Command::Coordinate { axis, value } => {
                let index = self.current.index;
                let mut point = self.current.geometry.points[index];
                *point.get_mut(axis).ok_or("变形控制点无效")? = value / 4096.;
                self.move_control((*self.current.geometry).clone(), index, point, None, false);
            }
            Command::Switch { mode } => self.mesh(
                MeshEdit::Switch {
                    mode,
                    source: Some(self.source()?),
                },
                false,
            )?,
            Command::Resize { cells } => self.mesh(
                MeshEdit::Resize {
                    cells,
                    source: Some(self.source()?),
                },
                false,
            )?,
            Command::Insert { axis } => self.mesh(
                MeshEdit::Insert {
                    source: self.source()?,
                    axis,
                    index: self.current.index,
                },
                true,
            )?,
            Command::Reset => {
                let geometry =
                    default_geometry(self.current.geometry.mode.clone()).ok_or("变形方式无效")?;
                let previous = std::mem::replace(
                    &mut self.current,
                    Edit {
                        geometry: Rc::new(geometry),
                        index: 0,
                        reset: true,
                    },
                );
                self.invalid = false;
                self.remember(previous);
            }
            Command::Travel { redo } => {
                let (from, to) = if redo {
                    (&mut self.redo, &mut self.undo)
                } else {
                    (&mut self.undo, &mut self.redo)
                };
                if let Some(edit) = from.pop() {
                    to.push(std::mem::replace(&mut self.current, edit));
                    self.invalid = false;
                }
            }
        }
        Ok(self.view())
    }

    fn source(&self) -> Result<Value, &'static str> {
        serde_json::to_value(&*self.current.geometry).map_err(|_| "变形网格无效")
    }
}
