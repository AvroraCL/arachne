//! Deterministic clip layers, scalar drivers and skeleton evaluation.
#[cfg(target_arch = "wasm32")]
#[path = "animation_exchange.rs"]
mod exchange;
use super::{name, valid, Clip, Track};
use crate::numeric_expression::Program;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

type V = [f64; 3];
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Armature {
    id: String,
    name: String,
    #[serde(default)]
    collections: Vec<Collection>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Collection {
    id: String,
    name: String,
    #[serde(default)]
    hidden: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Skin {
    weight: f64,
    weights: BTreeMap<usize, f64>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Bone {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    armature: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    collection: String,
    #[serde(default, skip_serializing_if = "super::is_false")]
    local: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    roll: Option<f64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    bindings: BTreeMap<String, Skin>,
    id: String,
    name: String,
    object: String,
    head: V,
    tail: V,
    #[serde(default)]
    parent: String,
    #[serde(default)]
    chain: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pole: Option<V>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bend: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    blend: Option<f64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    mixes: BTreeMap<u32, f64>,
    #[serde(
        default,
        skip_serializing_if = "super::is_false",
        rename = "weightLocked"
    )]
    weight_locked: bool,
    weight: f64,
    #[serde(default)]
    weights: BTreeMap<usize, f64>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Shape {
    id: String,
    name: String,
    object: String,
    #[serde(default)]
    deltas: BTreeMap<usize, V>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Action {
    name: String,
    pub(super) track: Track,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Strip {
    #[serde(default)]
    lane: u32,
    #[serde(default, rename = "fadeIn")]
    fade_in: u32,
    #[serde(default, rename = "fadeOut")]
    fade_out: u32,
    name: String,
    start: u32,
    length: u32,
    repeat: u32,
    influence: f64,
    add: bool,
    muted: bool,
    pub(super) action: Track,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Pose {
    name: String,
    joints: BTreeMap<String, JointPose>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct JointPose {
    fk: [f64; 6],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ik: Option<V>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    blend: Option<f64>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Sound {
    pub(super) id: String,
    #[serde(default, skip_serializing_if = "super::is_false")]
    packed: bool,
    name: String,
    start: i32,
    volume: f64,
    muted: bool,
    peaks: Vec<f64>,
    duration: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cut: Option<SoundCut>,
}

// Match the workbench decoder and WebCodecs mixer. Sample counts preserve
// exact edit points when the user changes the animation frame rate.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SoundCut {
    head: u32,
    tail: u32,
    fade_in: u32,
    fade_out: u32,
}
impl SoundCut {
    fn valid(&self, duration: f64) -> bool {
        let frames = (duration * 48_000.).round() as u64;
        let removed = u64::from(self.head) + u64::from(self.tail);
        removed < frames && u64::from(self.fade_in) + u64::from(self.fade_out) <= frames - removed
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Driver {
    kind: String,
    target: String,
    index: usize,
    source: String,
    #[serde(rename = "sourceKind")]
    source_kind: String,
    #[serde(rename = "sourceIndex")]
    source_index: usize,
    expression: String,
    muted: bool,
    #[serde(skip)]
    program: Program,
}
fn dimensions(kind: &str) -> usize {
    match kind {
        "object" => 9,
        "camera" => 12,
        "bone" => 6,
        "light" => 4,
        "material" => 2,
        "shape" | "opacity" => 1,
        "ik" => 3,
        _ => 0,
    }
}
fn bounded(v: &V) -> bool {
    v.iter().all(|x| x.is_finite() && x.abs() <= 1e6)
}
#[derive(Default)]
pub(super) struct LayerPlan {
    // Index into the authored list, then the row(s) in the active pose.
    strips: Vec<(usize, usize)>,
    drivers: Vec<(usize, usize, usize)>,
}

impl Clip {
    pub(super) fn layer_plan(&self) -> LayerPlan {
        if self.strips.is_empty() && self.drivers.is_empty() {
            return LayerPlan::default();
        }
        let solo = self.tracks.iter().any(|t| t.solo);
        let mut slots: HashMap<_, _> = self
            .active_tracks(solo)
            .enumerate()
            .map(|(i, t)| ((t.kind.as_str(), t.target.as_str()), i))
            .collect();
        // A cut can append a camera after the authored rows. It does not
        // exist before the first cut, so callers must still check the index.
        if self.implicit_camera(solo) {
            slots.insert(("camera", "view"), slots.len());
        }
        let mut strips: Vec<_> = self
            .strips
            .iter()
            .enumerate()
            .filter(|(_, s)| !s.muted && s.influence != 0.)
            .filter_map(|(i, s)| {
                let t = &s.action;
                Some((i, *slots.get(&(t.kind.as_str(), t.target.as_str()))?))
            })
            .collect();
        strips.sort_by_key(|&(i, _)| self.strips[i].lane);
        let drivers = self
            .drivers
            .iter()
            .enumerate()
            .filter(|(_, d)| !d.muted)
            .filter_map(|(i, d)| {
                let source = *slots.get(&(d.source_kind.as_str(), d.source.as_str()))?;
                let target = *slots.get(&(d.kind.as_str(), d.target.as_str()))?;
                Some((i, source, target))
            })
            .collect();
        LayerPlan { strips, drivers }
    }

    pub(super) fn validate_motion(&mut self) -> Result<(), String> {
        if self.bones.len() > crate::capacity::BONES
            || self.shapes.len() > 256
            || self.strips.len() > 256
            || self.actions.len() > 256
            || self.drivers.len() > 512
            || self
                .strips
                .iter()
                .map(|s| s.action.keys.len())
                .chain(self.actions.iter().map(|a| a.track.keys.len()))
                .sum::<usize>()
                > crate::capacity::KEYS * 2
            || self
                .bones
                .iter()
                .map(|b| {
                    b.weights.len() + b.bindings.values().map(|v| v.weights.len()).sum::<usize>()
                })
                .sum::<usize>()
                + self.shapes.iter().map(|s| s.deltas.len()).sum::<usize>()
                > crate::capacity::WEIGHTS
        {
            return Err("动画扩展数据过大".into());
        }
        let mut rigs = HashMap::new();
        if self.armatures.len() > 256 {
            return Err("骨架过多".into());
        }
        for a in &self.armatures {
            let mut groups = HashSet::new();
            if !name(&a.id)
                || !name(&a.name)
                || a.collections.len() > 256
                || a.collections
                    .iter()
                    .any(|g| !name(&g.id) || !name(&g.name) || !groups.insert(&g.id))
                || rigs.insert(&a.id, groups).is_some()
            {
                return Err("骨架或骨骼集合无效".into());
            }
        }
        let mut ids = HashSet::new();
        let mut owners = HashMap::new();
        for b in &self.bones {
            if (!b.armature.is_empty() && !rigs.contains_key(&b.armature))
                || (!b.collection.is_empty()
                    && !rigs
                        .get(&b.armature)
                        .is_some_and(|g| g.contains(&b.collection)))
                || (!b.parent.is_empty() && owners.get(&b.parent) != Some(&&b.armature))
                || b.roll.is_some_and(|r| r.abs() > 360.)
                || b.bindings.len() > 256
                || b.bindings.iter().any(|(k, s)| {
                    !name(k)
                        || k == &b.object
                        || !(0.0..=1.).contains(&s.weight)
                        || s.weights
                            .iter()
                            .any(|(i, w)| *i >= 10000000 || !(0.0..=1.).contains(w))
                })
            {
                return Err("骨架归属、父级或附加蒙皮无效".into());
            }
            owners.insert(&b.id, &b.armature);
            if !name(&b.id)
                || !name(&b.name)
                || !name(&b.object)
                || !bounded(&b.head)
                || !bounded(&b.tail)
                || len(sub(b.tail, b.head)) < 1e-8
                || b.chain > 16
                || b.pole.as_ref().is_some_and(|p| !bounded(p))
                || b.bend.is_some_and(|[a, z]| a < 0. || z > 180. || a > z)
                || b.blend.is_some_and(|v| !(0.0..=1.).contains(&v))
                || b.mixes.len() > 4096
                || b.mixes
                    .iter()
                    .any(|(&k, v)| k > 100000 || !(0.0..=1.).contains(v))
                || !(0.0..=1.).contains(&b.weight)
                || b.weights
                    .iter()
                    .any(|(i, w)| *i >= 10000000 || !(0.0..=1.).contains(w))
                || (!b.parent.is_empty() && !ids.contains(&b.parent))
                || !ids.insert(&b.id)
            {
                return Err("骨骼的名称、父级、长度或权重无效".into());
            }
        }
        for s in &self.shapes {
            if !name(&s.id)
                || !name(&s.name)
                || !name(&s.object)
                || !ids.insert(&s.id)
                || s.deltas.iter().any(|(i, v)| *i >= 10000000 || !bounded(v))
            {
                return Err("形态键数据无效".into());
            }
        }
        if self
            .actions
            .iter()
            .any(|a| !name(&a.name) || a.track.parent.is_some())
        {
            return Err("动作库数据无效".into());
        }
        for s in &self.strips {
            if !name(&s.name)
                || s.lane > 31
                || s.fade_in > 100000
                || s.fade_out > 100000
                || s.length == 0
                || s.length > 100001
                || s.start > 100000
                || !(1..=1000).contains(&s.repeat)
                || !(0.0..=1.).contains(&s.influence)
                || s.action.parent.is_some()
            {
                return Err("动作片段范围或权重无效".into());
            }
        }
        // IDs are unique across bones and shapes. Reuse the checked
        // membership tables instead of scanning the rig for every channel.
        for t in self
            .tracks
            .iter()
            .chain(self.strips.iter().map(|s| &s.action))
            .chain(self.actions.iter().map(|a| &a.track))
        {
            if (matches!(t.kind.as_str(), "bone" | "ik") && !owners.contains_key(&t.target))
                || (t.kind == "shape"
                    && (!ids.contains(&t.target) || owners.contains_key(&t.target)))
            {
                return Err("找不到骨骼或形态键".into());
            }
        }
        for d in &mut self.drivers {
            if d.index >= dimensions(&d.kind)
                || d.source_index >= dimensions(&d.source_kind)
                || !name(&d.source)
                || !name(&d.target)
            {
                return Err("驱动器目标无效".into());
            }
            d.program = Program::compile(&d.expression)
                .ok_or("表达式无效，可使用 x、frame、time、pi、sin、cos、abs 和四则运算")?;
        }
        if self.poses.len() > 128
            || self.poses.iter().any(|p| {
                !name(&p.name)
                    || p.joints.is_empty()
                    || p.joints.iter().any(|(id, v)| {
                        !owners.contains_key(id)
                            || !valid("bone", &v.fk)
                            || v.ik.as_ref().is_some_and(|x| !bounded(x))
                            || v.blend.is_some_and(|w| !(0.0..=1.).contains(&w))
                    })
            })
        {
            return Err("姿态名称、骨骼或变换无效，最多保存 128 个姿态".into());
        }
        if self.sounds.len() > 16 || (self.audio.is_some() && !self.sounds.is_empty()) {
            return Err("音轨数据无效，最多 16 条音轨".into());
        }
        for a in self.audio.iter().chain(&self.sounds) {
            if a.id.len() != 64
                || !a.id.bytes().all(|c| c.is_ascii_hexdigit())
                || a.packed && a.id.bytes().any(|c| c.is_ascii_uppercase())
                || !name(&a.name)
                || a.start.unsigned_abs() > 100000
                || !(0.0..=1.).contains(&a.volume)
                || !(0.0..=86400.).contains(&a.duration)
                || a.cut.as_ref().is_some_and(|cut| !cut.valid(a.duration))
                || a.peaks.len() > 8192
                || a.peaks.iter().any(|x| !(0.0..=1.).contains(x))
            {
                return Err("音频信息无效".into());
            }
        }
        Ok(())
    }
    fn layered(&self) -> bool {
        !self.layers.strips.is_empty() || !self.layers.drivers.is_empty()
    }

    // Layers operate on numeric channels before the wire format or IK.
    pub(super) fn compose<'a>(
        &self,
        frame: f64,
        pose: &mut [Vec<f64>],
        active: impl Iterator<Item = &'a Track>,
    ) {
        if !self.layered() {
            return;
        }
        for &(i, slot) in &self.layers.strips {
            let s = &self.strips[i];
            let t = &s.action;
            let offset = frame - s.start as f64;
            if offset < 0. || offset >= (s.length * s.repeat) as f64 {
                continue;
            }
            let Some(p) = pose.get_mut(slot) else {
                continue;
            };
            let fade = |at: f64, n: u32| {
                if n == 0 {
                    1.
                } else {
                    (at / n as f64).clamp(0., 1.)
                }
            };
            let influence = s.influence
                * fade(offset, s.fade_in)
                * fade((s.length * s.repeat - 1) as f64 - offset, s.fade_out);
            let a = &t.keys[0];
            let b = t.keys.last().unwrap();
            let u =
                ((offset % s.length as f64) / (s.length.saturating_sub(1).max(1) as f64)).min(1.);
            let mut v = t.at(a.frame as f64 + u * (b.frame - a.frame) as f64);
            let origin = s.add.then(|| t.at(a.frame as f64));
            for (i, x) in v.iter_mut().enumerate() {
                let base = p[i];
                *x = if let Some(ref origin) = origin {
                    base + (*x - origin[i]) * influence
                } else {
                    base + (*x - base) * influence
                };
                // Projection is a switch, as in Track::packed. A partial
                // blend must not invalidate the entire camera pose.
                if i == 11 && t.kind == "camera" && !matches!(*x, 0. | 1.) {
                    *x = base;
                }
            }
            if valid(&t.kind, &v) {
                *p = v;
            }
        }
        // All expressions read the same post-strip snapshot. No dependency loops.
        let driven: Vec<_> = self
            .layers
            .drivers
            .iter()
            .filter_map(|&(i, source, target)| {
                let d = &self.drivers[i];
                let src = pose.get(source)?;
                let v = d.program.eval(
                    src[d.source_index],
                    frame,
                    frame / self.fps as f64,
                )?;
                Some((d, target, v))
            })
            .collect();
        for (d, target, v) in driven {
            if let Some(dst) = pose.get_mut(target) {
                let old = std::mem::replace(&mut dst[d.index], v);
                if !valid(&d.kind, dst) {
                    dst[d.index] = old;
                }
            }
        }
        // Strips and drivers can override the rotation clamped by Track::at.
        // Reapply each affected track's limits before solving the skeleton.
        for (t, p) in active.zip(pose.iter_mut()) {
            if let Some(bounds) = t.limits {
                for (j, [lo, hi]) in bounds.into_iter().enumerate() {
                    p[j + 3] = p[j + 3].clamp(lo, hi);
                }
            }
        }
    }
}

// Z-up affine transformations, represented by three rows. The viewer applies
// them to bind positions before its ordinary object transforms.
type Matrix = [[f64; 4]; 3];
const ID: Matrix = [[1., 0., 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.]];
fn sub(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] - b[i])
}
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn len(v: V) -> f64 {
    dot(v, v).sqrt()
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn point(m: Matrix, p: V) -> V {
    m.map(|r| dot([r[0], r[1], r[2]], p) + r[3])
}
fn mul(a: Matrix, b: Matrix) -> Matrix {
    a.map(|r| {
        std::array::from_fn(|j| {
            r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j] + if j == 3 { r[3] } else { 0. }
        })
    })
}
#[inline]
fn rotation(axis: V, angle: f64, pivot: V) -> Matrix {
    let norm = len(axis);
    if norm < 1e-12 {
        return ID;
    }
    let [x, y, z] = axis.map(|v| v / norm);
    let (s, c) = angle.sin_cos();
    let d = 1. - c;
    let mut m = [
        [c + x * x * d, x * y * d - z * s, x * z * d + y * s, 0.],
        [x * y * d + z * s, c + y * y * d, y * z * d - x * s, 0.],
        [x * z * d - y * s, y * z * d + x * s, c + z * z * d, 0.],
    ];
    let p = sub(pivot, point(m, pivot));
    for i in 0..3 {
        m[i][3] = p[i]
    }
    m
}
fn perpendicular(v: V) -> V {
    cross(
        v,
        if v[0].abs() < 0.8 * len(v) {
            [1., 0., 0.]
        } else {
            [0., 1., 0.]
        },
    )
}
fn swing(u: V, v: V) -> (V, f64) {
    let axis = cross(u, v);
    let angle = len(axis).atan2(dot(u, v));
    (
        if len(axis) < 1e-12 {
            perpendicular(u)
        } else {
            axis
        },
        angle,
    )
}
// Intersect two spheres in the pole plane. Clamp flexion before solving.
fn two_link(
    root: V,
    mid: V,
    end: V,
    goal: V,
    pole: Option<V>,
    bend: Option<[f64; 2]>,
) -> Option<[V; 2]> {
    let (a, b) = (len(sub(mid, root)), len(sub(end, mid)));
    if a.min(b) < 1e-8 {
        return None;
    }
    let dir = sub(goal, root);
    let length = len(dir);
    let n = if length < 1e-9 {
        sub(mid, root).map(|x| x / a)
    } else {
        dir.map(|x| x / length)
    };
    let [lo, hi] = bend.unwrap_or([0., 180.]);
    let reach = |deg: f64| {
        (a * a + b * b + 2. * a * b * deg.to_radians().cos())
            .max(0.)
            .sqrt()
    };
    let d = length.clamp(reach(hi), reach(lo)).max(1e-10);
    let along = (d * d + a * a - b * b) / (2. * d);
    let h = (a * a - along * along).max(0.).sqrt();
    let mut side = cross(n, cross(sub(pole.unwrap_or(mid), root), n));
    if len(side) < 1e-9 {
        side = perpendicular(n);
    }
    let scale = h / len(side);
    Some([
        std::array::from_fn(|k| root[k] + along * n[k] + scale * side[k]),
        std::array::from_fn(|k| root[k] + d * n[k]),
    ])
}
impl Bone {
    fn fk(&self, v: impl Fn(usize) -> f64) -> Matrix {
        // Make the fixed axes explicit so the compiler can fold their
        // normalization and zero terms. Keep the same X, Y, Z pivot order.
        if !self.local {
            let x = rotation([1., 0., 0.], v(3).to_radians(), self.head);
            let y = rotation([0., 1., 0.], v(4).to_radians(), self.head);
            let z = rotation([0., 0., 1.], v(5).to_radians(), self.head);
            let mut m = mul(z, mul(y, x));
            for (i, row) in m.iter_mut().enumerate() {
                row[3] += v(i);
            }
            return m;
        }
        let mut local = ID;
        let unit = |p: V| p.map(|v| v / len(p));
        let y = unit(sub(self.tail, self.head));
        let x = unit(cross(
            y,
            if y[2].abs() > 0.999 {
                [0., 1., 0.]
            } else {
                [0., 0., 1.]
            },
        ));
        let x = point(
            rotation(y, self.roll.unwrap_or(0.).to_radians(), [0.; 3]),
            x,
        );
        let axes = [x, y, cross(x, y)];
        for (i, axis) in axes.into_iter().enumerate() {
            local = mul(rotation(axis, v(3 + i).to_radians(), self.head), local);
        }
        for (i, r) in local.iter_mut().enumerate() {
            r[3] += (0..3).map(|j| v(j) * axes[j][i]).sum::<f64>()
        }
        local
    }
}

// Wire order is active tracks, then unkeyed joints in rig order. Sliding
// only replaces key data, so offsets and parent indices remain valid.
pub(super) struct PackedPlayback {
    solo: bool,
    camera: Option<usize>,
    tracks: Vec<(usize, usize)>,
    joints: Vec<(usize, bool)>,
    parents: Vec<Option<usize>>,
    goals: Vec<(usize, usize)>,
    matrices: Vec<Matrix>,
    values: Vec<f64>,
}

impl PackedPlayback {
    pub(super) fn prepare(clip: &Clip, cut: bool) -> Option<Self> {
        let indices: HashMap<_, _> = clip
            .bones
            .iter()
            .enumerate()
            .map(|(i, b)| (b.id.as_str(), i))
            .collect();
        let mut offsets = vec![None; clip.bones.len()];
        let mut tracks = Vec::new();
        let mut goals = Vec::new();
        let solo = clip.tracks.iter().any(|t| t.solo);
        let active = clip
            .tracks
            .iter()
            .enumerate()
            .filter(|(_, t)| !t.muted && (!solo || t.solo));
        let mut size = 0;
        for (index, track) in active {
            tracks.push((index, size));
            if track.kind == "ik" {
                let joint = *indices.get(track.target.as_str())?;
                if clip.bones[joint].chain > 0 {
                    goals.push((joint, size));
                }
            } else if track.kind == "bone" {
                let joint = *indices.get(track.target.as_str())?;
                offsets[joint] = Some(size);
                size += 12;
            }
            size += track.keys.first()?.values.len();
        }
        // A marker without an authored camera inserts one row after the
        // tracks, before the unkeyed joints. Baking needs no camera output.
        let camera = (cut && clip.implicit_camera(solo)).then(|| {
            size += 12;
            size - 12
        });
        let joints = offsets
            .into_iter()
            .map(|slot| match slot {
                Some(offset) => (offset, true),
                None => {
                    let offset = size;
                    size += 6 + 12;
                    (offset, false)
                }
            })
            .collect();
        // Overlapping chains must solve in rig order, independent of track order.
        goals.sort_unstable_by_key(|&(joint, _)| joint);
        Some(Self {
            solo,
            camera,
            tracks,
            joints,
            parents: clip
                .bones
                .iter()
                .map(|b| indices.get(b.parent.as_str()).copied())
                .collect(),
            goals,
            matrices: Vec::with_capacity(clip.bones.len()),
            values: vec![0.; size],
        })
    }

    fn evaluate(&mut self, clip: &Clip, frame: f64, cut: Option<&[f64]>) {
        if clip.layered() {
            // A cut can supply a temporary camera source to drivers.
            let rows = clip.sampled_rows(frame, self.solo, cut);
            let offsets = self.tracks.iter().map(|&(_, offset)| offset).chain(self.camera);
            for (offset, row) in offsets.zip(rows) {
                self.values[offset..offset + row.len()].copy_from_slice(&row);
            }
        } else {
            for &(index, offset) in &self.tracks {
                let track = &clip.tracks[index];
                let row = &mut self.values[offset..offset + track.keys[0].values.len()];
                if let Some(camera) = cut.filter(|_| track.kind == "camera") {
                    row.copy_from_slice(camera);
                } else if track.packed_only && track.modifiers.is_empty() {
                    track.packed_into(frame, row);
                } else {
                    row.copy_from_slice(&track.at(frame));
                }
            }
            if let Some((offset, camera)) = self.camera.zip(cut) {
                self.values[offset..offset + camera.len()].copy_from_slice(camera);
            }
        }
        self.matrices.clear();
        for ((bone, &(offset, keyed)), &parent) in
            clip.bones.iter().zip(&self.joints).zip(&self.parents)
        {
            let local = if keyed {
                bone.fk(|k| self.values[offset + k])
            } else {
                ID
            };
            let matrix = mul(parent.map_or(ID, |j| self.matrices[j]), local);
            self.matrices.push(matrix);
        }
        if !self.goals.is_empty() {
            let goals = self.goals.iter().map(|&(i, offset)| {
                (i, std::array::from_fn(|k| self.values[offset + k]))
            });
            clip.solve_ik(frame, &self.parents, &mut self.matrices, goals);
        }
        for (&(offset, _), matrix) in self.joints.iter().zip(&self.matrices) {
            self.values[offset + 6..offset + 18].copy_from_slice(matrix.as_flattened());
        }
    }

    #[cfg(target_arch = "wasm32")]
    pub(super) fn sample(&mut self, clip: &Clip, frame: f64, cut: Option<&[f64]>) -> Vec<u8> {
        self.evaluate(clip, frame, cut);
        let size = 4 + self.values.len() * 8;
        let mut bytes = Vec::with_capacity(size);
        bytes.extend_from_slice(&(size as u32).to_le_bytes());
        for n in &self.values {
            bytes.extend_from_slice(&n.to_le_bytes());
        }
        bytes
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Clip {
    /// Emit (local frame, source frame) queries using the playback plan.
    /// Keep a single reply alive. On entering or leaving camera cuts, the
    /// camera row can appear, disappear or lose its aim metadata.
    pub fn sample_frames<E>(
        &self,
        frames: impl Iterator<Item = (u32, u32)>,
        mut emit: impl FnMut(&Value) -> Result<(), E>,
    ) -> Result<(), E> {
        let mut row = json!({"frame":0,"sourceFrame":0,"pose":null});
        let mut plan: Option<(bool, PackedPlayback)> = None;
        for (frame, source) in frames {
            row["frame"] = frame.into();
            row["sourceFrame"] = source.into();
            let time = f64::from(source);
            let cut = self.camera_at(time);
            let ready = plan.as_mut().is_some_and(|(active, p)| {
                if *active != cut.is_some() {
                    return false;
                }
                p.evaluate(self, time, cut);
                p.update_pose(&mut row["pose"]).is_some()
            });
            if !ready {
                row["pose"] = self.sample(time);
                plan = PackedPlayback::prepare(self, cut.is_some()).map(|p| (cut.is_some(), p));
            }
            emit(&row)?;
        }
        Ok(())
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl PackedPlayback {
    // Fall back to the canonical sample if the two layouts ever disagree.
    fn update_pose(&self, pose: &mut Value) -> Option<()> {
        let active = self.tracks.len() + usize::from(self.camera.is_some());
        let mut numbers = self.values.iter().copied();
        for (i, row) in pose.as_array_mut()?.iter_mut().enumerate() {
            // Unkeyed joint values stay integer zeros in CLI JSON.
            for value in row.get_mut("values")?.as_array_mut()? {
                let n = numbers.next()?;
                if i < active {
                    *value = n.into();
                }
            }
            if let Some(matrix) = row.get_mut("matrix") {
                for line in matrix.as_array_mut()? {
                    for value in line.as_array_mut()? {
                        *value = numbers.next()?.into();
                    }
                }
            }
        }
        numbers.next().is_none().then_some(())
    }
}

impl Clip {
    pub(super) fn solve(&self, pose: &mut Vec<Value>, frame: f64) {
        let index: HashMap<_, _> = self
            .bones
            .iter()
            .enumerate()
            .map(|(i, b)| (b.id.as_str(), i))
            .collect();
        let mut fk = vec![None; self.bones.len()];
        let mut ik = vec![None; self.bones.len()];
        for (slot, p) in pose.iter().enumerate() {
            if let Some(&i) = p["target"].as_str().and_then(|name| index.get(name)) {
                match p["kind"].as_str() {
                    Some("bone") => fk[i] = Some(slot),
                    Some("ik") => ik[i] = Some(slot),
                    _ => {}
                }
            }
        }
        let mut matrices = Vec::with_capacity(self.bones.len());
        let mut parents = Vec::with_capacity(self.bones.len());
        for (i, b) in self.bones.iter().enumerate() {
            let parent = index.get(b.parent.as_str()).copied();
            parents.push(parent);
            let local = fk[i].map_or(ID, |slot| {
                let values = &pose[slot]["values"];
                b.fk(|k| values[k].as_f64().unwrap())
            });
            matrices.push(mul(parent.map_or(ID, |j| matrices[j]), local));
        }
        let goals = ik.into_iter().enumerate().filter_map(|(i, slot)| {
            let p = &pose[slot?];
            Some((i, std::array::from_fn(|j| p["values"][j].as_f64().unwrap())))
        });
        self.solve_ik(frame, &parents, &mut matrices, goals);
        for ((b, m), slot) in self.bones.iter().zip(matrices).zip(fk) {
            if let Some(slot) = slot {
                pose[slot]["matrix"] = json!(m);
            } else {
                pose.push(json!({"kind":"bone","target":b.id,"values":[0,0,0,0,0,0],"matrix":m}));
            }
        }
    }

    fn solve_ik(
        &self,
        frame: f64,
        parents: &[Option<usize>],
        matrices: &mut [Matrix],
        goals: impl Iterator<Item = (usize, V)>,
    ) {
        let mut moved = vec![false; matrices.len()];
        // Cyclic coordinate descent: update all descendants, including siblings
        // attached to a rotated joint, with the same pivot correction.
        for (i, goal) in goals {
            let b = &self.bones[i];
            if b.chain == 0 {
                continue;
            }
            let mix = match (
                b.mixes.range(..=frame.floor() as u32).next_back(),
                b.mixes.range(frame.ceil() as u32..).next(),
            ) {
                (Some((&a, &x)), Some((&z, &y))) if z > a => {
                    let u = (frame - a as f64) / (z - a) as f64;
                    x + (y - x) * u * u * (3. - 2. * u)
                }
                (Some((_, &v)), _) | (_, Some((_, &v))) => v,
                _ => b.blend.unwrap_or(1.),
            };
            if mix == 0. {
                continue;
            }
            if b.chain == 2
                && (b.pole.is_some()
                    || b.bend.is_some()
                    || b.blend.is_some()
                    || !b.mixes.is_empty())
            {
                if let Some(j) = parents[i] {
                    let root = point(matrices[j], self.bones[j].head);
                    let mid = point(matrices[i], b.head);
                    let end = point(matrices[i], b.tail);
                    if let Some([knee, foot]) = two_link(root, mid, end, goal, b.pole, b.bend) {
                        // Blend the lower rotation in the parent's original frame, preserving both lengths.
                        let (axis, angle) = swing(sub(mid, root), sub(knee, root));
                        let lower = point(rotation(axis, -angle, [0.; 3]), sub(foot, knee));
                        let (a, r) = swing(sub(end, mid), lower);
                        for (joint, delta) in [
                            (i, rotation(a, r * mix, mid)),
                            (j, rotation(axis, angle * mix, root)),
                        ] {
                            for k in joint..matrices.len() {
                                moved[k] = k == joint
                                    || parents[k].is_some_and(|p| p >= joint && moved[p]);
                                if moved[k] {
                                    matrices[k] = mul(delta, matrices[k]);
                                }
                            }
                        }
                        continue;
                    }
                }
            }
            let start = point(matrices[i], b.tail);
            let goal = std::array::from_fn(|k| start[k] + mix * (goal[k] - start[k]));
            for _ in 0..12 {
                if len(sub(point(matrices[i], b.tail), goal)) < 1e-6 {
                    break;
                }
                let mut joint = Some(i);
                for _ in 0..b.chain {
                    let Some(j) = joint else { break };
                    joint = parents[j];
                    let pivot = point(matrices[j], self.bones[j].head);
                    let u = sub(point(matrices[i], b.tail), pivot);
                    let v = sub(goal, pivot);
                    if len(u) * len(v) < 1e-14 {
                        continue;
                    }
                    let mut axis = cross(u, v);
                    let angle = len(axis).atan2(dot(u, v));
                    if angle < 1e-8 {
                        continue;
                    }
                    if len(axis) < 1e-12 {
                        axis = cross(
                            u,
                            if u[0].abs() < len(u) * 0.8 {
                                [1., 0., 0.]
                            } else {
                                [0., 1., 0.]
                            },
                        )
                    }
                    let r = rotation(axis, angle, pivot);
                    for k in j..matrices.len() {
                        moved[k] = k == j || parents[k].is_some_and(|p| p >= j && moved[p]);
                        if moved[k] {
                            matrices[k] = mul(r, matrices[k])
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sound_edits_keep_original_duration_and_fit_entire_fades() {
        let mut raw = json!({"start":1,"end":48,"fps":24,"tracks":[],"sounds":[{
            "id":"b".repeat(64),"name":"pulse","volume":0.5,"duration":0.1,
            "start":-2,"peaks":[],"muted":false,"packed":true,
            "cut":{"head":500,"tail":300,"fadeIn":2000,"fadeOut":2000}
        }]});
        let clip = Clip::read(raw.clone()).unwrap();
        assert_eq!(serde_json::to_value(clip).unwrap()["sounds"], raw["sounds"]);
        for (key, value) in [
            ("head", json!(501)),
            ("tail", json!(4300)),
            ("fadeOut", json!(u32::MAX)),
            ("fadeIn", json!(-1)),
            ("fadeIn", json!(0.5)),
        ] {
            let mut invalid = raw.clone();
            invalid["sounds"][0]["cut"][key] = value;
            assert!(Clip::read(invalid).is_err());
        }
        raw["sounds"][0]["cut"] = json!({"head":0,"tail":4799,"fadeIn":0,"fadeOut":0});
        assert!(Clip::read(raw).is_ok());
    }

    #[test]
    fn fixed_axes_preserve_the_three_pivot_rotations() {
        let bone: Bone = serde_json::from_value(json!({
            "id":"x","name":"Joint","object":"Box","weight":1,
            "head":[-0.3,1.9,4.8],"tail":[1.1,1.7,2.9]
        }))
        .unwrap();
        for angles in [[0., 0., 0.], [35., -97., 220.], [-3., 89.99, -360.]] {
            let mut expected = ID;
            for (i, degrees) in angles.into_iter().enumerate() {
                let mut axis = [0.; 3];
                axis[i] = 1.;
                expected = mul(
                    rotation(axis, f64::to_radians(degrees), bone.head),
                    expected,
                );
            }
            let shift = [1.2, -1.9, 3.1];
            for i in 0..3 {
                expected[i][3] += shift[i];
            }
            assert_eq!(
                bone.fk(|i| if i < 3 { shift[i] } else { angles[i - 3] }),
                expected
            );
        }
    }

    #[test]
    fn fk_propagates_and_ik_reaches_without_stretching() {
        let mut raw = json!({"start":1,"end":6,"fps":24,"bones":[
            {"id":"A","name":"upper","object":"link","head":[0,0,0],"tail":[1,0,0],"weight":1},
            {"id":"B","name":"lower","object":"foot","head":[1,0,0],"tail":[2,0,0],"weight":1,"parent":"A","chain":0}
        ],"tracks":[
            {"kind":"bone","target":"A","keys":[{"frame":1,"values":[0,0,0,0,0,90],"interpolation":"linear"}]},
            {"kind":"ik","target":"B","keys":[{"frame":1,"values":[1,1,0],"interpolation":"linear"}]}
        ]});
        let read = |v: &Value| -> Matrix {
            let pose = Clip::read(v.clone()).unwrap().sample(1.);
            serde_json::from_value(pose[2]["matrix"].clone()).unwrap()
        };
        let fk = read(&raw);
        assert!(len(sub(point(fk, [2., 0., 0.]), [0., 2., 0.])) < 1e-6);
        raw["bones"][1]["chain"] = json!(2);
        let ik = read(&raw);
        let end = point(ik, [2., 0., 0.]);
        assert!(len(sub(end, [1., 1., 0.])) < 1e-5);
        assert!((len(sub(end, point(ik, [1., 0., 0.]))) - 1.).abs() < 1e-6);
        raw["bones"][0]["parent"] = json!("B");
        assert!(Clip::read(raw).is_err());
    }

    #[test]
    fn camera_strip_fades_keep_the_discrete_projection_and_mix_other_channels() {
        let mut raw = json!({"start":1,"end":9,"fps":24,"tracks":[
            {"kind":"camera","target":"view",
             "keys":[{"frame":1,"values":[0,0,5,0,0,0,0,1,0,40,2,0],"interpolation":"linear"}]}],
            "strips":[{"name":"pan","start":1,"length":9,"repeat":1,"fadeIn":4,"fadeOut":4,
              "influence":1,"add":false,"muted":false,"action":{"kind":"camera","target":"view",
                "keys":[{"frame":1,"values":[10,0,5,0,0,0,0,1,0,60,4,1],"interpolation":"linear"}]}}]
        });
        for (base, strip) in [(0., 1.), (1., 0.), (1., 1.)] {
            raw["tracks"][0]["keys"][0]["values"][11] = json!(base);
            raw["strips"][0]["action"]["keys"][0]["values"][11] = json!(strip);
            let clip = Clip::read(raw.clone()).unwrap();
            for (frame, mix) in [(1., 0.), (2., 0.25), (3., 0.5), (5., 1.), (6., 0.75), (9., 0.)] {
                let pose = clip.sample(frame);
                let values = &pose[0]["values"];
                assert_eq!(values[0], 10. * mix);
                assert_eq!(values[9], 40. + 20. * mix);
                assert_eq!(values[10], 2. + 2. * mix);
                assert_eq!(values[11], if mix == 1. { strip } else { base });
            }
        }
    }

    #[test]
    fn object_limits_hold_after_strips_and_drivers_without_a_rig() {
        let raw = json!({"start":1,"end":10,"fps":24,"tracks":[
            {"kind":"opacity","target":"hidden","muted":true,
             "keys":[{"frame":1,"values":[0],"interpolation":"linear"}]},
            {"kind":"object","target":"cube","limits":[[-15,15],[-45,45],[-30,30]],
             "keys":[{"frame":1,"values":[0,0,0,0,0,0,1,1,1],"interpolation":"linear"}]}],
            "strips":[{"name":"turn","start":1,"length":3,"repeat":1,"influence":1,"add":false,"muted":false,
              "action":{"kind":"object","target":"cube",
                "keys":[{"frame":1,"values":[3,0,0,0,-90,20,1,1,1],"interpolation":"linear"}]}}],
            "drivers":[{"kind":"object","target":"cube","index":3,"sourceKind":"object",
              "source":"cube","sourceIndex":0,"expression":"x * 40","muted":false}]
        });
        let clip = Clip::read(raw).unwrap();
        assert_eq!(
            clip.sample(2.)[0]["values"],
            json!([3., 0., 0., 15., -45., 20., 1., 1., 1.])
        );
        assert_eq!(clip.sample(4.)[0]["values"][3], 0.);
    }

    #[test]
    fn repeated_strips_feed_drivers_and_forbid_scripts() {
        let mut raw = json!({"start":1,"end":10,"fps":24,"tracks":[
            {"kind":"opacity","target":"paint","keys":[{"frame":1,"values":[0],"interpolation":"linear"}]}],
            "strips":[{"name":"fade","start":2,"length":3,"repeat":2,"influence":0.5,"add":false,"muted":false,
              "action":{"kind":"opacity","target":"paint","keys":[{"frame":1,"values":[0],"interpolation":"linear"},{"frame":2,"values":[1],"interpolation":"linear"}]}}],
            "drivers":[{"kind":"opacity","target":"paint","index":0,"sourceKind":"opacity","source":"paint","sourceIndex":0,"expression":"abs(-x)*2 + sin(0)","muted":false}]
        });
        let clip = Clip::read(raw.clone()).unwrap();
        for (frame, expected) in [(1., 0.), (3., 0.5), (4., 1.), (5., 0.), (7., 1.), (8., 0.)] {
            assert_eq!(clip.sample(frame)[0]["values"][0], expected);
        }
        raw["drivers"][0]["expression"] = json!("eval(x)");
        assert!(Clip::read(raw).is_err());
    }
}
