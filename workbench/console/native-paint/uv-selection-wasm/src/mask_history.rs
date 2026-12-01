//! Tile snapshots for the material image mask editor. The browser supplies
//! Canvas RGBA rows. History retains only one byte per pixel.

use std::collections::VecDeque;

const TILE: usize = 128;
const HISTORY_BYTES: usize = 64 * 1024 * 1024;
type Rect = [u32; 4];

struct Snapshot {
    rect: Rect,
    gray: Vec<u8>,
}

#[derive(Default)]
struct Edit {
    tiles: Vec<Snapshot>,
    bytes: usize,
}

struct Capture {
    edit: Edit,
    seen: Vec<bool>,
}

struct Stroke {
    pointer: i32,
    surface: bool,
    point: [f64; 2],
}

pub struct History {
    width: usize,
    height: usize,
    columns: usize,
    entries: VecDeque<Edit>,
    cursor: usize,
    bytes: usize,
    capture: Option<Capture>,
    stroke: Option<Stroke>,
    dabs: Vec<[f64; 2]>,
    plan: Vec<Rect>,
    rgba: Vec<[u8; 4]>,
}

impl History {
    fn tile_index(&self, [x, y, _, _]: Rect) -> usize {
        y as usize / TILE * self.columns + x as usize / TILE
    }
}

#[no_mangle]
pub extern "C" fn new_mask_history(width: usize, height: usize) -> *mut History {
    Box::into_raw(Box::new(History {
        width,
        height,
        columns: width.div_ceil(TILE),
        entries: VecDeque::new(),
        cursor: 0,
        bytes: 0,
        capture: None,
        stroke: None,
        dabs: Vec::new(),
        plan: Vec::new(),
        rgba: vec![[0; 4]; TILE * TILE],
    }))
}

/// # Safety
/// The handle is owned by the caller, which must free it once.
#[no_mangle]
pub unsafe extern "C" fn free_mask_history(history: *mut History) {
    drop(unsafe { Box::from_raw(history) });
}

#[no_mangle]
pub extern "C" fn mask_history_state(history: &History) -> u32 {
    u32::from(history.capture.is_some())
        | (u32::from(history.cursor != 0) << 1)
        | (u32::from(history.cursor < history.entries.len()) << 2)
}

#[no_mangle]
pub extern "C" fn begin_mask_edit(history: &mut History) {
    history.capture = Some(Capture {
        edit: Edit::default(),
        seen: vec![false; history.columns * history.height.div_ceil(TILE)],
    });
}

#[no_mangle]
pub extern "C" fn mask_brush_radius(history: &History, percent: f64) -> f64 {
    history.width.min(history.height) as f64 * percent / 200.0
}

#[no_mangle]
pub extern "C" fn begin_mask_stroke(
    history: &mut History,
    pointer: i32,
    surface: bool,
    x: f64,
    y: f64,
) -> bool {
    if history.capture.is_some() || !x.is_finite() || !y.is_finite() {
        return false;
    }
    begin_mask_edit(history);
    history.stroke = Some(Stroke {
        pointer,
        surface,
        point: [x, y],
    });
    true
}

#[no_mangle]
pub extern "C" fn extend_mask_stroke(
    history: &mut History,
    pointer: i32,
    surface: bool,
    x: f64,
    y: f64,
    radius: f64,
) -> usize {
    let Some(stroke) = &mut history.stroke else {
        return 0;
    };
    if stroke.pointer != pointer || stroke.surface != surface || !x.is_finite() || !y.is_finite() {
        return 0;
    }
    let [left, top] = stroke.point;
    let (dx, dy) = (x - left, y - top);
    let spacing = if surface { 6.0 } else { (radius * 0.22).max(1.0) };
    let steps = (dx.hypot(dy) / spacing).ceil().max(1.0) as usize;
    history.dabs.clear();
    history.dabs.extend((1..=steps).map(|i| {
        [
            left + dx * i as f64 / steps as f64,
            top + dy * i as f64 / steps as f64,
        ]
    }));
    stroke.point = [x, y];
    steps
}

