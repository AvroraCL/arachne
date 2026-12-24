//! Safe streaming adapter for the same Chromove codec used by the Web worker.
use super::{
    begin_skin, finish, push, resize_plane, wt_protection as protect, Encoder, ENCODER, HEADER,
    ROWS,
};
use std::io::Read;

pub struct Settings {
    pub size: usize,
    pub targets: [[usize; 2]; 2],
    pub material: bool,
    pub flip: bool,
    pub wt_source: bool,
    pub bc3: bool,
    pub alpha: u32,
}
#[derive(Default)]
pub struct Original<'a> {
    pub meshes: Vec<(&'a [u8], &'a [u8], bool)>,
    pub images: Vec<&'a [u8]>,
}

pub struct Encoded {
    pub color: Vec<u8>,
    pub material: Vec<u8>,
    pub reference: Vec<u8>,
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// The Web ABI owns thread-local buffers. Never retain the largest material
// through subsequent inspection, or leak a partial band into a later job.
struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        ENCODER.with_borrow_mut(|e| *e = Encoder::default());
        protect::clear();
    }
}

/// Frozen planes use the exact lossless BGRA layout emitted by this codec.
/// All mip levels, including the 1×1 tail, must match the top surface.
pub fn verify_original(bytes: &mut [u8]) -> Result<[usize; 2]> {
    if bytes.len() < HEADER {
        return Err("缺少 DDS 文件头".into());
    }
    let dim = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap()) as usize;
    let size = [dim(16), dim(12)];
    if size.iter().any(|n| !n.is_power_of_two() || *n > 4096) || !super::mips(bytes, size, true) {
        return Err("请使用阿拉克涅无损 32 位 DDS，核对尺寸和完整 Mipmap".into());
    }
    Ok(size)
}

pub fn pad_image(bytes: &mut [u8], meshes: &[(Vec<u8>, Vec<u8>)]) -> Result<()> {
    let _reset = Reset;
    let size @ [w, h] = verify_original(bytes)?;
    if protect::protection_rect(w, h).is_null() {
        return Err("专用 DDS 尺寸无效".into());
    }
    for (uv, idx) in meshes {
        if !protect::load(&[uv, idx]) || !protect::protection_mesh(uv.len(), true) {
            return Err("参考模型 UV 无效".into());
        }
    }
    if !protect::covered() {
        return Err("无可用于扩边的 UV".into());
    }
    protect::pad_plane(&mut bytes[HEADER..HEADER + w * h * 4]);
    if !super::mips(bytes, size, false) || !super::mips(bytes, size, true) {
        return Err("专用贴图扩边失败".into());
    }
    Ok(())
}

pub fn replace_image(bytes: &mut [u8], png: &[u8], keep_alpha: bool) -> Result<()> {
    let size = verify_original(bytes)?;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info()?;
    let [w, h] = size;
    if reader.info().size() != (w as u32, h as u32)
        || reader.output_buffer_size().is_none_or(|n| n > w * h * 4)
    {
        return Err("图像文档尺寸或位深错误".into());
    }
    let mut pixels = vec![0; w * h * 4];
    let info = reader.next_frame(&mut pixels)?;
    let channels = match info.color_type {
        png::ColorType::Rgba => 4,
        png::ColorType::Rgb => 3,
        _ => return Err("需要 RGB 或 RGBA 图像文档".into()),
    };
    if info.bit_depth != png::BitDepth::Eight || info.buffer_size() != w * h * channels {
        return Err("需要完整的 8 位图像".into());
    }
    for (dst, src) in bytes[HEADER..]
        .chunks_exact_mut(4)
        .zip(pixels[..info.buffer_size()].chunks_exact(channels))
    {
        dst[..3].copy_from_slice(&[src[2], src[1], src[0]]);
        if !keep_alpha {
            dst[3] = src.get(3).copied().unwrap_or(255);
        }
    }
    if !super::mips(bytes, size, false) || !super::mips(bytes, size, true) {
        return Err("专用贴图重建失败".into());
    }
    Ok(())
}

