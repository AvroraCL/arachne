//! A single upload for the UV atlas, streamed visibility grids and one
//! readback. Any failure discards the entire partial accumulation.
use super::*;
use wgpu::util::{BufferInitDescriptor, DeviceExt};
const SOURCE: &str = include_str!("bake.wgsl");
const LIMIT: usize = 64 << 20;
#[derive(Clone, Copy)]
pub(crate) enum Kind {
    Sky,
    Surface,
    Brush(usize),
}
pub(crate) fn enabled(n: usize, expensive: bool) -> bool {
    (65536..=4194304).contains(&n)
        && !backends(preference()).is_empty()
        && (preference() != "auto" || expensive || WORKER.get().is_some())
}
pub(crate) fn compute(
    kind: Kind,
    samples: &[[u32; 4]],
    grids: impl Iterator<Item = (Vec<f32>, Vec<u32>)>,
) -> Option<Vec<u32>> {
    let n = match kind {
        Kind::Brush(area) => area,
        _ => samples.len(),
    };
    if !enabled(n, true) {
        return None;
    }
    let mut guard = WORKER
        .get_or_init(|| Mutex::new(Worker::new(preference())))
        .lock()
        .ok()?;
    let gpu = guard.as_mut()?;
    if gpu.failed.load(Ordering::Acquire) {
        return None;
    }
    let device = &gpu.device;
    let (slot, entry, source) = match kind {
        Kind::Sky => (0, "sky", SOURCE),
        Kind::Surface => (1, "surface", SOURCE),
        Kind::Brush(_) => (2, "brush", include_str!("brush.wgsl")),
    };
    let pipeline = gpu.bakes[slot].get_or_insert_with(|| {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some(entry),
            source: wgpu::ShaderSource::Wgsl(source.into()),
        });
        device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some(entry),
            layout: None,
            module: &module,
            entry_point: Some(entry),
            compilation_options: Default::default(),
            cache: None,
        })
    });
    if gpu.failed.load(Ordering::Acquire) {
        return None;
    }
    let layout = pipeline.get_bind_group_layout(0);
    let upload = |contents: &[u8]| {
        device.create_buffer_init(&BufferInitDescriptor {
            label: None,
            contents,
            usage: Usage::STORAGE,
        })
    };
    let alloc = |usage| {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: (4 * n) as u64,
            usage,
            mapped_at_creation: false,
        })
    };
    let input = upload(bytemuck::cast_slice(samples));
    let output = alloc(Usage::STORAGE | Usage::COPY_SRC);
    let staging = alloc(Usage::MAP_READ | Usage::COPY_DST);
    let mut pending = 0;
    for (values, indices) in grids {
        if values.is_empty() || indices.is_empty() || values.len().max(indices.len()) > LIMIT / 4 {
            return None;
        }
        let data = upload(bytemuck::cast_slice(&values));
        let ids = upload(bytemuck::cast_slice(&indices));
        let buffers = [&input, &data, &ids, &output];
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &layout,
            entries: &[0, 1, 2, 3].map(|binding| wgpu::BindGroupEntry {
                binding,
                resource: buffers[binding as usize].as_entire_binding(),
            }),
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_compute_pass(&Default::default());
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(n.div_ceil(128) as u32, 1, 1);
        }
        let index = gpu.queue.submit([encoder.finish()]);
        pending += 1;
        // Cap in-flight grid storage even on slow integrated devices.
        if pending == 3 {
            device
                .poll(wgpu::PollType::Wait {
                    submission_index: Some(index),
                    timeout: Some(Duration::from_secs(10)),
                })
                .ok()?;
            pending = 0;
        }
        if gpu.failed.load(Ordering::Acquire) {
            return None;
        }
    }
    let mut encoder = device.create_command_encoder(&Default::default());
    encoder.copy_buffer_to_buffer(&output, 0, &staging, 0, (4 * n) as u64);
    let index = gpu.queue.submit([encoder.finish()]);
    let slice = staging.slice(..);
    let (tx, rx) = std::sync::mpsc::channel();
    slice.map_async(wgpu::MapMode::Read, move |r| {
        let _ = tx.send(r);
    });
    device
        .poll(wgpu::PollType::Wait {
            submission_index: Some(index),
            timeout: Some(Duration::from_secs(15)),
        })
        .ok()?;
    rx.try_recv().ok()?.ok()?;
    if gpu.failed.load(Ordering::Acquire) {
        return None;
    }
    let result = bytemuck::cast_slice(&slice.get_mapped_range()).to_vec();
    staging.unmap();
    if tracing() {
        eprintln!("Arachne GPU: {entry}, {n} receivers");
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn small_batches_do_not_allocate_a_device() {
        assert!(!enabled(65535, true));
        assert!(!enabled(4194305, true));
    }

    #[test]
    #[ignore = "requires a hardware compute adapter"]
    fn gpu_bake_signed_edges_and_normal() {
        let samples = vec![[0u32; 4]; 65539];
        let face = vec![
            0., 0., 0., 1., 0., 0., 0., 1., 0., 90., 0., -45., 0., 0., 1.,
        ];
        let result = compute(
            Kind::Surface,
            &samples,
            std::iter::once((face, vec![0.01f32.to_bits()])),
        )
        .unwrap();
        assert!(result
            .iter()
            .all(|n| n.to_le_bytes() == [191, 128, 128, 255]));
    }
}
