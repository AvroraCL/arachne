use super::*;
use format::vmd::{VmdParsedAnimation, VmdParsedBoneFrame, VmdParsedCameraFrame};
use glam::{EulerRot, Quat};
use mmd_anim::runtime::{BoneIndex, PhysicsMode, RuntimeInstance};
use mmd_anim_physics_bullet::{build_bullet_world_from_pmx, RuntimePhysicsBridgeExt};
use std::sync::Arc;

fn load(dir: &Path) -> Result<(Vec<u8>, VmdParsedAnimation)> {
    let path = dir.join("motion.vmd");
    let pose = dir.join("pose.vpd");
    if path.exists() && pose.exists() {
        return Err("请在动作和静态姿态中选择一项".into());
    }
    let mut bytes = if path.exists() {
        fs::read(path)?
    } else {
        let mut empty = vec![0; 74];
        let header = b"Vocaloid Motion Data 0002";
        empty[..header.len()].copy_from_slice(header);
        empty
    };
    let mut motion = format::parse_vmd_animation(&bytes)?;
    if pose.exists() {
        let data = format::parse_vpd_pose(&fs::read(pose)?)?;
        for b in data.bones {
            motion.bone_frames.push(VmdParsedBoneFrame {
                bone_name: b.name,
                bone_name_bytes: vec![],
                frame: 0,
                translation: b.translation,
                rotation: b.rotation,
                interpolation: vec![0; 64],
            });
        }
        bytes = format::export_vmd_animation(&motion);
    }
    let camera = dir.join("camera.vmd");
    if camera.exists() {
        let v = format::parse_vmd_animation(&fs::read(camera)?)?;
        if v.camera_frames.is_empty() {
            return Err("所选镜头文件没有 VMD 相机数据".into());
        }
        motion.camera_frames = v.camera_frames;
    }
    motion.camera_frames.sort_by_key(|f| f.frame);
    Ok((bytes, motion))
}

// Keep the animation in one representation from sampling to the JSON writer.
// Only retained keys allocate a values buffer, never the interior of a hold.
#[derive(Serialize)]
struct Key {
    frame: usize,
    interpolation: &'static str,
    #[serde(serialize_with = "super::samples")]
    values: Box<[f32]>,
}

#[derive(Serialize)]
pub(super) struct Track {
    keys: Vec<Key>,
    kind: &'static str,
    target: String,
}

// Collapse only flat spans. Preserve the end of each hold before the next move.
#[derive(Default)]
struct Curve(Vec<Key>);
impl Curve {
    fn push<const N: usize>(
        &mut self,
        frame: usize,
        mut v: [f32; N],
        count: &mut usize,
    ) -> Result<()> {
        if !v.iter().all(|x| x.is_finite() && x.abs() < 1e6) {
            return Err(format!("第 {frame} 帧姿态无效，请检查模型或关闭物理").into());
        }
        let len = self.0.len();
        if let Some(last) = self.0.last() {
            if N == 6 {
                for k in 3..6 {
                    v[k] += 360. * ((last.values[k] - v[k]) / 360.).round();
                }
            }
            if len >= 2 && *last.values == v && *self.0[len - 2].values == v {
                self.0[len - 1].frame = frame;
                return Ok(());
            }
        }
        *count += 1;
        if *count > crate::capacity::KEYS {
            return Err("烘焙超出关键帧容量，请缩短导入范围".into());
        }
        self.0.push(Key {
            frame,
            interpolation: "linear",
            values: Box::new(v),
        });
        Ok(())
    }
    fn finish(self, kind: &'static str, target: String, tracks: &mut Vec<Track>) {
        if self
            .0
            .iter()
            .all(|key| key.values.iter().all(|x| x.abs() < 1e-6))
        {
            return;
        }
        tracks.push(Track {
            keys: self.0,
            kind,
            target,
        });
    }
}
// load() already performed a stable sort, and the bake visits frames in
// order. Pass only the bracketing pair to mmd-anim so its sampler does not
// rebuild and sort the complete camera key list for every output frame.
fn sample_camera(keys: &mut &[VmdParsedCameraFrame], frame: u32) -> Option<format::VmdCameraState> {
    while keys.get(1).is_some_and(|next| next.frame <= frame) {
        *keys = &keys[1..];
    }
    format::sample_vmd_camera_frames(&keys[..keys.len().min(2)], frame as f32)
}

