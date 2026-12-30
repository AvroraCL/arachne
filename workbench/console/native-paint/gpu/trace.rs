//! Independent GLB studio preview. Project material stacks and animation stay
//! on the existing renderer until they can be reproduced here.
mod scene;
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

fn shader() -> String {
    [
        include_str!("trace/path.wgsl"),
        include_str!("trace/bvh.wgsl"),
    ]
    .concat()
}

fn render(
    gpu: &Worker,
    triangles: &[scene::Triangle],
    nodes: &[scene::Node],
    params: [u32; 4],
) -> Result<Vec<u8>> {
    let [width, height, samples, _] = params;
    let device = &gpu.device;
    let [pipeline] = gpu
        .pipelines("Native model preview", &shader(), ["trace"])
        .ok_or("preview shader failed")?;
    let init = |contents: &[u8], usage| {
        device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: None,
            contents,
            usage,
        })
    };
    let data = init(bytemuck::cast_slice(triangles), Usage::STORAGE);
    let accel = init(bytemuck::cast_slice(nodes), Usage::STORAGE);
    let config = init(bytemuck::cast_slice(&params), Usage::UNIFORM);
    let size = u64::from(width) * u64::from(height) * 16;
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
        entries: &[0, 1, 2, 3].map(|binding| wgpu::BindGroupEntry {
            binding,
            resource: [&data, &accel, &output, &config][binding as usize].as_entire_binding(),
        }),
    });
    for batch in 0..samples.div_ceil(4) {
        let mut encoder = device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_compute_pass(&Default::default());
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(width.div_ceil(8), height.div_ceil(8), 1);
        }
        if batch + 1 == samples.div_ceil(4) {
            encoder.copy_buffer_to_buffer(&output, 0, &staging, 0, size);
        }
        gpu.queue.submit([encoder.finish()]);
    }
    let slice = staging.slice(..);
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
    let mut rgb = Vec::with_capacity(size as usize / 16 * 3);
    for px in bytemuck::cast_slice::<_, [f32; 4]>(&mapped) {
        if px[3] != samples as f32 {
            return Err("incomplete sample pass".into());
        }
        for c in &px[..3] {
            let x = (c / px[3]).clamp(0., 1.);
            let y = if x <= 0.0031308 {
                12.92 * x
            } else {
                1.055 * x.powf(1. / 2.4) - 0.055
            };
            rgb.push((y * 255.).round() as u8);
        }
    }
    Ok(rgb)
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
    if !matches!(traversal, "auto" | "bvh")
        || width == 0
        || height == 0
        || u64::from(width) * u64::from(height) > 8_388_608
        || !(1..=256).contains(&samples)
        || !(1..=8).contains(&bounces)
    {
        return Err("invalid preview settings".into());
    }
    let start = Instant::now();
    let mut triangles = scene::triangles(model)?;
    let mut nodes = Vec::new();
    scene::build(&mut triangles, 0, &mut nodes);
    let gpu = Worker::new(preference()).ok_or("native GPU unavailable")?;
    let ready = start.elapsed().as_millis();
    let rgb = render(&gpu, &triangles, &nodes, [width, height, samples, bounces])?;
    let rendered = start.elapsed().as_millis();
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.write_header()?.write_image_data(&rgb)?;
    std::fs::File::create_new(output)?.write_all(&bytes)?;
    Ok(
        json!({"backend":format!("{:?}",gpu.info.backend),"traversal":"bvh","triangles":triangles.len(),"samples":samples,"setupMs":ready,"renderMs":rendered-ready,"totalMs":start.elapsed().as_millis(),"preview":output,"scope":"registration-only"}),
    )
}

#[test]
fn validates_shader() {
    use wgpu::naga::{front::wgsl, valid::*};
    let module = wgsl::parse_str(&shader()).unwrap();
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap();
}