#[no_mangle]
pub extern "C" fn mask_stroke_dabs(history: &History) -> *const [f64; 2] {
    history.dabs.as_ptr()
}

#[no_mangle]
pub extern "C" fn end_mask_stroke(history: &mut History, pointer: i32, surface: bool) -> bool {
    if !history
        .stroke
        .as_ref()
        .is_some_and(|stroke| stroke.pointer == pointer && stroke.surface == surface)
    {
        return false;
    }
    finish_mask_edit(history);
    true
}

#[no_mangle]
pub extern "C" fn plan_mask_snapshots(
    history: &mut History,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> usize {
    history.plan.clear();
    let Some(capture) = &history.capture else {
        return 0;
    };
    let first = |edge: f64| (edge.max(0.0) / TILE as f64).floor() as usize;
    let last = |edge: f64, size: usize| (edge.min(size as f64) / TILE as f64).ceil() as usize;
    for row in first(top)..last(bottom, history.height) {
        for column in first(left)..last(right, history.width) {
            if !capture.seen[row * history.columns + column] {
                let (x, y) = (column * TILE, row * TILE);
                history.plan.push([
                    x as u32,
                    y as u32,
                    TILE.min(history.width - x) as u32,
                    TILE.min(history.height - y) as u32,
                ]);
            }
        }
    }
    history.plan.len()
}

#[no_mangle]
pub extern "C" fn mask_history_rects(history: &History) -> *const Rect {
    history.plan.as_ptr()
}

#[no_mangle]
pub extern "C" fn mask_history_rgba(history: &mut History) -> *mut [u8; 4] {
    history.rgba.as_mut_ptr()
}

#[no_mangle]
pub extern "C" fn save_mask_snapshot(history: &mut History, index: usize) {
    let rect = history.plan[index];
    let tile = history.tile_index(rect);
    let count = rect[2] as usize * rect[3] as usize;
    let capture = history.capture.as_mut().unwrap();
    capture.seen[tile] = true;
    capture.edit.tiles.push(Snapshot {
        rect,
        gray: history.rgba[..count].iter().map(|pixel| pixel[0]).collect(),
    });
    capture.edit.bytes += count;
}

#[no_mangle]
pub extern "C" fn finish_mask_edit(history: &mut History) {
    history.stroke = None;
    let Some(capture) = history.capture.take() else {
        return;
    };
    if capture.edit.tiles.is_empty() {
        return;
    }
    history.bytes -= history
        .entries
        .drain(history.cursor..)
        .map(|edit| edit.bytes)
        .sum::<usize>();
    history.bytes += capture.edit.bytes;
    history.entries.push_back(capture.edit);
    while history.bytes > HISTORY_BYTES && history.entries.len() > 1 {
        history.bytes -= history.entries.pop_front().unwrap().bytes;
    }
    history.cursor = history.entries.len();
}

#[no_mangle]
pub extern "C" fn plan_mask_travel(history: &mut History, redo: bool) -> usize {
    history.plan.clear();
    if history.capture.is_some() || (!redo && history.cursor == 0) {
        return 0;
    }
    let index = if redo {
        history.cursor
    } else {
        history.cursor - 1
    };
    let Some(entry) = history.entries.get(index) else {
        return 0;
    };
    history
        .plan
        .extend(entry.tiles.iter().map(|tile| tile.rect));
    history.plan.len()
}

#[no_mangle]
pub extern "C" fn exchange_mask_snapshot(history: &mut History, redo: bool, index: usize) {
    let edit = if redo {
        history.cursor
    } else {
        history.cursor - 1
    };
    let tile = &mut history.entries[edit].tiles[index];
    for (gray, pixel) in tile.gray.iter_mut().zip(&mut history.rgba) {
        let saved = std::mem::replace(gray, pixel[0]);
        *pixel = [saved, saved, saved, 255];
    }
}

#[no_mangle]
pub extern "C" fn finish_mask_travel(history: &mut History, redo: bool) {
    if redo {
        history.cursor += 1;
    } else {
        history.cursor -= 1;
    }
}
