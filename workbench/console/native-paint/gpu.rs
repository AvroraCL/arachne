//! Process-local compute worker for material, brush and mesh atlas passes.
//! Keep the same backend for every band. Commit only a completed readback.
pub(crate) mod bake;
mod cache;
pub(crate) mod trace;
use futures_executor::block_on;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
use wgpu::{Backends, Buffer, BufferUsages as Usage, Device};

const SHADER: &str = include_str!("gpu/compose.wgsl");
const MASK: &str = r#"
alias Pixel = f32;
alias Bits = u32;
fn first(v: Bits) -> u32 {return v;}
fn blend(a:f32, b:f32) -> f32 {
    var v = b;
    switch p.mode {
        case 1u: {v = a*b;}
        case 2u: {v = min(a+b,1.0);}
        case 3u: {v = max(a-b,0.0);}
        case 4u: {v = max(a,b);}
        case 5u: {v = min(a,b);}
        default: {}
    }
    return a*(1.0-p.opacity)+v*p.opacity;
}
"#;
const RGBA: &str = r#"
alias Pixel = vec4<f32>;
alias Bits = vec4<u32>;
fn first(v: Bits) -> u32 {return v.x;}
fn blend(a:Pixel, b:Pixel) -> Pixel {
    let c = a+(b-a)*p.opacity;
    return min(c,c.wwww);
}
"#;
const MAX_BYTES: usize = 32 << 20;
static WORKER: OnceLock<Mutex<Option<Worker>>> = OnceLock::new();
static PREFERENCE: OnceLock<String> = OnceLock::new();

pub fn configure(studio: &serde_json::Value) {
    if let Some(value) = studio["gpuBackend"].as_str() {
        let _ = PREFERENCE.set(value.to_owned());
    }
}
fn preference() -> &'static str {
    static MODE: OnceLock<String> = OnceLock::new();
    MODE.get_or_init(|| {
        std::env::var("ARACHNE_GPU_BACKEND")
            .ok()
            .or_else(|| PREFERENCE.get().cloned())
            .unwrap_or_else(|| "auto".into())
    })
}
fn backends(mode: &str) -> Backends {
    match mode {
        "cpu" | "default" => Backends::empty(),
        "vulkan" if !cfg!(target_os = "macos") => Backends::VULKAN,
        "dx12" if cfg!(windows) => Backends::DX12,
        "metal" if cfg!(target_os = "macos") => Backends::METAL,
        "auto" if cfg!(target_os = "macos") => Backends::METAL,
        "auto" if cfg!(windows) => Backends::VULKAN | Backends::DX12,
        "auto" => Backends::VULKAN,
        _ => Backends::empty(),
    }
}
pub(crate) struct Effect {
    pub radius: usize,
    pub opacity: f32,
    pub mode: u8,
}
struct Worker {
    bakes: [Option<wgpu::ComputePipeline>; 4],
    device: Device,
    queue: wgpu::Queue,
    info: wgpu::AdapterInfo,
    passes: [Option<[wgpu::ComputePipeline; 2]>; 2],
    failed: Arc<AtomicBool>,
    buffers: Option<Buffers>,
}
struct Buffers {
    layer: Buffer,
    scratch: Buffer,
    result: Buffer,
}

