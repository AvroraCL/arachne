//! Apply profiles once per decoded source row, before any interpolation.
//! Cache rows in their destination format, accounting for Gray/RGB expansion.
use super::{rgba8, RasterReader, Result};
use crate::{document_png::RasterColor, icc::Transform8, icc_pixels::RgbaRows};

pub(super) enum Color {
    Direct,
    Wide {
        transform: Transform8,
        output: Vec<u8>,
    },
    Narrow {
        transform: RgbaRows,
        input: usize,
        output: Vec<[u8; 4]>,
    },
}
impl Color {
    pub(super) fn prepare(
        png: &RasterReader,
        color: &RasterColor<'_, '_>,
        space: &str,
        authored: bool,
    ) -> Result<(Self, usize)> {
        let (format, depth) = png.output_color_type();
        let info = png.info();
        let width = info.width as usize;
        if let Some((source, target)) = color.conversion {
            if depth == png::BitDepth::Sixteen {
                if let Some((out, transform)) =
                    super::super::wide::transform(info, space, authored, format, color)?
                {
                    return Ok((
                        Self::Wide {
                            transform,
                            output: vec![0; width * out.samples() * 2],
                        },
                        out.samples(),
                    ));
                }
            } else {
                return Ok((
                    Self::Narrow {
                        transform: RgbaRows::new(source, target, width)?,
                        input: format.samples(),
                        output: vec![[0; 4]; width],
                    },
                    4,
                ));
            }
        }
        Ok((Self::Direct, format.samples()))
    }

    pub(super) fn apply<'a>(&'a mut self, row: &'a [u8]) -> &'a [u8] {
        match self {
            Self::Direct => row,
            Self::Wide { transform, output } => {
                transform.transform_pixels(row, output);
                output
            }
            Self::Narrow {
                transform,
                input,
                output,
            } => {
                if *input == 4 {
                    output.as_flattened_mut().copy_from_slice(row);
                } else {
                    for (x, pixel) in output.iter_mut().enumerate() {
                        *pixel = match *input {
                            1 => rgba8::<1>(row, x),
                            2 => rgba8::<2>(row, x),
                            _ => rgba8::<3>(row, x),
                        };
                    }
                }
                transform.apply(output);
                output.as_flattened()
            }
        }
    }
}
