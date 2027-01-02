//! Assemble only display bytes for ordinary renders. Retain linear radiance for
//! EXR, transparent coverage, high depth or the full-frame denoiser.
use super::{studio::Studio, Path, Result, Value};
use crate::{exr_scanlines, render_exr_spaces};
use std::{
    fs::File,
    io::{BufWriter, Write},
};

pub(super) struct Options {
    pub transparent: bool,
    pub oidn: bool,
    exr: bool,
    depth: u8,
    space: String,
    size: [u32; 2],
    region: Option<([u32; 4], bool)>,
}
pub(super) enum Pixels {
    Display(Vec<[u8; 4]>),
    Linear(Vec<[f32; 4]>),
}

impl Pixels {
    pub fn append(
        &mut self,
        studio: &Studio,
        pixels: &[[f32; 4]],
        samples: u32,
        transparent: bool,
    ) -> Result<()> {
        match self {
            Self::Display(v) => v.extend(studio.display_frame(pixels, samples)?),
            Self::Linear(v) => {
                for &[r, g, b, n] in pixels {
                    if ![r, g, b, n].iter().all(|v| v.is_finite())
                        || n < 0.
                        || n > samples as f32
                        || (!transparent && n != samples as f32)
                    {
                        return Err("incomplete sample pass".into());
                    }
                    let d = n.max(1.);
                    v.push([r / d, g / d, b / d, n / samples as f32]);
                }
            }
        }
        Ok(())
    }
}
impl Options {
    pub fn read(input: &Value, width: u32, height: u32) -> Result<Self> {
        let s = &input["settings"];
        let exr = s["fileFormat"] == "OPEN_EXR";
        let depth = serde_json::from_value::<Option<u8>>(s["bitDepth"].clone())?
            .unwrap_or(if exr { 16 } else { 8 });
        if !(if exr { [16, 32] } else { [8, 16] }).contains(&depth) {
            return Err("invalid bit depth".into());
        }
        let size = [width, height];
        let region = if input["region"].is_null() {
            None
        } else {
            let r = &input["region"];
            let p: [u32; 4] = serde_json::from_value(r["pixels"].clone())?;
            if p[0] >= p[2]
                || p[1] >= p[3]
                || p[2] > width
                || p[3] > height
                || r["frame"] != serde_json::json!(size)
            {
                return Err("invalid render region".into());
            }
            Some((p, r["crop"] == true))
        };
        Ok(Self {
            transparent: s["transparent"] == true,
            oidn: s["oidn"] == true,
            exr,
            depth,
            space: s["exrSpace"]
                .as_str()
                .unwrap_or(render_exr_spaces::DEFAULT_EXR)
                .to_owned(),
            size,
            region,
        })
    }
    // Denoising needs the full neighborhood to match a full-frame result.
    pub fn trace_window(&self) -> [u32; 4] {
        match self.region {
            Some((rect, true)) if !self.oidn => rect,
            _ => [0, 0, self.size[0], self.size[1]],
        }
    }
    pub fn allocate(&self, w: u32, h: u32) -> Pixels {
        let n = (w * h) as usize;
        if self.oidn || self.exr || self.transparent || self.depth > 8 || self.region.is_some() {
            Pixels::Linear(Vec::with_capacity(n))
        } else {
            Pixels::Display(Vec::with_capacity(n))
        }
    }
    pub fn save(&self, image: Pixels, studio: &Studio, output: &Path) -> Result<()> {
        let [mut width, mut height] = self.size;
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        if let Pixels::Display(v) = &image {
            encoder.set_color(png::ColorType::Rgba);
            encoder
                .write_header()?
                .write_image_data(bytemuck::cast_slice(v))?;
        } else if let Pixels::Linear(mut v) = image {
            if self.oidn {
                let source = v.as_ptr() as usize;
                let owned = crate::oidn::denoise(
                    bytemuck::cast_slice_mut(&mut v),
                    width as usize,
                    height as usize,
                    false,
                    |data| (data.as_ptr() as usize != source).then(|| data.to_vec()),
                )?;
                if let Some(data) = owned {
                    bytemuck::cast_slice_mut(&mut v).copy_from_slice(&data);
                }
            }
            if let Some(([x, y, r, b], crop)) = self.region {
                if crop {
                    if self.oidn {
                        for j in 0..b - y {
                            let start = ((y + j) * width + x) as usize;
                            v.copy_within(start..start + (r - x) as usize, (j * (r - x)) as usize);
                        }
                    }
                    width = r - x;
                    height = b - y;
                    v.truncate((width * height) as usize);
                } else {
                    for (i, p) in v.iter_mut().enumerate() {
                        if !(x..r).contains(&(i as u32 % width))
                            || !(y..b).contains(&(i as u32 / width))
                        {
                            *p = [0.; 4];
                        }
                    }
                }
            }
            if self.exr {
                self.write_exr(&v, width, height, &output.with_extension("exr"))?;
            }
            let deep = !self.exr && self.depth == 16;
            let mut raw = Vec::with_capacity(v.len() * if deep { 8 } else { 4 });
            for [r, g, b, a] in v {
                let rgb = if a > 0. {
                    studio.tone(&[r, g, b, 1.])
                } else {
                    [0.; 3]
                };
                // The zero coverage sentinel keeps margins black even with
                // elevated display blacks. Only transparent exports expose it.
                let alpha = if self.transparent { a } else { 1. };
                for channel in rgb.into_iter().chain([alpha]) {
                    if deep {
                        raw.extend_from_slice(&((channel * 65535.).round() as u16).to_be_bytes())
                    } else {
                        raw.push((channel * 255.).round() as u8);
                    }
                }
            }
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            if deep {
                encoder.set_depth(png::BitDepth::Sixteen);
            }
            encoder.write_header()?.write_image_data(&raw)?;
        }
        File::create_new(output)?.write_all(&bytes)?;
        Ok(())
    }
    fn write_exr(&self, pixels: &[[f32; 4]], w: u32, h: u32, path: &Path) -> Result<()> {
        let space = render_exr_spaces::exr_space(&self.space).ok_or("unknown EXR space")?;
        let half = self.depth == 16;
        let mut data = [0; 1024];
        let used = exr_scanlines::image_header(
            &mut data,
            w,
            h,
            half,
            &space.primaries.map(|v| v as f32),
            self.space.as_bytes(),
            0,
        )
        .used;
        let mut out = BufWriter::new(File::create_new(path)?);
        out.write_all(&data[..used])?;
        let stride = w * if half { 8 } else { 16 };
        let first = used as u64 + 8 * h as u64;
        for row in 0..h {
            out.write_all(&(first + u64::from(row) * u64::from(stride + 8)).to_le_bytes())?;
        }
        let mut row = vec![0; stride as usize];
        for (y, src) in pixels.chunks_exact(w as usize).enumerate() {
            out.write_all(&(y as u32).to_le_bytes())?;
            out.write_all(&stride.to_le_bytes())?;
            if half {
                exr_scanlines::pack_row(
                    &mut row,
                    src,
                    0,
                    space.matrix.as_ref(),
                    self.transparent,
                    |v| exr_scanlines::half_bits(v).to_le_bytes(),
                );
            } else {
                exr_scanlines::pack_row(
                    &mut row,
                    src,
                    0,
                    space.matrix.as_ref(),
                    self.transparent,
                    f32::to_le_bytes,
                );
            }
            out.write_all(&row)?;
        }
        out.flush()?;
        Ok(())
    }
}

#[test]
fn validate_linear_delivery_and_coverage() {
    for bits in [16, 32] {
        let input = serde_json::json!({"settings":{"fileFormat":"OPEN_EXR","bitDepth":bits,"transparent":true}});
        let o = Options::read(&input, 2, 2).unwrap();
        let folder =
            std::env::temp_dir().join(format!("arachne-linear-{}-{bits}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let p = folder.join("frame.exr");
        o.write_exr(&[[1., 0.5, 0., 0.5]; 4], 2, 2, &p).unwrap();
        crate::render_exr::stage_path_trace_exr(&p, None, [2, 2], bits, &o.space).unwrap();
        std::fs::remove_file(p).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }
}
