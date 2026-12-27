//! Encode layers and the compatibility picture using bounded row buffers.
//! Store the four streams in private temporary files so neither pixel count
//! nor incompressible data is multiplied by copies of the PSD layer tree.
use super::{check_size, document_png, PixelData, Result};
use ag_psd::psd::{ChannelId, Compression, LayerRawDataChannel};
use flate2::{write::ZlibEncoder, Compression as Level};
use std::{
    fs::File,
    io::{self, BufWriter, Read, Seek, SeekFrom, Write},
    path::Path,
};

pub(super) struct Channels {
    streams: [File; 4],
    // A row-major PNG produces one range in each channel's append-only file.
    chunks: Vec<(usize, u64, u32)>,
    _dir: crate::glb_surface_cache::StageDir,
}

pub(super) struct Preview {
    counts: [Vec<u8>; 4],
    chunks: Vec<u32>,
    pub(super) alpha: bool,
}

struct Raster {
    reader: document_png::RasterReader,
    size: [usize; 2],
    wide: bool,
}

impl Raster {
    fn open(path: &Path, wide: bool, mask: bool) -> Result<Self> {
        let reader = document_png::open_raster(path)?;
        let (w, h) = reader.info().size();
        check_size(w, h)?;
        let (color, depth) = reader.output_color_type();
        let expected = if mask {
            png::ColorType::Grayscale
        } else {
            png::ColorType::Rgba
        };
        if reader.info().interlaced
            || color != expected
            || depth
                != if wide {
                    png::BitDepth::Sixteen
                } else {
                    png::BitDepth::Eight
                }
        {
            return Err("PSD 暂存图层的格式或精度不匹配".into());
        }
        Ok(Self {
            reader,
            size: [w as usize, h as usize],
            wide,
        })
    }

    // Isolated layer renders may have a large transparent border. PSD
    // stores a per-layer rectangle. Trim only the color layer, never masks.
    fn bounds(&mut self) -> Result<[usize; 4]> {
        let [w, h] = self.size;
        let stride = if self.wide { 8 } else { 4 };
        let visible = |pixel: &[u8]| pixel[stride * 3 / 4..].iter().any(|&v| v != 0);
        let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
        for y in 0..h {
            let row = self.reader.next_row()?.ok_or("PSD 暂存图层缺少像素")?;
            let mut pixels = row.data().chunks_exact(stride);
            if let Some(x) = pixels.position(visible) {
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(row.data().chunks_exact(stride).rposition(visible).unwrap() + 1);
                y1 = y + 1;
            }
        }
        self.reader.finish()?;
        Ok(if x1 == 0 {
            [0, 0, 1, 1]
        } else {
            [x0, y0, x1 - x0, y1 - y0]
        })
    }
}

impl Channels {
    pub(super) fn new(dir: &Path) -> Result<Self> {
        let stage = crate::glb_surface_cache::StageDir::create(dir, ".psd-")?;
        let open = |name: &str| {
            File::options()
                .create_new(true)
                .read(true)
                .write(true)
                .open(stage.0.join(name))
        };
        Ok(Self {
            streams: [open("r")?, open("g")?, open("b")?, open("a")?],
            chunks: Vec::new(),
            _dir: stage,
        })
    }

    fn offsets(&mut self) -> Result<[u64; 4]> {
        let [r, g, b, a] = &mut self.streams;
        Ok([
            r.stream_position()?,
            g.stream_position()?,
            b.stream_position()?,
            a.stream_position()?,
        ])
    }
    fn record(&mut self, start: [u64; 4], count: usize) -> Result<Vec<u32>> {
        let end = self.offsets()?;
        let mut numbers = Vec::with_capacity(count);
        for i in 0..count {
            numbers.push(u32::try_from(self.chunks.len())?);
            self.chunks
                .push((i, start[i], u32::try_from(end[i] - start[i])?));
        }
        Ok(numbers)
    }

    pub(super) fn length(&self, id: u32) -> Result<u32> {
        Ok(self.chunks.get(id as usize).ok_or("PSD 通道索引无效")?.2)
    }
    pub(super) fn copy(&mut self, id: u32, out: &mut impl Write) -> Result<()> {
        let &(i, offset, n) = self.chunks.get(id as usize).ok_or("PSD 通道索引无效")?;
        let file = &mut self.streams[i];
        file.seek(SeekFrom::Start(offset))?;
        if io::copy(&mut file.take(n.into()), out)? != u64::from(n) {
            return Err("PSD 暂存通道不完整".into());
        }
        Ok(())
    }