impl Worker {
    fn new(mode: &str) -> Option<Self> {
        Self::for_preview(mode, false)
    }
    fn for_preview(mode: &str, ray_query: bool) -> Option<Self> {
        let backends = backends(mode);
        if backends.is_empty() {
            return None;
        }
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends,
            ..Default::default()
        });
        let adapter = block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            ..Default::default()
        }))
        .ok()?;
        let info = adapter.get_info();
        eprintln!("M-01 diagnostic: {info:?}");
        if info.device_type == wgpu::DeviceType::Cpu && std::env::var("M01_TEST_CPU_VK").as_deref()!=Ok("1") {
            return None;
        }
        let mut descriptor = wgpu::DeviceDescriptor {
            required_features: adapter.features() & wgpu::Features::PIPELINE_CACHE,
            ..Default::default()
        };
        if ray_query && adapter.features().contains(wgpu::Features::EXPERIMENTAL_RAY_QUERY) {
            // Opt in only for our built-in preview shader on a supporting driver.
            // No plugin or untrusted input supplies WGSL or acceleration structures.
            descriptor.experimental_features = unsafe { wgpu::ExperimentalFeatures::enabled() };
            descriptor.required_features |= wgpu::Features::EXPERIMENTAL_RAY_QUERY;
            descriptor.required_limits = descriptor.required_limits
                .using_acceleration_structure_values(adapter.limits());
        }
        let (device, queue) = block_on(adapter.request_device(&descriptor))
        .ok()?;
        let failed = Arc::new(AtomicBool::new(false));
        let flag = failed.clone();
        device.set_device_lost_callback(move |_, _| flag.store(true, Ordering::Release));
        let flag = failed.clone();
        device.on_uncaptured_error(Arc::new(move |error| {
            if !flag.swap(true, Ordering::AcqRel) {
                eprintln!("Arachne GPU: {error}, using CPU");
            }
        }));
        Some(Self {
            bakes: [None, None, None, None],
            device,
            queue,
            info,
            passes: [None, None],
            failed,
            buffers: None,
        })
    }

    // Compile only the requested family. In particular a mesh bake should
    // not compile either of the material blur pipelines. Include the entry
    // points since sky and surface share a WGSL module but not a cache.
    fn pipelines<const N: usize>(
        &self,
        label: &str,
        source: &str,
        entries: [&str; N],
    ) -> Option<[wgpu::ComputePipeline; N]> {
        let device = &self.device;
        let path = device
            .features()
            .contains(wgpu::Features::PIPELINE_CACHE)
            .then(|| cache::path(&self.info, &format!("{}\n{source}", entries.join(","))))
            .flatten();
        let previous = path.as_deref().and_then(cache::read);
        // SAFETY: only reload this user's wgpu get_data() output for the
        // same device, driver, wgpu version and shader. Reject torn writes.
        let cache = path.as_ref().map(|_| unsafe {
            device.create_pipeline_cache(&wgpu::PipelineCacheDescriptor {
                label: None,
                data: previous.as_deref(),
                fallback: true,
            })
        });
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some(label),
            source: wgpu::ShaderSource::Wgsl(source.into()),
        });
        let pipelines = entries.map(|entry| {
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: None,
                module: &module,
                entry_point: Some(entry),
                compilation_options: Default::default(),
                cache: cache.as_ref(),
            })
        });
        if self.failed.load(Ordering::Acquire) {
            return None;
        }
        if let (Some(path), Some(data)) = (path, cache.and_then(|c| c.get_data())) {
            if previous.as_ref() != Some(&data) {
                let _ = cache::save(&path, &data);
            }
        }
        if tracing() {
            eprintln!(
                "Arachne GPU: {:?} {} {label}, pipeline cache input {} bytes",
                self.info.backend,
                self.info.name,
                previous.map_or(0, |b| b.len())
            );
        }
        Some(pipelines)
    }

    fn run(
        &mut self,
        values: &mut [f32],
        width: usize,
        channels: usize,
        effects: &[Effect],
    ) -> Option<()> {
        use wgpu::util::DeviceExt;
        let slot = usize::from(channels == 4);
        if self.passes[slot].is_none() {
            let shader = format!("{}\n{SHADER}", [MASK, RGBA][slot]);
            self.passes[slot] =
                Some(self.pipelines("Material composite", &shader, ["horizontal", "vertical"])?);
        }
        let passes = self.passes[slot].as_ref()?;
        let device = &self.device;
        let height = values.len() / channels / width;
        let bytes = std::mem::size_of_val(values) as u64;
        if self.buffers.as_ref().is_none_or(|b| b.layer.size() < bytes) {
            self.buffers = None;
            let make = |usage| {
                device.create_buffer(&wgpu::BufferDescriptor {
                    label: None,
                    size: bytes,
                    usage,
                    mapped_at_creation: false,
                })
            };
            self.buffers = Some(Buffers {
                layer: make(Usage::STORAGE | Usage::COPY_SRC | Usage::COPY_DST),
                scratch: make(Usage::STORAGE),
                result: make(Usage::MAP_READ | Usage::COPY_DST),
            });
        }
        if self.failed.load(Ordering::Acquire) {
            return None;
        }
        let b = self.buffers.as_ref()?;
        self.queue
            .write_buffer(&b.layer, 0, bytemuck::cast_slice(values));
        let mut encoder = device.create_command_encoder(&Default::default());
        for effect in effects {
            let params = [
                width as u32,
                height as u32,
                channels as u32,
                effect.radius as u32,
                effect.opacity.to_bits(),
                u32::from(effect.mode),
                0,
                0,
            ];
            let uniform = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: None,
                contents: bytemuck::cast_slice(&params),
                usage: Usage::UNIFORM,
            });
            for pipeline in passes {
                let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: None,
                    layout: &pipeline.get_bind_group_layout(0),
                    entries: &[(0, &b.layer), (1, &b.scratch), (2, &uniform)].map(
                        |(binding, buffer)| wgpu::BindGroupEntry {
                            binding,
                            resource: buffer.as_entire_binding(),
                        },
                    ),
                });
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, &group, &[]);
                pass.dispatch_workgroups(width.div_ceil(16) as u32, height.div_ceil(8) as u32, 1);
            }
        }
        encoder.copy_buffer_to_buffer(&b.layer, 0, &b.result, 0, bytes);
        let index = self.queue.submit([encoder.finish()]);
        if self.failed.load(Ordering::Acquire) {
            return None;
        }
        let slice = b.result.slice(..bytes);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        device
            .poll(wgpu::PollType::Wait {
                submission_index: Some(index),
                timeout: Some(Duration::from_secs(5)),
            })
            .ok()?;
        rx.try_recv().ok()?.ok()?;
        if self.failed.load(Ordering::Acquire) {
            return None;
        }
        bytemuck::cast_slice_mut(values).copy_from_slice(&slice.get_mapped_range());
        b.result.unmap();
        if tracing() {
            eprintln!(
                "Arachne GPU: {width}x{height}x{channels}, {} effects",
                effects.len()
            );
        }
        Some(())
    }
}
fn tracing() -> bool {
    static TRACE: OnceLock<bool> = OnceLock::new();
    *TRACE.get_or_init(|| std::env::var("ARACHNE_GPU_TRACE").as_deref() == Ok("1"))
}
// On ordinary tiles the two transfers cost more than the CPU sliding
// window. Keep small, single-pass and wide-color work on CPU in auto mode.
pub(crate) fn prefer(count: usize, channels: usize, effects: usize) -> bool {
    eligible(count, channels)
        && (preference() != "auto" || (channels == 1 && count >= 524288 && effects >= 3))
}
pub(crate) fn eligible(count: usize, channels: usize) -> bool {
    count >= 65536
        && matches!(channels, 1 | 4)
        && count <= MAX_BYTES / 4 / channels
        && !backends(preference()).is_empty()
}
pub(crate) fn compose(
    values: &mut [f32],
    width: usize,
    channels: usize,
    effects: &[Effect],
) -> bool {
    if !matches!(channels, 1 | 4)
        || !(1..=32768).contains(&width)
        || values.len() % (width * channels) != 0
        || values.len() / width / channels > 32768
        || !eligible(values.len() / channels, channels)
        || effects.is_empty()
        || effects.len() > 32
        || effects
            .iter()
            .any(|e| e.radius > 96 || e.mode > 5 || !(0.0..=1.0).contains(&e.opacity))
    {
        return false;
    }
    let Ok(mut worker) = WORKER
        .get_or_init(|| Mutex::new(Worker::new(preference())))
        .lock()
    else {
        return false;
    };
    let Some(gpu) = worker.as_mut() else {
        return false;
    };
    if !gpu.failed.load(Ordering::Acquire) && gpu.run(values, width, channels, effects).is_some() {
        return true;
    }
    *worker = None;
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unsupported_modes_and_small_tiles_stay_on_cpu() {
        for mode in ["cpu", "default", "unknown"] {
            assert!(backends(mode).is_empty());
        }
        assert!(!eligible(63 * 1024, 1));
        assert!(!eligible(8192 * 8192, 4));
        assert!(!eligible(65536, 3));
        assert!(!backends("auto").is_empty());
        let mut values = vec![0.25; 65536];
        assert!(!compose(
            &mut values,
            257,
            1,
            &[Effect {
                radius: 2,
                opacity: 1.,
                mode: 0
            }]
        ));
        assert!(values.iter().all(|v| *v == 0.25));
    }
    #[test]
    #[ignore = "requires a physical GPU"]
    fn device_smoke() {
        let mut worker = Worker::new(preference()).expect("no hardware GPU");
        let mut pixels = vec![0.25; 257 * 256];
        pixels[3] = f32::NAN;
        pixels[4] = 1.;
        worker
            .run(
                &mut pixels,
                257,
                1,
                &[Effect {
                    radius: 2,
                    opacity: 1.,
                    mode: 0,
                }],
            )
            .unwrap();
        assert!(pixels[3].is_nan());
        assert_eq!(pixels[2], 0.25);
        assert!((pixels[4] - 1. / 3.).abs() < 1e-6);
    }
}
