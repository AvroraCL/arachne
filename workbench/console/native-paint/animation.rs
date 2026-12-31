//! The clip is project data. Preview, output and the CLI share frame evaluation.
#[cfg(target_arch = "wasm32")]
#[path = "animation_preview.rs"]
pub(crate) mod preview;
#[path = "animation_motion.rs"]
mod motion;
#[path = "animation_toon.rs"]
mod toon;
#[cfg(any(target_arch = "wasm32", test))]
#[path = "animation_mp4.rs"]
pub(crate) mod mp4;
#[cfg(any(target_arch = "wasm32", test))]
#[path = "animation_output.rs"]
pub(crate) mod output;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Simulation {
    kind: u32,
    n: u32,
    frames: u32,
    fps: u32,
    seed: u32,
    gravity: f64,
    wind: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Clip {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    simulation: Option<Simulation>,
    pub start: u32,
    pub end: u32,
    pub fps: u32,
    tracks: Vec<Track>,
    // Named delivery ranges share the evaluated timeline, rig and skin.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    clips: Vec<ClipRange>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    bones: Vec<motion::Bone>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    armatures: Vec<motion::Armature>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    shapes: Vec<motion::Shape>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    strips: Vec<motion::Strip>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    actions: Vec<motion::Action>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    drivers: Vec<motion::Driver>,
    #[serde(skip)]
    layers: motion::LayerPlan,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    audio: Option<motion::Sound>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sounds: Vec<motion::Sound>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    poses: Vec<motion::Pose>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    markers: Vec<Marker>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preview: Option<[u32; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    toon: Option<toon::Look>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ClipRange {
    name: String,
    start: u32,
    end: u32,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Marker {
    frame: u32,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    camera: Option<Vec<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bookmark: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Route {
    start: u32,
    end: u32,
    points: Vec<[f64; 3]>,
    #[serde(skip)]
    distance: Vec<f64>,
}
impl Route {
    fn prepare(&mut self) -> Result<(), String> {
        if self.start >= self.end
            || self.end > 100000
            || !(2..=256).contains(&self.points.len())
            || self
                .points
                .iter()
                .flatten()
                .any(|v| !v.is_finite() || v.abs() > 1e6)
        {
            return Err("运动路径无效".into());
        }
        self.distance.push(0.);
        let mut length = 0.;
        for pair in self.points.windows(2) {
            length += (0..3)
                .map(|i| (pair[1][i] - pair[0][i]).powi(2))
                .sum::<f64>()
                .sqrt();
            self.distance.push(length);
        }
        if length < 1e-8 {
            return Err("路径没有位移，请先设置不同位置".into());
        }
        Ok(())
    }
    fn position(&self, frame: f64) -> [f64; 3] {
        let u = ((frame - self.start as f64) / (self.end - self.start) as f64).clamp(0., 1.);
        let d = u * self.distance.last().unwrap();
        let j = self.distance.partition_point(|v| *v <= d);
        if j >= self.points.len() {
            return *self.points.last().unwrap();
        }
        let f = (d - self.distance[j - 1]) / (self.distance[j] - self.distance[j - 1]);
        std::array::from_fn(|i| self.points[j - 1][i] * (1. - f) + self.points[j][i] * f)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Track {
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    modifiers: std::collections::BTreeMap<usize, Modifier>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    route: Option<Route>,
    kind: String,
    target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent: Option<String>,
    keys: Vec<Key>,
    #[serde(default, skip_serializing_if = "is_false")]
    locked: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    muted: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    solo: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    path: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    aim: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    limits: Option<[[f64; 2]; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rest: Option<Vec<f64>>,
    #[serde(skip)]
    lanes: Vec<Vec<usize>>,
    #[serde(skip)]
    packed_only: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Modifier {
    #[serde(default)]
    cycle: bool,
    #[serde(default)]
    noise: f64,
    #[serde(default = "default_period")]
    period: f64,
}
fn default_period() -> f64 {
    8.
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Key {
    frame: u32,
    values: Vec<f64>,
    interpolation: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ease: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    channels: Option<Vec<usize>>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    curves: std::collections::BTreeMap<usize, Curve>,
}
fn is_false(b: &bool) -> bool {
    !*b
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Curve {
    mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    left: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    right: Option<[f64; 2]>,
}
impl Curve {
    // An incoming-only handle belongs to the previous segment. Keep the
    // outgoing component on the key's original interpolation (including a
    // normalized easing curve or a packed camera orbit).
    fn overrides_segment(&self) -> bool {
        self.mode != "inherit"
    }
}
fn name(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 1024 && !s.chars().any(char::is_control)
}
fn valid(kind: &str, v: &[f64]) -> bool {
    if !v.iter().all(|x| x.is_finite() && x.abs() <= 1e6) {
        return false;
    }
    match kind {
        "camera" => {
            v.len() == 12
                && (5.0..=120.).contains(&v[9])
                && v[10] > 0.
                && matches!(v[11], 0. | 1.)
                && (0..3).any(|i| (v[i] - v[i + 3]).abs() > 1e-7)
                && v[6..9].iter().any(|x| x.abs() > 1e-7)
        }
        "object" => v.len() == 9 && v[6..].iter().all(|x| *x > 0.),
        "light" => {
            v.len() == 4 && v[3] >= 0. && v[3] <= 20. && v[..3].iter().all(|x| x.abs() <= 12.)
        }
        "material" => v.len() == 2 && v.iter().all(|x| (0.0..=1.).contains(x)),
        "bone" => v.len() == 6,
        "ik" => v.len() == 3,
        "shape" | "opacity" => v.len() == 1 && (0.0..=1.).contains(&v[0]),
        _ => false,
    }
}
// Existing-track patches cannot change targets, hierarchy, rigs or strip
// references. Their key budget still includes all untouched main tracks.
#[cfg(target_arch = "wasm32")]
pub(crate) fn checked_tracks(value: Value, retained: usize) -> Result<Value, String> {
    let mut tracks: Vec<Track> = serde_json::from_value(value).map_err(|_| "动画数据格式无效")?;
    let mut remaining = crate::capacity::KEYS.checked_sub(retained).ok_or("动画关键帧超限")?;
    for t in &mut tracks {
        remaining = remaining.checked_sub(t.keys.len()).ok_or("动画关键帧超限")?;
        prepare_track(t)?;
    }
    Ok(json!(tracks))
}

fn prepare_track(t: &mut Track) -> Result<(), String> {
    if t.keys.is_empty() {
        return Err("动画轨道为空".into());
    }
    let size = t.keys[0].values.len();
    if t.modifiers.iter().any(|(&i, m)| {
        i >= size
            || t.kind == "camera" && i >= 6
            || !(0.0..=10000.).contains(&m.noise)
            || !(1.0..=100000.).contains(&m.period)
    }) {
        return Err("曲线修改器无效".into());
    }
    if size > 12
        || t.rest.as_ref().is_some_and(|v| !valid(&t.kind, v))
        || (t.path && !matches!(t.kind.as_str(), "camera" | "object"))
        || t.aim
            .as_ref()
            .is_some_and(|s| !name(s) || t.kind != "camera")
        || t.limits.is_some_and(|l| {
            !matches!(t.kind.as_str(), "object" | "bone")
                || l.iter()
                    .any(|[lo, hi]| lo > hi || lo.abs() > 1e6 || hi.abs() > 1e6)
        })
    {
        return Err("动画约束或初始值无效".into());
    }
    t.packed_only = !t.path
        && t.route.is_none()
        && t.limits.is_none()
        && t.keys
            .iter()
            .all(|k| k.channels.is_none() && k.curves.is_empty());
    // Packed tracks interpolate whole keys. Only modifiers (cycle) need
    // per-channel indices even when every key supplies every component.
    t.lanes = if t.packed_only && t.modifiers.is_empty() {
        Vec::new()
    } else {
        vec![Vec::new(); size]
    };
    let mut prev = None;
    for (n, k) in t.keys.iter().enumerate() {
        if k.channels.as_ref().is_some_and(|ch| {
            ch.is_empty() || ch.iter().any(|i| *i >= size) || ch.windows(2).any(|v| v[0] >= v[1])
        }) || k.curves.iter().any(|(i, c)| {
            *i >= size
                || match c.mode.as_str() {
                    "inherit" => c.left.is_none() || c.right.is_some(),
                    "auto" | "bezier" | "linear" | "step" | "smooth" | "in" | "out" => false,
                    _ => true,
                }
                || [c.left, c.right]
                    .into_iter()
                    .flatten()
                    .any(|[x, y]| !(0.001..=0.5).contains(&x) || y.abs() > 1e6)
        }) {
            return Err("动画分量或曲线手柄无效".into());
        }
        for (i, lane) in t.lanes.iter_mut().enumerate() {
            if k.channels.as_ref().is_none_or(|v| v.contains(&i)) {
                lane.push(n);
            }
        }
        if k.frame > 100000
            || prev.is_some_and(|p| p >= k.frame)
            || !valid(&t.kind, &k.values)
            || !matches!(
                k.interpolation.as_str(),
                "step" | "linear" | "smooth" | "in" | "out" | "bezier" | "orbit"
            )
            || k.interpolation == "orbit" && t.kind != "camera"
            || k.ease
                .is_some_and(|e| e.iter().any(|v| !(0.0..=1.).contains(v)))
        {
            return Err("动画关键帧需按帧号递增，且数值和插值方式有效".into());
        }
        prev = Some(k.frame);
    }
    Ok(())
}

impl Clip {
    /// Resolve a zero-based frame in a named export range on the source timeline.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn clip_frame(&self, name: &str, offset: u32) -> Result<u32, String> {
        let range = self
            .clips
            .iter()
            .find(|c| c.name == name)
            .ok_or("找不到指定的动画片段")?;
        if offset > range.end - range.start {
            return Err(format!("片段帧号应在 0 到 {} 之间", range.end - range.start));
        }
        Ok(range.start + offset)
    }

    pub fn read(value: Value) -> Result<Self, String> {
        Self::prepare(serde_json::from_value(value).map_err(|_| "动画数据格式无效")?)
    }

    /// Validate imported animation without cloning the editable JSON tree.
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn read_ref(value: &Value) -> Result<Self, String> {
        Self::prepare(Self::deserialize(value).map_err(|_| "动画数据格式无效")?)
    }

    /// Decode only the animation and revision for CLI sampling. Some legacy
    /// numeric spellings require the editor's intermediate JSON representation.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn read_project(raw: &serde_json::value::RawValue) -> Result<(Self, Option<u64>), String> {
        #[derive(Deserialize)]
        struct Project {
            #[serde(default)]
            revision: Value,
            paint: Option<Paint>,
        }
        #[derive(Deserialize)]
        struct Paint {
            animation: Option<Clip>,
        }
        let blank = || json!({"start":1,"end":120,"fps":24,"tracks":[]});
        match serde_json::from_str::<Project>(raw.get()) {
            Ok(doc) => {
                let clip = match doc.paint.and_then(|p| p.animation) {
                    Some(clip) => Self::prepare(clip)?,
                    None => Self::read(blank())?,
                };
                Ok((clip, doc.revision.as_u64()))
            }
            Err(_) => {
                let mut doc: Value = serde_json::from_str(raw.get()).map_err(|_| "动画数据格式无效")?;
                let clip = doc.pointer_mut("/paint/animation").map(Value::take).unwrap_or_default();
                Ok((Self::read(if clip.is_null() { blank() } else { clip })?, doc["revision"].as_u64()))
            }
        }
    }

    /// Use the same validation as the editor without building two generic
    /// JSON trees for dense animation. A legacy numeric spelling that cannot
    /// be decoded directly still goes through the normal editor import.
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn prepare_archive(raw: &serde_json::value::RawValue) -> Option<Box<serde_json::value::RawValue>> {
        // The editor serializes through Value, so its f32 style fields are
        // widened to f64. Keep those exact numbers without expanding keys.
        #[derive(Serialize)]
        struct Archived {
            #[serde(flatten)]
            clip: Clip,
            #[serde(skip_serializing_if = "Option::is_none")]
            toon: Option<Value>,
        }
        let mut clip = Self::prepare(serde_json::from_str(raw.get()).ok()?).ok()?;
        let toon = clip.toon.take().map(|look| json!(look));
        serde_json::value::to_raw_value(&Archived { clip, toon }).ok()
    }

    fn prepare(mut clip: Self) -> Result<Self, String> {
        if clip.simulation.as_ref().is_some_and(|s| {
            s.kind > 2
                || !(4..=64).contains(&s.n)
                || !(2..=600).contains(&s.frames)
                || !(12..=120).contains(&s.fps)
                || !(0.1..=30.0).contains(&s.gravity)
                || !(-10.0..=10.0).contains(&s.wind)
        }) {
            return Err("物理模拟参数超出范围".into());
        }
        if clip.toon.as_ref().is_some_and(|look| !look.valid()) {
            return Err("卡通渲染参数超出范围".into());
        }
        if !(1..=120).contains(&clip.fps)
            || clip.start > clip.end
            || clip.end > 100000
            || clip.tracks.len() > crate::capacity::BONES
            || clip.tracks.iter().map(|t| t.keys.len()).sum::<usize>() > crate::capacity::KEYS
        {
            return Err("动画帧范围、帧率或轨道数量超限".into());
        }
        let mut names = HashSet::new();
        for range in &mut clip.clips {
            range.name = range.name.trim().to_owned();
            if !name(&range.name) || !names.insert(&range.name) {
                return Err("动画片段名称不能为空或重复".into());
            }
            if range.start < clip.start || range.end > clip.end || range.start > range.end {
                return Err(format!("动画片段「{}」的帧范围无效或超出时间轴", range.name));
            }
        }
        let mut marks = HashSet::new();
        if clip
            .preview
            .is_some_and(|[a, b]| a > b || a < clip.start || b > clip.end)
            || clip.markers.len() > 2048
            || clip.markers.iter().any(|m| {
                !name(&m.name)
                    || m.frame > 100000
                    || !marks.insert(m.frame)
                    || m.bookmark
                        .as_ref()
                        .is_some_and(|id| !name(id) || m.camera.is_none())
                    || m.camera.as_ref().is_some_and(|v| !valid("camera", v))
            })
        {
            return Err("预览范围或时间标记无效".into());
        }
        let mut seen = HashSet::new();
        let mut parents = HashMap::new();
        clip.validate_motion()?;
        let main_count = clip.tracks.len();
        for (idx, t) in clip
            .tracks
            .iter_mut()
            .chain(clip.strips.iter_mut().map(|s| &mut s.action))
            .chain(clip.actions.iter_mut().map(|a| &mut a.track))
            .enumerate()
        {
            prepare_track(t)?;
            if !name(&t.target)
                || idx < main_count && !seen.insert((&t.kind, &t.target))
                || (t.kind == "camera" && t.target != "view")
                || t.keys.is_empty()
            {
                return Err("动画轨道为空、重复或目标无效".into());
            }
            if let Some(p) = &t.parent {
                if !name(p) || p == "*" || t.target == "*" || t.kind != "object" {
                    return Err("父物体无效".into());
                }
                parents.insert(&t.target, p);
            }
            if let Some(route) = &mut t.route {
                if !matches!(t.kind.as_str(), "object" | "camera") {
                    return Err("仅物体和摄像机可使用路径".into());
                }
                route.prepare()?;
            }
        }
        // Each target has at most one parent. A previous walk has already
        // checked the entire shared ancestry, while revisiting our own walk is a cycle.
        let mut visited = HashMap::with_capacity(parents.len());
        for target in parents.keys() {
            let mut current = *target;
            while let Some(next) = parents.get(current) {
                if let Some(root) = visited.insert(current, target) {
                    if root == target {
                        return Err("动画父子关系存在循环".into());
                    }
                    break;
                }
                current = next;
            }
        }
        clip.layers = clip.layer_plan();
        Ok(clip)
    }
    #[cfg(target_arch = "wasm32")]
    pub fn curves(
        &self,
        indices: &[usize],
        count: u32,
        view: Option<[f64; 2]>,
    ) -> Result<Vec<Vec<f64>>, String> {
        let t = self.tracks.first().ok_or("请选择轨道")?;
        if !(1..=12).contains(&indices.len())
            || indices.iter().any(|&i| i >= t.keys[0].values.len())
            || !(2..=4096).contains(&count)
        {
            return Err("曲线参数无效".into());
        }
        // The display window may extend beyond either end of the authored clip.
        let [first, last] = view.unwrap_or([self.start as f64, self.end as f64]);
        if !first.is_finite()
            || !last.is_finite()
            || first > last
            || first < -1_000_000.
            || last > 1_000_000.
        {
            return Err("无效的曲线显示范围".into());
        }
        // A sample already includes all axes, including linked camera orbits
        // and constraints. Evaluate it once per pixel for the entire graph.
        let mut curves: Vec<Vec<f64>> = indices
            .iter()
            .map(|_| Vec::with_capacity(count as usize))
            .collect();
        for i in 0..count {
            let values = t.at(first + (last - first) * i as f64 / (count - 1) as f64);
            for (column, &index) in curves.iter_mut().zip(indices) {
                column.push(values[index]);
            }
        }
        Ok(curves)
    }
    fn active_tracks(&self, solo: bool) -> impl Iterator<Item = &Track> + Clone {
        self.tracks
            .iter()
            .filter(move |t| !t.muted && (!solo || t.solo))
    }
    fn implicit_camera(&self, solo: bool) -> bool {
        !solo && !self.tracks.iter().any(|t| t.kind == "camera")
    }

    fn camera_at(&self, frame: f64) -> Option<&[f64]> {
        self.markers
            .iter()
            .filter(|m| m.camera.is_some() && m.frame as f64 <= frame)
            .max_by_key(|m| m.frame)
            .and_then(|m| m.camera.as_deref())
    }

    fn sampled_rows(&self, frame: f64, solo: bool, cut: Option<&[f64]>) -> Vec<Vec<f64>> {
        let active = self.active_tracks(solo);
        let mut rows: Vec<_> = active
            .clone()
            .map(|t| match cut {
                Some(camera) if t.kind == "camera" => camera.to_vec(),
                _ => t.at(frame),
            })
            .collect();
        if let Some(camera) = cut.filter(|_| self.implicit_camera(solo)) {
            rows.push(camera.to_vec());
        }
        self.compose(frame, &mut rows, active);
        rows
    }

    /// Count the pose rows before starting a bounded CLI stream. Each bone
    /// contributes one row even when its FK track is muted. A camera cut
    /// can add one implicit row. Strips only modify existing channels.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn pose_rows(&self, frames: impl Iterator<Item = u32>) -> u64 {
        let solo = self.tracks.iter().any(|t| t.solo);
        let rows = self.bones.len()
            + self
                .active_tracks(solo)
                .filter(|t| t.kind != "bone")
                .count();
        let cut = if self.implicit_camera(solo) {
            self.markers
                .iter()
                .filter(|m| m.camera.is_some())
                .map(|m| m.frame)
                .min()
        } else {
            None
        };
        frames
            .map(|frame| rows as u64 + u64::from(cut.is_some_and(|n| frame >= n)))
            .sum()
    }

    pub fn sample(&self, frame: f64) -> Value {
        let solo = self.tracks.iter().any(|t| t.solo);
        let cut = self.camera_at(frame);
        let rows = self.sampled_rows(frame, solo, cut);
        let mut result = Vec::with_capacity(rows.len());
        let mut rows = rows.into_iter();
        for (t, values) in self.active_tracks(solo).zip(rows.by_ref()) {
            let mut v =
                json!({"kind":t.kind,"target":t.target,"parent":t.parent,"values":values});
            if t.kind == "camera" && cut.is_none() {
                if let Some(aim) = &t.aim {
                    v["aim"] = json!(aim);
                }
            }
            result.push(v);
        }
        if let Some(camera) = rows.next() {
            result.push(json!({"kind":"camera","target":"view","values":camera}));
        }
        if !self.bones.is_empty() {
            self.solve(&mut result, frame);
        }
        Value::Array(result)
    }
}
// Interpolate the radius and elevation separately from azimuth so opposite
// viewpoints never pass through the focal point. Viewport cameras are Y-up.
fn orbit(a: &[f64], b: &[f64], w: f64, out: &mut [f64]) {
    use std::f64::consts::{PI, TAU};
    let polar = |v: &[f64]| {
        let (x, y, z) = (v[0] - v[3], v[1] - v[4], v[2] - v[5]);
        let h = x.hypot(z);
        (h.hypot(y), y.atan2(h), x.atan2(z))
    };
    let (r0, e0, a0) = polar(a);
    let (r1, e1, a1) = polar(b);
    let r = r0 + (r1 - r0) * w;
    let e = e0 + (e1 - e0) * w;
    let az = a0 + ((a1 - a0 + PI).rem_euclid(TAU) - PI) * w;
    out[0] = out[3] + r * e.cos() * az.sin();
    out[1] = out[4] + r * e.sin();
    out[2] = out[5] + r * e.cos() * az.cos();
}
// Handle times are fractions of the segment. Validation bounds each one
// to [0.001, 0.5], so x(t) increases throughout [0, 1]. Default handles
// have x(t) = t. Keep a bracket around custom handles in the steep cases.
fn bezier_time(u: f64, right: f64, left: f64) -> f64 {
    if (right == 1. / 3. && left == 1. / 3.) || u == 0. || u == 1. {
        return u;
    }
    let mut t = u;
    let (mut lo, mut hi) = (0., 1.);
    let time = |t: f64| {
        let s = 1. - t;
        t * (3. * s * (s * right + t * (1. - left)) + t * t)
    };
    for _ in 0..12 {
        let s = 1. - t;
        let residual = time(t) - u;
        if residual == 0. {
            return t;
        }
        if residual < 0. {
            lo = t;
        } else {
            hi = t;
        }
        let dx = 3. * (s * s * right + 2. * s * t * (1. - left - right) + t * t * left);
        let step = residual / dx;
        if step.abs() <= 1e-13 {
            return t;
        }
        let next = t - step;
        t = if next > lo && next < hi {
            next
        } else {
            (lo + hi) * 0.5
        };
    }
    for _ in 0..40 {
        if time(t) < u {
            lo = t;
        } else {
            hi = t;
        }
        t = (lo + hi) * 0.5;
    }
    t
}

impl Track {
    // Full legacy tracks retain spherical camera interpolation. Sparse keys
    // are indexed once at read time and never rescan the track per sample.
    fn at(&self, frame: f64) -> Vec<f64> {
        let mut out = self.base(frame);
        for (&i, m) in &self.modifiers {
            let lane = &self.lanes[i];
            if m.cycle && lane.len() > 1 {
                let a = self.keys[lane[0]].frame as f64;
                let b = self.keys[*lane.last().unwrap()].frame as f64;
                if frame < a || frame > b {
                    out[i] = self.base(a + (frame - a).rem_euclid(b - a))[i];
                }
            }
            if m.noise > 0. {
                // Deterministic value noise. Interpolate between lattice samples.
                let rand = |x: f64| {
                    let mut v = (x as u32)
                        .wrapping_add(0x9e3779b9)
                        .wrapping_add(i as u32 * 31337);
                    v = (v ^ (v >> 16)).wrapping_mul(0x7feb352d);
                    v = (v ^ (v >> 15)).wrapping_mul(0x846ca68b);
                    ((v ^ (v >> 16)) as f64 / u32::MAX as f64) * 2. - 1.
                };
                let x = frame / m.period;
                let u = x.fract();
                let a = rand(x.floor());
                out[i] += m.noise * (a + (rand(x.floor() + 1.) - a) * u * u * (3. - 2. * u));
            }
        }
        if !self.modifiers.is_empty() {
            self.constrain(&mut out);
            if !valid(&self.kind, &out) {
                return self.base(frame);
            }
        }
        out
    }
    fn base(&self, frame: f64) -> Vec<f64> {
        let mut out = self.packed(frame);
        if self.packed_only {
            return out;
        }
        let mut orbit_segments = [None; 3];
        for (i, lane) in self.lanes.iter().enumerate() {
            if lane.is_empty() {
                out[i] = self.rest.as_ref().unwrap_or(&self.keys[0].values)[i];
                continue;
            }
            let n = lane.partition_point(|&j| self.keys[j].frame as f64 <= frame);
            let key = |j: usize| &self.keys[lane[j]];
            let a = key(n.saturating_sub(1));
            let av = a.values[i];
            if n == 0 || n == lane.len() || a.frame as f64 == frame {
                out[i] = av;
                continue;
            }
            let b = key(n);
            let bv = b.values[i];
            let curve = a.curves.get(&i).filter(|c| c.overrides_segment());
            let mode = curve.map_or(a.interpolation.as_str(), |c| c.mode.as_str());
            let dt = (b.frame - a.frame) as f64;
            let u = (frame - a.frame as f64) / dt;
            if i < 3 && mode == "orbit" && !self.path && lane.len() != self.keys.len() {
                orbit_segments[i] = Some((lane[n - 1], lane[n]));
            }
            let auto = mode == "auto" || (self.path && i < 3 && mode != "step");
            if auto {
                let tangent = |j: usize| {
                    let p = key(j.saturating_sub(1));
                    let q = key((j + 1).min(lane.len() - 1));
                    let k = key(j);
                    if (k.values[i] - p.values[i]) * (q.values[i] - k.values[i]) <= 0.0 {
                        return 0.0;
                    }
                    let slope = (q.values[i] - p.values[i]) / (q.frame - p.frame) as f64;
                    slope.signum()
                        * slope
                            .abs()
                            .min(
                                3.0 * ((k.values[i] - p.values[i]) / (k.frame - p.frame) as f64)
                                    .abs(),
                            )
                            .min(
                                3.0 * ((q.values[i] - k.values[i]) / (q.frame - k.frame) as f64)
                                    .abs(),
                            )
                };
                out[i] = av
                    + (bv - av) * u * u * (3. - 2. * u)
                    + dt * u * (1. - u) * ((1. - u) * tangent(n - 1) - u * tangent(n));
            } else if mode == "bezier"
                && (curve.is_some() || b.curves.get(&i).is_some_and(|c| c.left.is_some()))
            {
                let [x1, y1] = curve.and_then(|c| c.right).unwrap_or([1. / 3., 0.]);
                let [x2, y2] = b
                    .curves
                    .get(&i)
                    .and_then(|c| c.left)
                    .unwrap_or([1. / 3., 0.]);
                let cubic = |t: f64, a: f64, b: f64, c: f64, d: f64| {
                    let s = 1. - t;
                    s * s * s * a + 3. * s * s * t * b + 3. * s * t * t * c + t * t * t * d
                };
                out[i] = cubic(bezier_time(u, x1, x2), av, av + y1, bv + y2, bv);
            } else if lane.len() != self.keys.len() || curve.is_some() {
                let w = match mode {
                    "step" => 0.,
                    "linear" => u,
                    "in" => u * u,
                    "out" => u * (2. - u),
                    "bezier" => {
                        let [s, e] = a.ease.unwrap_or([0., 1.]);
                        3. * (1. - u) * (1. - u) * u * s + 3. * (1. - u) * u * u * e + u * u * u
                    }
                    _ => u * u * (3. - 2. * u),
                };
                out[i] = if self.kind == "camera" && i == 11 {
                    av
                } else {
                    av + (bv - av) * w
                };
            }
        }
        // An intervening lens-only key splits the packed timeline, but not
        // the eye's orbit. Keep independently edited XYZ channels independent.
        if let [Some((a, b)), Some(y), Some(z)] = orbit_segments {
            // Sparse keys may carry stale values for unkeyed target axes.
            let has_target = |index: usize| {
                self.keys[index]
                    .channels
                    .as_ref()
                    .is_none_or(|ch| ch.starts_with(&[0, 1, 2, 3, 4, 5]))
            };
            if (a, b) == y && (a, b) == z && has_target(a) && has_target(b) {
                let (a, b) = (&self.keys[a], &self.keys[b]);
                let u = (frame - a.frame as f64) / f64::from(b.frame - a.frame);
                orbit(&a.values, &b.values, u * u * (3. - 2. * u), &mut out);
            }
        }
        if let Some(route) = &self.route {
            out[..3].copy_from_slice(&route.position(frame));
        }
        self.constrain(&mut out);
        if self.kind == "camera" && !valid("camera", &out) {
            return self.packed(frame);
        }
        out
    }
    fn constrain(&self, out: &mut [f64]) {
        if let Some(limits) = self.limits {
            for (i, [lo, hi]) in limits.into_iter().enumerate() {
                out[i + 3] = out[i + 3].clamp(lo, hi);
            }
        }
        match self.kind.as_str() {
            "object" => {
                for v in &mut out[6..] {
                    *v = v.max(0.0001)
                }
            }
            "material" | "opacity" | "shape" => {
                for v in out {
                    *v = v.clamp(0., 1.)
                }
            }
            "light" => {
                for v in &mut out[..3] {
                    *v = v.clamp(-12., 12.)
                }
                out[3] = out[3].clamp(0., 20.)
            }
            "camera" => {
                out[9] = out[9].clamp(5., 120.);
                out[10] = out[10].max(0.0001);
            }
            _ => {}
        }
    }
    fn packed(&self, frame: f64) -> Vec<f64> {
        let mut out = vec![0.; self.keys[0].values.len()];
        self.packed_into(frame, &mut out);
        out
    }

    fn packed_into(&self, frame: f64, out: &mut [f64]) {
        let n = self.keys.partition_point(|k| k.frame as f64 <= frame);
        let a = &self.keys[n.saturating_sub(1)];
        if n == 0 || n == self.keys.len() || a.interpolation == "step" || frame == a.frame as f64 {
            out.copy_from_slice(&a.values);
            return;
        }
        let b = &self.keys[n];
        let u = (frame - a.frame as f64) / f64::from(b.frame - a.frame);
        let w = match a.interpolation.as_str() {
            "smooth" | "orbit" => u * u * (3. - 2. * u),
            "in" => u * u,
            "out" => u * (2. - u),
            "bezier" => {
                let [s, e] = a.ease.unwrap_or([0., 1.]);
                3. * (1. - u) * (1. - u) * u * s + 3. * (1. - u) * u * u * e + u * u * u
            }
            _ => u,
        };
        for (dst, (x, y)) in out.iter_mut().zip(a.values.iter().zip(&b.values)) {
            *dst = x + (y - x) * w;
        }
        if self.kind == "camera" {
            if a.interpolation == "orbit" {
                orbit(&a.values, &b.values, w, out);
            }
            out[11] = a.values[11];
            if !valid("camera", out) {
                out.copy_from_slice(&a.values);
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn clip(mode: &str) -> Value {
        json!({"start":1,"end":25,"fps":24,"tracks":[{"kind":"opacity","target":"a","keys":[
 {"frame":1,"values":[0.],"interpolation":mode},{"frame":25,"values":[1.],"interpolation":"linear"}]}]})
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn borrowed_rig_import_matches_owned_weights_and_validation() {
        let mut data = json!({"start":1,"end":5,"fps":24,"bones":[
            {"id":"A","name":"Root","object":"body","head":[0,0,0],"tail":[0,0,1],
             "weight":0,"weights":{"2":0.8},"bindings":{"arm":{"weight":0,"weights":{"8":0.5}}}}
        ],"shapes":[{"id":"S","name":"Blink","object":"body","deltas":{"1":[0,0,0.5]}}],
        "tracks":[{"kind":"bone","target":"A","keys":[
            {"frame":1,"values":[0,0,0,0,0,0],"interpolation":"linear"}
        ]}]});
        let borrowed = Clip::read_ref(&data).unwrap();
        let owned = Clip::read(data.clone()).unwrap();
        assert_eq!(
            serde_json::to_vec(&borrowed).unwrap(),
            serde_json::to_vec(&owned).unwrap()
        );
        for invalid in [json!([0, 0]), json!("bad row")] {
            data["tracks"][0]["keys"][0]["values"] = invalid;
            assert_eq!(
                Clip::read_ref(&data).err().unwrap(),
                Clip::read(data.clone()).err().unwrap()
            );
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn project_sampling_checks_the_clip_and_keeps_the_editor_fallback() {
        let read = |doc: Value| {
            let raw = serde_json::value::to_raw_value(&doc).unwrap();
            Clip::read_project(&raw)
        };
        let (empty, revision) = read(json!({"paint": {}, "revision": 7})).unwrap();
        assert_eq!(revision, Some(7));
        assert_eq!((empty.start, empty.end, empty.fps), (1, 120, 24));
        assert_eq!(empty.sample(60.), json!([]));

        let data = orbit_clip();
        let expected = Clip::read(data.clone()).unwrap();
        let (actual, revision) = read(json!({"paint":{"animation":data}, "source":{"label":"demo"}})).unwrap();
        assert_eq!(revision, None);
        assert_eq!(actual.sample(12.5), expected.sample(12.5));
        // The old Value reader uses the final occurrence of a repeated field.
        let legacy = r#"{"paint":{"animation":{"start":0,"start":1,"end":24,"fps":24,"tracks":[]}}}"#;
        let raw = serde_json::from_str(legacy).unwrap();
        assert_eq!(Clip::read_project(raw).unwrap().0.start, 1);
        let mut invalid = clip("linear");
        invalid["tracks"][0]["keys"][1]["frame"] = json!(1);
        assert!(read(json!({"paint":{"animation":invalid}})).is_err());
        assert!(read(json!({"paint":{"animation":clip("unexpected")}})).is_err());
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn named_clip_frames_are_relative_and_inclusive() {
        let mut v = clip("linear");
        v["clips"] = json!([
            {"name":"Idle","start":1,"end":13},
            {"name":" Walk ","start":13,"end":25}
        ]);
        let c = Clip::read(v).unwrap();
        assert_eq!(c.clip_frame("Walk", 0).unwrap(), 13);
        assert_eq!(c.clip_frame("Walk", 12).unwrap(), 25);
        assert!(c.clip_frame("Walk", 13).is_err());
        assert!(c.clip_frame("Idle", u32::MAX).is_err());
        assert!(c.clip_frame("Missing", 0).is_err());
    }
    fn orbit_clip() -> Value {
        let mut v = clip("orbit");
        let t = &mut v["tracks"][0];
        t["kind"] = json!("camera");
        t["target"] = json!("view");
        for (i, z) in [2, -2].iter().enumerate() {
            t["keys"][i]["values"] = json!([0, 0, z, 0, 0, 0, 0, 1, 0, 35, 2, 0]);
        }
        v
    }
    #[test]
    fn bezier_time_recovers_the_parameter_for_extreme_and_default_handles() {
        for right in [0.001, 0.05, 0.27, 1. / 3., 0.5] {
            for left in [0.001, 0.07, 0.37, 1. / 3., 0.5] {
                for i in 0..=256 {
                    let t = i as f64 / 256.;
                    let s = 1. - t;
                    let u = 3. * s * s * t * right + 3. * s * t * t * (1. - left) + t * t * t;
                    let solved = bezier_time(u, right, left);
                    assert!((solved - t).abs() < 2e-12, "{right} {left} {t} {solved}");
                }
            }
        }
        assert_eq!(bezier_time(0.5, 1. / 3., 1. / 3.), 0.5);
        assert_eq!(bezier_time(0.5, 0.001, 0.001), 0.5);
    }

    #[test]
    fn camera_orbit_preserves_radius_and_exact_keys() {
        let c = Clip::read(orbit_clip()).unwrap();
        let mid = c.tracks[0].at(13.);
        assert!((mid[0].abs() - 2.).abs() < 1e-9);
        assert_eq!(c.tracks[0].at(1.)[2], 2.);
        assert_eq!(c.tracks[0].at(25.)[2], -2.);
    }
    #[test]
    fn lens_only_key_preserves_the_camera_orbit() {
        let mut v = orbit_clip();
        let original = Clip::read(v.clone()).unwrap();
        v["tracks"][0]["keys"].as_array_mut().unwrap().insert(
            1,
            json!({"frame":13,"channels":[9],"interpolation":"linear",
                "values":[0,0,2,0,0,0,0,1,0,65,2,0]}),
        );
        let edited = Clip::read(v.clone()).unwrap();
        for frame in [1., 7., 13., 19., 25.] {
            let eye = edited.tracks[0].at(frame);
            assert_eq!(&eye[..3], &original.tracks[0].at(frame)[..3]);
        }
        assert_eq!(edited.tracks[0].at(13.)[9], 65.);
        v["tracks"][0]["keys"][1]["channels"] = json!([0, 9]);
        v["tracks"][0]["keys"][1]["values"][0] = json!(3);
        assert_eq!(Clip::read(v).unwrap().tracks[0].at(13.)[0], 3.);
    }

    #[test]
    fn interpolation() {
        for (mode, y) in [
            ("linear", 0.25),
            ("step", 0.),
            ("in", 0.0625),
            ("out", 0.4375),
            ("smooth", 0.15625),
            ("bezier", 0.15625),
        ] {
            let c = Clip::read(clip(mode)).unwrap();
            assert_eq!(c.sample(7.)[0]["values"][0], y);
            assert_eq!(c.sample(25.)[0]["values"][0], 1.);
            assert_eq!(c.sample(0.)[0]["values"][0], 0.);
        }
    }
    #[test]
    fn incoming_only_handle_retains_the_next_segment_and_rejects_invalid_data() {
        for mode in ["linear", "step", "bezier"] {
            let mut v = clip("bezier");
            let keys = v["tracks"][0]["keys"].as_array_mut().unwrap();
            keys.insert(
                1,
                json!({"frame":13,"values":[0.5],"interpolation":mode,"ease":[0.4,0.75]}),
            );
            let before = Clip::read(v.clone()).unwrap();
            v["tracks"][0]["keys"][1]["curves"] =
                json!({"0":{"mode":"inherit","left":[0.25,-0.15]}});
            let after = Clip::read(v.clone()).unwrap();
            assert_ne!(before.sample(7.), after.sample(7.));
            for frame in 13..=25 {
                assert_eq!(before.sample(frame as f64), after.sample(frame as f64));
            }
            for bad in [
                json!({"mode":"inherit"}),
                json!({"mode":"inherit","left":[0.25,0.],"right":[0.25,0.]}),
            ] {
                v["tracks"][0]["keys"][1]["curves"]["0"] = bad;
                assert!(Clip::read(v.clone()).is_err());
            }
        }
    }
    #[test]
    fn route_is_distance_parameterized() {
        let mut v = clip("linear");
        v["tracks"][0] = json!({"kind":"object","target":"Body","keys":[{"frame":1,"values":[0,0,0,0,0,0,1,1,1],"interpolation":"linear"}],
            "route":{"start":1,"end":11,"points":[[0,0,0],[0,0,0],[1,0,0],[1,3,0]]}});
        let c = Clip::read(v).unwrap();
        assert_eq!(c.tracks[0].at(6.)[..3], [1., 1., 0.]);
        assert_eq!(c.tracks[0].at(25.)[..3], [1., 3., 0.]);
    }
    #[test]
    fn reject_invalid_keys() {
        let mut c = clip("linear");
        c["tracks"][0]["keys"][1]["frame"] = json!(1);
        assert!(Clip::read(c).is_err());
        assert!(Clip::read(clip("bad")).is_err());
    }
}