impl Settings {
    pub fn encode(
        &self,
        input: Option<&mut dyn Read>,
        original: Option<&Original<'_>>,
        padding: &[Original<'_>],
    ) -> Result<Option<Encoded>> {
        let _reset = Reset;
        let side = self.size;
        if !matches!(side, 512 | 1024 | 2048 | 4096) || self.alpha > 2 {
            return Err("DDS 设置无效".into());
        }
        let count = if self.material { 2 } else { 1 };
        if !padding.is_empty() && padding.len() != count {
            return Err("UV 扩边通道数量错误".into());
        }
        let targets = &self.targets[..count];
        if !targets
            .iter()
            .flatten()
            .all(|&n| n.is_power_of_two() && n <= side)
        {
            return Err("DDS 输出尺寸无效".into());
        }
        if original.is_some_and(|src| {
            !self.wt_source || src.images.len() != if self.material { 3 } else { 1 }
        }) {
            return Err("原图保护数据无效".into());
        }
        let prepare = |src: &Original, [w, h]: [usize; 2]| -> Result<()> {
            if protect::protection_rect(w, h).is_null() {
                return Err("原图保护数据无效".into());
            }
            for &(uv, indices, selected) in &src.meshes {
                if !protect::load(&[uv, indices]) || !protect::protection_mesh(uv.len(), selected) {
                    return Err("网格或 UV 无效".into());
                }
            }
            if !protect::covered() {
                return Err("当前尺寸下没有选中的 UV 像素".into());
            }
            Ok(())
        };
        let Some(input) = input else {
            for (src, target) in padding.iter().zip(targets) {
                prepare(src, *target)?;
            }
            if let Some(src) = original {
                for target in targets {
                    prepare(src, *target)?;
                }
            }
            return Ok(None);
        };
        if begin_skin(
            side,
            self.material,
            self.flip,
            self.wt_source,
            self.bc3,
            self.alpha,
        )
        .is_null()
        {
            return Err("无法初始化 DDS 编码器".into());
        }
        for top in (0..side).step_by(ROWS) {
            ENCODER.with_borrow_mut(|e| input.read_exact(&mut e.input))?;
            if !push(top) {
                return Err("DDS 通道校验失败".into());
            }
        }
        if input.read(&mut [0])? != 0 {
            return Err("材质像素长度错误".into());
        }
        let mut reference = Vec::new();
        for (i, &[w, h]) in targets.iter().enumerate() {
            if resize_plane(i != 0, w, h).is_null() {
                return Err("DDS 缩放失败".into());
            }
            if let Some(src) = original {
                if i == 0 || targets[i] != targets[0] || !padding.is_empty() {
                    prepare(src, [w, h])?;
                }
                for plane in if i == 0 { 0..1 } else { 1..3 } {
                    if !protect::load(&[src.images[plane]])
                        || !protect::protection_restore(plane as u32)
                    {
                        return Err("无法恢复原图通道".into());
                    }
                }
            }
            if let Some(coverage) = padding.get(i) {
                prepare(coverage, [w, h])?;
                if !protect::pad_uv_edges(i != 0) {
                    return Err("UV 边缘膨胀失败".into());
                }
            }
            if original.is_none() && i == 0 && self.bc3 {
                reference.reserve(w * h * 3);
                ENCODER.with_borrow(|e| {
                    for p in e.color[HEADER..HEADER + w * h * 4].chunks_exact(4) {
                        reference.extend_from_slice(&[p[2], p[1], p[0]]);
                    }
                });
            }
        }
        if finish(false).is_null() || self.material && finish(true).is_null() {
            return Err("DDS 回读失败".into());
        }
        let Encoder {
            color, material, ..
        } = ENCODER.take();
        Ok(Some(Encoded {
            color,
            material,
            reference,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_exact_stream_size_and_reset_after_failure() {
        let config = Settings {
            size: 512,
            targets: [[512, 512]; 2],
            material: true,
            flip: false,
            wt_source: false,
            alpha: 0,
            bc3: false,
        };
        let data = vec![100; 512 * 512 * 15 + 1];
        for n in [0, data.len() - 2, data.len()] {
            assert!(config.encode(Some(&mut &data[..n]), None, &[]).is_err());
        }
        let ok = config
            .encode(Some(&mut &data[..data.len() - 1]), None, &[])
            .unwrap()
            .unwrap();
        assert_eq!(&ok.color[..4], b"DDS ");
        assert_eq!(ok.material.len(), ok.color.len());
        assert!(ok.reference.is_empty());
    }

    #[test]
    fn protected_pixels_restore_rgb_and_normal_before_mips() {
        let config = Settings {
            size: 512,
            targets: [[512, 512]; 2],
            material: true,
            flip: true,
            wt_source: true,
            alpha: 2,
            bc3: false,
        };
        let uv: Vec<u8> = [0f32, 0., 1., 0., 0., 1.]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect();
        let idx: Vec<u8> = [0u32, 1, 2]
            .into_iter()
            .flat_map(u32::to_le_bytes)
            .collect();
        let images = [[11, 22, 33, 0], [45, 67, 89, 255], [0, 12, 34, 255]].map(|rgba| {
            let mut buf = Vec::new();
            let mut png = png::Encoder::new(&mut buf, 1, 1);
            png.set_color(png::ColorType::Rgba);
            png.write_header().unwrap().write_image_data(&rgba).unwrap();
            buf
        });
        let mut src = Original {
            meshes: vec![(&uv, &idx, false)],
            images: images.iter().map(Vec::as_slice).collect(),
        };
        assert!(config.encode(None, Some(&src), &[]).is_err());
        src.meshes[0].2 = true;
        config.encode(None, Some(&src), &[]).unwrap();
        let data = vec![17; 512 * 512 * 15];
        let out = config
            .encode(Some(&mut data.as_slice()), Some(&src), &[])
            .unwrap()
            .unwrap();
        let first = super::super::HEADER;
        assert_eq!(&out.color[first..first + 4], &[33, 22, 11, 0]);
        assert_eq!(&out.material[first..first + 4], &[34, 188, 243, 45]);
        let last = first + 512 * 512 * 4;
        assert_eq!(&out.color[last - 4..last], &[17, 17, 17, 255]);
        assert_eq!(&out.color[last..last + 4], &[33, 22, 11, 0]);
        let coverage = || Original {
            meshes: vec![(&uv, &idx, true)],
            images: vec![],
        };
        let padded = config
            .encode(
                Some(&mut data.as_slice()),
                Some(&src),
                &[coverage(), coverage()],
            )
            .unwrap()
            .unwrap();
        let edge = first + 4 * (256 * 512 + 258);
        assert_eq!(&padded.color[edge..edge + 4], &[33, 22, 11, 0]);
        assert_eq!(&padded.material[edge..edge + 4], &[34, 188, 243, 45]);
        assert_eq!(&padded.color[edge + 16..edge + 20], &[17, 17, 17, 255]);
    }
}
