//! Decode subsampled chunky YCbCr. Each data unit stores all its luma
//! samples in row order, followed by one pair of shared chroma samples.

use crate::tiff_chunks::PackedRows;
use rusty_tiff::{tags::predictor, Decoder, ImageInfo, Limits, TiffError, TiffResult};
use std::{
    io::{Read, Seek},
    path::Path,
};

pub(crate) fn read(
    path: &Path,
    decoder: &mut Decoder<impl Read + Seek>,
    info: &ImageInfo,
    limits: &Limits,
    [horizontal, vertical]: [u16; 2],
) -> TiffResult<Vec<u8>> {
    if info.planar || info.predictor != predictor::NONE {
        return Err(TiffError::Unsupported(
            "planar or predicted subsampled TIFF YCbCr".into(),
        ));
    }
    let (width, height) = (info.width as usize, info.height as usize);
    let (chunk_width, chunk_height) = info.chunk_dimensions;
    let (chunk_width, chunk_height) = (chunk_width as usize, chunk_height as usize);
    let chunk_height = if info.tiled {
        chunk_height
    } else {
        chunk_height.min(height)
    };
    let (horizontal, vertical) = (usize::from(horizontal), usize::from(vertical));
    let lumas = horizontal * vertical;
    let unit = lumas + 2;
    let (across, down) = (width.div_ceil(chunk_width), height.div_ceil(chunk_height));
    let across_units = chunk_width.div_ceil(horizontal);
    let stride = across_units * unit;
    let rows = chunk_height.div_ceil(vertical);
    let last_rows = if info.tiled {
        rows
    } else {
        (height - (down - 1) * chunk_height).div_ceil(vertical)
    };
    let count = across * down;
    let packed_rows = (count - 1) * rows + last_rows;
    let dimension = |value| {
        u32::try_from(value)
            .map_err(|_| TiffError::Limits("subsampled TIFF exceeds the decode budget".into()))
    };
    let packed = PackedRows {
        stride: dimension(stride)?,
        rows: dimension(packed_rows)?,
        rows_per_chunk: dimension(rows)?,
        tiled: info.tiled,
        compression: info.compression,
        fill_order: info.fill_order,
    }
    .read(path, decoder, limits)?;
    let mut full = vec![0; width * height * 3];
    for (index, chunk) in packed.chunks(stride * rows).enumerate() {
        let x0 = (index % across) * chunk_width;
        let y0 = (index / across) * chunk_height;
        let visible_width = chunk_width.min(width - x0);
        let visible_height = chunk_height.min(height - y0);
        for y in 0..visible_height {
            let row = (y0 + y) * width + x0;
            let units = &chunk[(y / vertical) * stride..];
            for (x, rgb) in full[row * 3..(row + visible_width) * 3]
                .chunks_exact_mut(3)
                .enumerate()
            {
                let block = &units[(x / horizontal) * unit..];
                let luma = (y % vertical) * horizontal + x % horizontal;
                rgb.copy_from_slice(&[block[luma], block[lumas], block[lumas + 1]]);
            }
        }
    }
    Ok(full)
}
