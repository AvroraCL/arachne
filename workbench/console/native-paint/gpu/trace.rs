//! Shared native path tracer for registered model previews and frozen workbench frames.
mod atlas;
mod bvh;
mod frame;
mod hardware;
mod panorama;
mod scene;
mod sky;
mod studio;
use super::{preference, Worker};
use serde_json::{json, Value};
use std::{
    io::Write,
    path::Path,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use wgpu::{util::DeviceExt, BufferUsages as Usage};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn shader(ray: bool, world: bool, glass: bool) -> String {
    let features = format!("const HAS_WORLD:bool={world};\nconst HAS_GLASS:bool={glass};\n");
    [
        features.as_str(),
        include_str!("trace/path.wgsl"),
        include_str!("trace/panorama.wgsl"),
        include_str!("trace/texture.wgsl"),
        if ray {
            include_str!("trace/hardware.wgsl")
        } else {
            include_str!("trace/bvh.wgsl")
        },
    ]
    .concat()
}

fn render(
    gpu: &Worker,
    triangles: &[scene::Triangle],
    nodes: &[scene::Node],
    params: [u32; 4],
    studio: &studio::Studio,
    textures: &wgpu::Buffer,
    options: &frame::Options,
) -> Result<frame::Pixels> {
    let [width, height, samples, _] = params;
    let device = &gpu.device;
    let limit = device.limits().max_compute_workgroups_per_dimension;
    if width.div_ceil(8) > limit || height.div_ceil(8) > limit {
        return Err("preview dimensions exceed GPU dispatch limits".into());
    }
    // Specialize once per scene. Opaque studio frames must not pay for
    // refraction samples, panorama lookups, or extra random dimensions.
    let source = shader(
        nodes.is_empty(),
        studio.panorama[0] != 0,
        triangles.iter().any(|t| t[5][3] > 0.),
    );
    let [pipeline] = gpu
        .pipelines("Native model preview", &source, ["trace"])
        .ok_or("preview shader failed")?;
    let init = |contents: &[u8], usage| {
        device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: None,
            contents,
            usage,
        })
    };
    let data = init(bytemuck::cast_slice(triangles), Usage::STORAGE);
    let accel;
    let tlas;
    let traversal = if nodes.is_empty() {
        tlas = hardware::build(gpu, triangles)?;
        tlas.as_binding()
    } else {
        accel = init(bytemuck::cast_slice(nodes), Usage::STORAGE);
        accel.as_entire_binding()
    };
    let config = init(
        bytemuck::cast_slice(&[0u32; 12]),
        Usage::UNIFORM | Usage::COPY_DST,
    );
    let panorama = init(bytemuck::cast_slice(&studio.panorama), Usage::STORAGE);
    let rig = init(bytemuck::cast_slice(&studio.uniforms), Usage::STORAGE);
    // Keep staging + accumulation below 32 MiB irrespective of output size.
    let [left, first, right, bottom] = options.trace_window();
    let span = right - left;
    let rows = (bottom - first).min(
        (device
            .limits()
            .max_storage_buffer_binding_size
            .min(16 << 20)
            / 16)
            / span,
    );
    if rows == 0 {
        return Err("GPU cannot fit one scanline".into());
    }
    let size = u64::from(span) * u64::from(rows) * 16;
    let create = |usage| {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size,
            usage,
            mapped_at_creation: false,
        })
    };
    let output = create(Usage::STORAGE | Usage::COPY_SRC);
    let staging = create(Usage::MAP_READ | Usage::COPY_DST);
    let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout: &pipeline.get_bind_group_layout(0),
        entries: &[
            wgpu::BindGroupEntry {
                binding: 6,
                resource: panorama.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 5,
                resource: textures.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 4,
                resource: rig.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 0,
                resource: data.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: traversal,
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: output.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 3,
                resource: config.as_entire_binding(),
            },
        ],
    });
    let mut image = options.allocate(span, bottom - first);
    for top in (first..bottom).step_by(rows as usize) {
        let count = rows.min(bottom - top);
        let used = u64::from(count) * u64::from(span) * 16;
        for batch in 0..samples.div_ceil(4) {
            gpu.queue.write_buffer(
                &config,
                0,
                bytemuck::cast_slice(&[
                    width,
                    height,
                    samples,
                    params[3],
                    top,
                    count,
                    batch * 4,
                    options.transparent as u32,
                    left,
                    span,
                    0,
                    0,
                ]),
            );
            let mut encoder = device.create_command_encoder(&Default::default());
            {
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(&pipeline);
                pass.set_bind_group(0, &group, &[]);
                pass.dispatch_workgroups(span.div_ceil(8), count.div_ceil(8), 1);
            }
            if batch + 1 == samples.div_ceil(4) {
                encoder.copy_buffer_to_buffer(&output, 0, &staging, 0, used);
            }
            let index = gpu.queue.submit([encoder.finish()]);
            // Keep long previews from filling the driver queue after a device loss.
            if batch % 4 == 3 && batch + 1 < samples.div_ceil(4) {
                device.poll(wgpu::PollType::Wait {
                    submission_index: Some(index),
                    timeout: Some(Duration::from_secs(60)),
                })?;
                if gpu.failed.load(Ordering::Acquire) {
                    return Err("GPU preview failed".into());
                }
            }
        }
        let slice = staging.slice(..used);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        device.poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(60)),
        })?;
        rx.try_recv()??;
        if gpu.failed.load(Ordering::Acquire) {
            return Err("GPU preview failed".into());
        }
        let mapped = slice.get_mapped_range();
        image.append(
            studio,
            bytemuck::cast_slice(&mapped),
            samples,
            options.transparent,
        )?;
        drop(mapped);
        staging.unmap();
    }
    Ok(image)
}

