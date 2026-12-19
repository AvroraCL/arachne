//! One process per export. Frames are serialized on stdin, so GPU history
//! cannot leak between documents or survive a disconnected workbench.
use std::ffi::c_void;
use std::io::{self, Read, Write};

#[link(name = "arachne_metalfx", kind = "static")]
#[link(name = "Metal", kind = "framework")]
#[link(name = "Foundation", kind = "framework")]
#[link(name = "objc")]
extern "C" {
    fn fx_create(w: u32, h: u32, ow: u32, oh: u32) -> *mut c_void;
    fn fx_frame(
        handle: *mut c_void,
        rgba: *const f32,
        guide: *const f32,
        jitter_x: f32,
        jitter_y: f32,
        reset: bool,
        output: *mut u8,
    ) -> bool;
    fn fx_close(handle: *mut c_void);
}

struct Session(*mut c_void);
impl Drop for Session {
    fn drop(&mut self) {
        // SAFETY: the handle is exclusively owned for the stream lifetime.
        unsafe {
            fx_close(self.0);
        }
    }
}

fn read_floats(reader: &mut impl Read, dst: &mut [f32]) -> io::Result<()> {
    // SAFETY: f32 admits all bit patterns and the byte slice borrows dst exclusively.
    let bytes = unsafe {
        std::slice::from_raw_parts_mut(dst.as_mut_ptr().cast(), std::mem::size_of_val(dst))
    };
    reader.read_exact(bytes)
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut dimensions = [0u8; 8];
    input.read_exact(&mut dimensions)?;
    let [w, h, ow, oh] = std::array::from_fn(|i| {
        u16::from_le_bytes([dimensions[2 * i], dimensions[2 * i + 1]]) as u32
    });
    if !(16..=8192).contains(&ow)
        || !(16..=8192).contains(&oh)
        || ow * oh > 8_388_608
        || w != ow * 2 / 3
        || h != oh * 2 / 3
    {
        return Err("MetalFX 尺寸无效".into());
    }
    // SAFETY: checked dimensions determine all input/output slice lengths below.
    let session = Session(unsafe { fx_create(w, h, ow, oh) });
    if session.0.is_null() {
        return Err("此设备无法启动 MetalFX，请选择均衡模式".into());
    }
    let mut color = vec![0f32; (w * h * 4) as usize];
    let mut guide = vec![0f32; color.len()];
    let mut result = vec![0u8; (ow * oh * 8) as usize];
    // Match the tracer's paired log depth codes. A smooth reversed depth
    // mapping keeps distant geometry distinct without a dynamic clip range.
    let depth: [f32; 4096] = std::array::from_fn(|i| {
        if i == 0 {
            0.
        } else {
            1. / (1. + ((i as f32 - 2048.) / 96.).exp2())
        }
    });
    let mut first = true;
    loop {
        let mut flag = [0];
        if input.read(&mut flag)? == 0 {
            break;
        }
        let mut jitter = [0f32; 2];
        read_floats(&mut input, &mut jitter)?;
        if !jitter.iter().all(|v| v.abs() <= 0.5) {
            return Err("MetalFX 采样偏移无效".into());
        }
        read_floats(&mut input, &mut color)?;
        read_floats(&mut input, &mut guide)?;
        for v in guide.chunks_exact_mut(4) {
            let code = v[2].abs() as usize & 4095;
            v[3] = if v[2] < 0. {
                0.85
            } else if code == 0 {
                1.
            } else {
                0.
            };
            v[2] = depth[code];
            if !v[0].is_finite() || !v[1].is_finite() {
                v[0] = 0.;
                v[1] = 0.;
                v[3] = 1.;
            }
        }
        // SAFETY: fx_frame reads two w*h RGBA32F images synchronously, and
        // returns exactly ow*oh RGBA16F bytes before any buffer can move.
        if !unsafe {
            fx_frame(
                session.0,
                color.as_ptr(),
                guide.as_ptr(),
                jitter[0],
                jitter[1],
                first || flag[0] != 0,
                result.as_mut_ptr(),
            )
        } {
            return Err("MetalFX 重建失败，请选择均衡模式".into());
        }
        output.write_all(&result)?;
        output.flush()?;
        first = false;
    }
    Ok(())
}