fn camera(v: format::VmdCameraState) -> [f32; 12] {
    let target = Vec3::from(glb(v.position));
    let [x, y, z] = v.rotation;
    let q = Quat::from_euler(EulerRot::YXZ, y, x, -z);
    let d = if v.distance.abs() < 1e-5 {
        0.001
    } else {
        -v.distance * SCALE
    };
    let eye = target + q * Vec3::Z * d;
    let up = q * Vec3::Y;
    let fov = v.fov.clamp(5., 120.);
    let height = 2. * d.abs() * (0.5 * fov.to_radians()).tan();
    [
        eye.x,
        eye.y,
        eye.z,
        target.x,
        target.y,
        target.z,
        up.x,
        up.y,
        up.z,
        fov,
        height,
        if v.perspective { 0. } else { 1. },
    ]
}

pub(super) fn sample(
    dir: &Path,
    model: &PmxParsedModel,
    mut rig: format::PmxRuntimeImport,
    slots: &[usize],
    opts: &Options,
) -> Result<(Vec<Track>, usize, Value)> {
    let (bytes, motion) = load(dir)?;
    let input = format::import_vmd_motion(&bytes)?;
    drop(bytes);
    let mapping = names::register(
        model
            .skeleton
            .bones
            .iter()
            .map(|b| (b.name.as_str(), b.english_name.as_str())),
        &motion.bone_frames,
        &mut rig.bone_name_to_index,
        &mut rig.ik_solver_bone_name_to_index,
    );
    let clip = format::build_mmd_registered_pair_clip(
        &rig.model,
        &input,
        &rig.bone_name_to_index,
        &rig.morph_name_to_index,
        &rig.ik_solver_bone_name_to_index,
        rig.model.ik_count(),
    )?;
    let arena = Arc::new(rig.model);
    let n = arena.bone_count();
    if n != model.skeleton.bones.len() {
        return Err("骨架与源 PMX 不一致".into());
    }
    let max = motion
        .metadata
        .max_frame
        .max(motion.camera_frames.last().map_or(0, |c| c.frame)) as usize;
    let end = (max + 1).min(opts.frames.unwrap_or(usize::MAX));
    if !(1..=100000).contains(&end) {
        return Err("请将导入长度设为 1 至 100000 帧".into());
    }
    let mut runtime = RuntimeInstance::new(arena.clone());
    runtime.set_physics_mode(PhysicsMode::Off);
    let mut physics = if opts.physics && !model.rigid_bodies.is_empty() {
        Some(build_bullet_world_from_pmx(model)?)
    } else {
        None
    };
    let mut curves: Vec<Curve> = (0..n + slots.len()).map(|_| Curve::default()).collect();
    let mut view = Curve::default();
    let mut camera_keys = motion.camera_frames.as_slice();
    let mut count = 0;
    for step in 0..end {
        let frame = step + 1;
        if let Some(world) = physics.as_mut() {
            runtime.evaluate_clip_frame_before_physics(&clip, step as f32);
            if step == 0 {
                world.initialize_runtime_physics_bake(&mut runtime)?;
                runtime.set_physics_mode(PhysicsMode::Live);
            } else {
                world.step_runtime_physics_with_runtime_clock_options(
                    &mut runtime,
                    1. / 30.,
                    false,
                )?;
            }
        } else {
            runtime.evaluate_clip_frame(&clip, step as f32)
        }
        let world = runtime.world_matrices();
        for (i, m) in world.iter().enumerate().take(n) {
            let id = BoneIndex(i as u32);
            let local = if let Some(p) = arena.parent_index(id) {
                world[p.as_usize()].inverse() * *m
            } else {
                *m
            };
            let (_, rot, location) = local.to_scale_rotation_translation();
            let d = up((location - Vec3::from(arena.rest_position(id))).to_array());
            // MMD is left handed Y-up. FK is a right handed Z-up rotation about the rest pivot.
            let (z, y, x) = Quat::from_xyzw(-rot.x, -rot.z, -rot.y, rot.w)
                .normalize()
                .to_euler(EulerRot::ZYX);
            let mut v = [
                d[0],
                d[1],
                d[2],
                x.to_degrees(),
                y.to_degrees(),
                z.to_degrees(),
            ];
            for a in &mut v {
                if a.abs() < 1e-6 {
                    *a = 0.;
                }
            }
            curves[i].push(frame, v, &mut count)?;
        }
        for (i, &slot) in slots.iter().enumerate() {
            let w = *runtime
                .morph_weights()
                .get(slot)
                .ok_or("PMX 表情索引不匹配")?;
            curves[n + i].push(frame, [w.clamp(0., 1.)], &mut count)?;
        }
        if let Some(c) = sample_camera(&mut camera_keys, step as u32) {
            view.push(frame, camera(c), &mut count)?
        }
    }
    let mut tracks = vec![];
    for (i, curve) in curves.into_iter().enumerate() {
        if i < n {
            curve.finish("bone", format!("mmd-{i}"), &mut tracks)
        } else {
            curve.finish("shape", format!("face-{}", slots[i - n]), &mut tracks)
        }
    }
    view.finish("camera", "view".into(), &mut tracks);
    let matches = |kind: &str| tracks.iter().filter(|v| v.kind == kind).count();
    let report = json!({"frames":end,"sourceFrames":max+1,"bones":n,"ik":arena.ik_count(),"morphs":slots.len(),
 "rigidBodies":model.rigid_bodies.len(),"joints":model.joints.len(),"physics":physics.is_some(),
 "boneTracks":matches("bone"),"shapeTracks":matches("shape"),"camera":matches("camera")>0,
 "aliasedBones":mapping.aliases,"ignoredNeutralBones":mapping.neutral,
 "unmatchedBones":mapping.missing.len(),"unmatchedBoneNames":mapping.missing.iter().take(32).collect::<Vec<_>>()});
    Ok((tracks, end.max(2), report))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keep_hold_boundary_and_short_rotation() {
        let mut curve = Curve::default();
        let mut n = 0;
        for (i, x) in [179., 179., 179., -179.].into_iter().enumerate() {
            curve.push(i + 1, [0., 0., 0., x, 0., 0.], &mut n).unwrap();
        }
        assert_eq!(n, 3);
        assert_eq!(curve.0[1].frame, 3);
        assert_eq!(curve.0[2].values[3], 181.);
    }
    #[test]
    fn baked_keys_preserve_wire_precision_hold_endpoints_and_empty_track_elision() {
        let mut curve = Curve::default();
        let mut n = 0;
        let mut tracks = vec![];
        for frame in 1..=100 {
            curve.push(frame, [0.1], &mut n).unwrap();
        }
        curve.finish("shape", "face-1".into(), &mut tracks);
        let mut neutral = Curve::default();
        neutral.push(1, [0.; 6], &mut n).unwrap();
        neutral.finish("bone", "mmd-1".into(), &mut tracks);
        assert_eq!(
            serde_json::to_value(tracks).unwrap(),
            json!([{
                "kind":"shape", "target":"face-1", "keys":[
                    {"frame":1,"interpolation":"linear","values":[0.1f32]},
                    {"frame":100,"interpolation":"linear","values":[0.1f32]}
                ]
            }])
        );
    }
    #[test]
    fn advancing_camera_matches_the_full_sampler_at_cuts_holds_and_duplicate_keys() {
        let frames: Vec<_> = [2, 2, 9, 17, 17, 26]
            .into_iter()
            .enumerate()
            .map(|(i, frame)| VmdParsedCameraFrame {
                frame,
                distance: -10. + i as f32,
                position: [i as f32, 0., 0.],
                rotation: [0., i as f32 * 0.1, 0.],
                interpolation: std::array::from_fn(|j| [13, 97, 44, 121][j % 4]),
                fov: 30 + i as u32,
                perspective: i % 2 == 0,
            })
            .collect();
        for all in [&frames[..0], &frames[..1], &frames[..]] {
            let mut keys = all;
            for frame in 0..32 {
                assert_eq!(
                    sample_camera(&mut keys, frame),
                    format::sample_vmd_camera_frames(all, frame as f32)
                );
            }
        }
    }
    #[test]
    fn camera_faces_origin_and_preserves_orthographic_flag() {
        let v = camera(format::VmdCameraState {
            distance: -10.,
            position: [0.; 3],
            rotation: [0.; 3],
            perspective: false,
            fov: 45.,
        });
        assert!((v[2] - 0.8).abs() < 1e-6);
        assert_eq!(v[7], 1.);
        assert_eq!(v[11], 1.);
    }
}