pub fn native_preview(
    model: &Path,
    output: &Path,
    width: u32,
    height: u32,
    samples: u32,
    bounces: u32,
    traversal: &str,
) -> Result<Value> {
    let input = scene::archive_input(model)?;
    trace(
        model,
        output,
        [width, height, samples, bounces],
        traversal,
        &input,
        &Value::Null,
    )
}

pub fn trace_frame(mut reader: impl std::io::Read, output: &Path) -> Result<()> {
    let request: Value = serde_json::from_reader(std::io::Read::take(&mut reader, 16 << 20))?;
    let input = &request["input"];
    let files = &request["files"];
    let model = Path::new(
        files["/input/model.glb"]
            .as_str()
            .ok_or("missing registered model")?,
    );
    let settings = &input["settings"];
    let params = serde_json::from_value(json!([
        settings["width"],
        settings["height"],
        settings["samples"],
        settings["maxBounces"]
    ]))?;
    let report = trace(model, output, params, "auto", input, files)?;
    println!("{report}");
    Ok(())
}

// Driver work and independent scene preparation can overlap. Always join
// before returning (including validation errors), and keep a serial path
// when a helper thread is not available.
fn prepare_pair<A: Send, B>(
    parallel: bool,
    gpu: impl Fn() -> A + Sync,
    cpu: impl FnOnce() -> Result<B>,
) -> Result<(A, B)> {
    std::thread::scope(|scope| {
        let worker = parallel
            .then(|| std::thread::Builder::new().spawn_scoped(scope, &gpu).ok())
            .flatten();
        let scene = cpu();
        let prepared = worker.map(|job| job.join());
        let result = scene?;
        let ready = match prepared {
            Some(job) => job.map_err(|_| "GPU preparation failed")?,
            None => gpu(),
        };
        Ok((ready, result))
    })
}

fn trace(
    model: &Path,
    output: &Path,
    params: [u32; 4],
    traversal: &str,
    input: &Value,
    files: &Value,
) -> Result<Value> {
    let [width, height, samples, bounces] = params;
    if !matches!(traversal, "auto" | "bvh" | "hardware")
        || width == 0
        || height == 0
        || width > 8192
        || height > 8192
        || !(1..=4096).contains(&samples)
        || !(1..=if files.is_null() { 8 } else { 32 }).contains(&bounces)
    {
        return Err("invalid preview settings".into());
    }
    if output.try_exists()? {
        return Err("preview output already exists".into());
    }
    let start = Instant::now();
    let options = frame::Options::read(input, width, height)?;
    let requested = traversal != "bvh";
    let parallel =
        !files.is_null() && std::thread::available_parallelism().is_ok_and(|n| n.get() > 1);
    let (device, (atlas, texture_ms, mut triangles, studio)) = prepare_pair(
        parallel,
        || Worker::for_preview(preference(), requested),
        || {
            let mut atlas = atlas::Atlas::new(input, files)?;
            let texture_ms = start.elapsed().as_millis();
            let (triangles, bounds) = scene::triangles(model, input, &mut atlas)?;
            let studio = studio::Studio::new(input, bounds, width, height)?;
            Ok((atlas, texture_ms, triangles, studio))
        },
    )?;
    let params = [width, height, samples, bounces];
    let primary_rays = u64::from(width) * u64::from(height) * u64::from(samples);
    let attempt = |gpu: &Worker, triangles: &mut [scene::Triangle], ray: bool| -> Result<_> {
        // Each attempt needs buffers belonging to its own device. Never
        // reuse an upload from a failed hardware ray-query attempt.
        let (textures, nodes) = prepare_pair(
            parallel && !ray && triangles.len() >= 8192 && atlas.byte_len() >= 1024 * 1024,
            || atlas.upload(&gpu.device),
            || {
                Ok(if ray {
                    Vec::new()
                } else {
                    bvh::build(triangles, primary_rays, studio.pinhole())
                })
            },
        )?;
        let textures = textures?;
        let ready = start.elapsed().as_millis();
        Ok((
            render(gpu, triangles, &nodes, params, &studio, &textures, &options)?,
            ready,
            format!("{:?}", gpu.info.backend),
            if ray { "hardware" } else { "bvh" },
        ))
    };
    let mut retry = requested;
    let first = device
        .ok_or("native GPU unavailable".into())
        .and_then(|gpu| {
            let ray = gpu
                .device
                .features()
                .contains(wgpu::Features::EXPERIMENTAL_RAY_QUERY);
            retry = ray;
            if !ray && traversal == "hardware" {
                return Err("hardware ray queries unavailable on this GPU backend".into());
            }
            attempt(&gpu, &mut triangles, ray)
        });
    let (rgb, ready, backend, used) = match first {
        Err(err) if traversal == "auto" && retry => {
            eprintln!("{err}, retrying preview with compute BVH");
            let gpu = Worker::new(preference()).ok_or("native GPU unavailable")?;
            attempt(&gpu, &mut triangles, false)?
        }
        other => other?,
    };
    let rendered = start.elapsed().as_millis();
    options.save(rgb, &studio, output)?;
    Ok(
        json!({"oidn":options.oidn,"textureMs":texture_ms,"canvasMaps":atlas.canvas_maps,"maps":atlas.count(),"atlasBytes":atlas.byte_len(),"camera":studio.view,"backend":backend,"traversal":used,"triangles":triangles.len(),"samples":samples,"setupMs":ready,"renderMs":rendered-ready,"totalMs":start.elapsed().as_millis(),"preview":output,"scope":if files.is_null(){"registration-only"}else{"project"}}),
    )
}