    pub(super) fn layer(
        &mut self,
        path: &Path,
        wide: bool,
        mask: bool,
        keep_extent: bool,
        channels: &mut Vec<LayerRawDataChannel>,
    ) -> Result<[i32; 4]> {
        let mut image = Raster::open(path, wide, mask)?;
        let [x, y, w, h] = if mask || keep_extent {
            [0, 0, image.size[0], image.size[1]]
        } else {
            let rect = image.bounds()?;
            image = Raster::open(path, wide, false)?;
            rect
        };
        let ids = if mask {
            &[ChannelId::UserMask][..]
        } else {
            &[
                ChannelId::Color0,
                ChannelId::Color1,
                ChannelId::Color2,
                ChannelId::Transparency,
            ][..]
        };
        let start = self.offsets()?;
        let mut zip: Vec<_> = self.streams[..ids.len()]
            .iter_mut()
            .map(|file| ZlibEncoder::new(BufWriter::with_capacity(65536, file), Level::fast()))
            .collect();
        let bytes = if wide { 2 } else { 1 };
        let mut single = vec![0; w * bytes];
        for row in 0..y + h {
            let line = image.reader.next_row()?.ok_or("PSD 图层像素不足")?;
            if row < y {
                continue;
            }
            if mask {
                zip[0].write_all(line.data())?;
            } else {
                let slice = &line.data()[x * 4 * bytes..(x + w) * 4 * bytes];
                for (c, writer) in zip.iter_mut().enumerate() {
                    if wide {
                        for (v, p) in single
                            .as_chunks_mut::<2>()
                            .0
                            .iter_mut()
                            .zip(slice.as_chunks::<8>().0)
                        {
                            *v = [p[2 * c], p[2 * c + 1]];
                        }
                    } else {
                        for (v, p) in single.iter_mut().zip(slice.as_chunks::<4>().0) {
                            *v = p[c];
                        }
                    }
                    writer.write_all(&single)?;
                }
            }
        }
        for encoder in zip {
            encoder.finish()?.flush()?;
        }
        let offsets = self.record(start, ids.len())?;
        for (&id, handle) in ids.iter().zip(offsets) {
            // Metadata only. These four bytes are replaced by a validated
            // file range when the header is written, never sent to Photoshop.
            channels.push(LayerRawDataChannel {
                id,
                compression: Compression::ZipWithoutPrediction,
                data: Some(handle.to_be_bytes().to_vec()),
            });
        }
        Ok([x as i32, y as i32, w as i32, h as i32])
    }

    pub(super) fn preview(
        &mut self,
        path: &Path,
        width: u32,
        height: u32,
        wide: bool,
    ) -> Result<Preview> {
        let mut image = Raster::open(path, wide, false)?;
        if image.size != [width as usize, height as usize] {
            return Err("PSD 合成图尺寸不符".into());
        }
        let n = if wide { 2 } else { 1 };
        // PackBits runs operate on bytes at both depths. Lay out the high
        // and low bytes at adjacent X positions for the ag-psd byte encoder.
        let width = width as usize * n;
        let mut row = PixelData {
            width: width as u32,
            height: 1,
            data: vec![0; width * 4],
        };
        let mut buffer = vec![0; 4 * (2 + 2 * width)];
        let mut counts = std::array::from_fn(|_| Vec::with_capacity(2 * height as usize));
        let mut alpha = false;
        let start = self.offsets()?;
        let mut files = self
            .streams
            .each_mut()
            .map(|file| BufWriter::with_capacity(65536, file));
        for _ in 0..height {
            let line = image.reader.next_row()?.ok_or("PSD 合成图像素不足")?;
            alpha |= matte(line.data(), &mut row.data, wide);
            let packed = ag_psd::helpers::write_data_rle(&mut buffer, &row, &[0, 1, 2, 3], false)
                .ok_or("PSD 合成图编码失败")?;
            let mut data = &packed[8..];
            for (i, len) in packed[..8].as_chunks::<2>().0.iter().enumerate() {
                let (bytes, rest) = data
                    .split_at_checked(usize::from(u16::from_be_bytes(*len)))
                    .ok_or("PSD 合成图行长度无效")?;
                counts[i].extend_from_slice(len);
                files[i].write_all(bytes)?;
                data = rest;
            }
            if !data.is_empty() {
                return Err("PSD 合成图行长度无效".into());
            }
        }
        for mut file in files {
            file.flush()?;
        }
        image.reader.finish()?;
        let chunks = self.record(start, if alpha { 4 } else { 3 })?;
        Ok(Preview {
            counts,
            chunks,
            alpha,
        })
    }
}

impl Preview {
    pub(super) fn write(self, channels: &mut Channels, out: &mut impl Write) -> Result<()> {
        out.write_all(&1u16.to_be_bytes())?;
        for counts in &self.counts[..self.chunks.len()] {
            out.write_all(counts)?;
        }
        for index in self.chunks {
            channels.copy(index, out)?;
        }
        Ok(())
    }
}

// Photoshop compatibility images use a white matte. Round once at the
// destination depth. Layer channels always remain straight and unmodified.
fn matte(source: &[u8], out: &mut [u8], wide: bool) -> bool {
    let mut alpha = false;
    if wide {
        for (pixel, bytes) in source
            .as_chunks::<8>()
            .0
            .iter()
            .zip(out.as_chunks_mut::<8>().0)
        {
            let a = u16::from_be_bytes([pixel[6], pixel[7]]);
            alpha |= a != 65535;
            for (i, v) in pixel.as_chunks::<2>().0.iter().enumerate() {
                let p = u16::from_be_bytes(*v);
                let v = if i == 3 {
                    a
                } else {
                    65535 - (((65535 - u32::from(p)) * u32::from(a) + 32767) / 65535) as u16
                };
                [bytes[i], bytes[i + 4]] = v.to_be_bytes();
            }
        }
    } else {
        for (pixel, bytes) in source
            .as_chunks::<4>()
            .0
            .iter()
            .zip(out.as_chunks_mut::<4>().0)
        {
            let a = pixel[3];
            alpha |= a != 255;
            for i in 0..3 {
                bytes[i] = 255 - (((255 - u16::from(pixel[i])) * u16::from(a) + 127) / 255) as u8;
            }
            bytes[3] = a;
        }
    }
    alpha
}
