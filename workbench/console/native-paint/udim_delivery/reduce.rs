//! Prefilter each decoded tile before retaining it in the atlas. Filter in
//! tile space: neither transparent margins nor neighboring tiles may bleed.
use super::*;
use crate::color_pixels::texture_decode_table;

// Integer coverage in units of 1 / output, including fractional edge pixels.
fn footprint(i: usize, input: usize, output: usize) -> impl Iterator<Item = (usize, f64)> {
    let start = i * input;
    let end = start + input;
    (start / output..end.div_ceil(output)).map(move |p| {
        let overlap = end.min((p + 1) * output) - start.max(p * output);
        (p, overlap as f64)
    })
}

pub(super) fn fit(image: Image, side: usize, channel: &str, alpha: bool) -> Image {
    let [w, h] = image.size;
    let [width, height] = image.size.map(|n| n.min(side));
    if [width, height] == image.size {
        return image;
    }
    let srgb = matches!(channel, "color" | "emission");
    let table = texture_decode_table(srgb);
    let mut pixels = vec![[0; 4]; width * height];
    let render = |first: usize, buffer: &mut [[u8; 4]]| {
        for (row, dst) in buffer.chunks_exact_mut(width).enumerate() {
            let y = first + row;
            for (x, result) in dst.iter_mut().enumerate() {
                let mut rgb = [0.; 3];
                let mut total = 0.;
                for (v, wy) in footprint(y, h, height) {
                    for (u, wx) in footprint(x, w, width) {
                        let pixel = image.pixel(u, v);
                        let a = if alpha { pixel[3] } else { 255 };
                        let weight = wx * wy * f64::from(a);
                        total += weight;
                        for c in 0..3 {
                            rgb[c] += f64::from(table[pixel[c] as usize]) * weight;
                        }
                    }
                }
                if total == 0. {
                    continue;
                }
                let mut rgb = rgb.map(|v| (v / total) as f32);
                if channel == "normal" {
                    let n = rgb.map(|c| c * 2. - 1.);
                    let len = n.iter().map(|c| c * c).sum::<f32>().sqrt();
                    rgb = if len > 1e-6 {
                        n.map(|c| 0.5 + 0.5 * c / len)
                    } else {
                        [0.5, 0.5, 1.]
                    };
                }
                let [r, g, b] = rgb.map(|c| {
                    if srgb {
                        SRGB_QUANTIZATION.byte(c)
                    } else {
                        unit_byte(c)
                    }
                });
                *result = [r, g, b, (total / (w * h) as f64).round() as u8];
            }
        }
    };
    // Share one decoded image. Parallel decoding would multiply the 8K peak.
    let bands = (w * h / (512 * 512)).clamp(1, 8).min(height);
    let workers = if bands == 1 {
        1
    } else {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
    };
    if workers == 1 {
        render(0, &mut pixels);
    } else {
        let rows = height.div_ceil(workers);
        std::thread::scope(|scope| {
            let mut bands = pixels.chunks_mut(rows * width);
            let first = bands.next().unwrap();
            for (i, chunk) in bands.enumerate() {
                let render = &render;
                scope.spawn(move || render((i + 1) * rows, chunk));
            }
            render(0, first);
        });
    }
    Image::from_rgba([width, height], pixels)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_light_and_fractional_data_coverage() {
        let image = || Image::from_rgba([2, 1], vec![[0, 0, 0, 255], [255; 4]]);
        assert_eq!(
            fit(image(), 1, "color", true).pixel(0, 0),
            [188, 188, 188, 255]
        );
        let data = Image::from_gray([3, 1], vec![0, 255, 0]);
        let reduced = fit(data, 2, "roughness", false);
        assert_eq!(reduced.size, [2, 1]);
        assert_eq!(reduced.pixel(0, 0), [85, 85, 85, 255]);
        assert_eq!(reduced.pixel(1, 0), [85, 85, 85, 255]);
    }

    #[test]
    fn cutout_color_and_normal_vectors() {
        let image = Image::from_rgba([1, 2], vec![[255, 0, 0, 0], [0, 255, 0, 255]]);
        assert_eq!(fit(image, 1, "color", true).pixel(0, 0), [0, 255, 0, 128]);
        let normals = Image::from_rgba([2, 1], vec![[255, 128, 128, 255], [128, 255, 128, 255]]);
        assert_eq!(
            fit(normals, 1, "normal", false).pixel(0, 0),
            [218, 218, 128, 255]
        );
    }
}