#[test]
fn validates_shader() {
    use wgpu::naga::{front::wgsl, valid::*};
    for ray in [false, true] {
        for (world, glass) in [(false, false), (true, false), (false, true), (true, true)] {
            let module = wgsl::parse_str(&shader(ray, world, glass)).unwrap();
            Validator::new(ValidationFlags::all(), Capabilities::all())
                .validate(&module)
                .unwrap();
        }
    }
}

#[test]
fn preparation_joins_on_success_and_on_invalid_scenes() {
    use std::sync::atomic::AtomicUsize;
    for parallel in [false, true] {
        let calls = AtomicUsize::new(0);
        let job = || calls.fetch_add(1, Ordering::Relaxed);
        assert_eq!(prepare_pair(parallel, job, || Ok(42)).unwrap(), (0, 42));
        let invalid = || -> Result<()> { Err("invalid model".into()) };
        let err = prepare_pair(parallel, job, invalid).unwrap_err();
        assert_eq!(err.to_string(), "invalid model");
        let count = calls.load(Ordering::Relaxed);
        // With no helper the rejected model never needs a device.
        assert!(count == 1 || (parallel && count == 2));
    }
}

#[test]
fn m01_bvh_covers_the_registration_once() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../examples/m01/M-01.arcd");
    let (mut triangles, _) = scene::triangles(
        &path,
        &Value::Null,
        &mut atlas::Atlas::new(&Value::Null, &Value::Null).unwrap(),
    )
    .unwrap();
    assert_eq!(triangles.len(), 88736);
    let mut preview = triangles.clone();
    let baseline = bvh::build(&mut preview, 1, None);
    assert_tree(&preview, &baseline);
    let nodes = bvh::build(&mut triangles, u64::MAX, Some([1., 2., -3.]));
    assert_tree(&triangles, &nodes);
    // Each optimized triangle retains its exact original tie priority, UVs,
    // material and normal, even when the new split changes all the leaves.
    let mut seen = vec![false; preview.len()];
    for mut tri in triangles {
        let rank = tri[8][2] as usize;
        assert!(!std::mem::replace(&mut seen[rank], true));
        tri[8][2] = 0.;
        assert_eq!(tri, preview[rank]);
    }
    assert!(seen.iter().all(|&b| b));
}

#[cfg(test)]
fn assert_tree(triangles: &[scene::Triangle], nodes: &[scene::Node]) {
    assert_eq!(nodes[0][0][3] as usize, nodes.len());
    let mut next = 0;
    for (i, [lo, hi]) in nodes.iter().enumerate() {
        if lo[3] > 0. {
            let end = lo[3] as usize;
            assert!(end > i + 1 && end <= nodes.len());
            for child in &nodes[i + 1..end] {
                for j in 0..3 {
                    assert!(lo[j] <= child[0][j] && hi[j] >= child[1][j]);
                }
            }
        } else {
            assert_eq!(hi[3] as usize, next + 1);
            let count = (-lo[3]) as usize;
            assert!((1..=4).contains(&count));
            for tri in &triangles[next..next + count] {
                for v in &tri[..3] {
                    for j in 0..3 {
                        assert!(lo[j] <= v[j] && v[j] <= hi[j]);
                    }
                }
            }
            next += count;
        }
    }
    assert_eq!(next, triangles.len());
}
