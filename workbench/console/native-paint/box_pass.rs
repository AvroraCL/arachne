struct BoxPass {
    padding: usize,
    width: usize,
    edge: f32,
    divisor: f64,
    write: std::ops::Range<usize>,
    samples: Vec<f32>,
    totals: Vec<f64>,
}

impl BoxPass {
    fn lines(
        &mut self,
        pixels: &mut [f32],
        start: usize,
        stride: usize,
        length: usize,
        lanes: usize,
    ) {
        let rows = length + 2 * self.padding;
        let samples = &mut self.samples[..rows * lanes];
        if stride == lanes {
            let live_start = self.padding * lanes;
            let live_end = live_start + length * lanes;
            samples[live_start..live_end].copy_from_slice(&pixels[start..start + length * lanes]);
            for row in samples[..live_start].chunks_exact_mut(lanes) {
                row.copy_from_slice(&pixels[start..start + lanes]);
            }
            let last = start + (length - 1) * lanes;
            for row in samples[live_end..].chunks_exact_mut(lanes) {
                row.copy_from_slice(&pixels[last..last + lanes]);
            }
        } else {
            for (index, row) in samples.chunks_exact_mut(lanes).enumerate() {
                let source = start + index.saturating_sub(self.padding).min(length - 1) * stride;
                row.copy_from_slice(&pixels[source..source + lanes]);
            }
        }

        self.finish(length, lanes, pixels[start..].chunks_mut(stride).take(length));
    }

    // Each vertical worker owns only its strip of each row.
    fn columns(&mut self, rows: &mut [&mut [f32]], strip: usize) {
        let height = rows.len();
        for start in (0..rows[0].len()).step_by(strip) {
            let end = (start + strip).min(rows[0].len());
            let lanes = end - start;
            let samples = &mut self.samples[..(height + 2 * self.padding) * lanes];
            for (index, sample) in samples.chunks_exact_mut(lanes).enumerate() {
                let y = index.saturating_sub(self.padding).min(height - 1);
                sample.copy_from_slice(&rows[y][start..end]);
            }
            self.finish(height, lanes, rows.iter_mut().map(|r| &mut r[start..end]));
        }
    }

    fn finish<'a>(&mut self, length: usize, lanes: usize, output: impl Iterator<Item = &'a mut [f32]>) {
        let end = length.min(self.write.end);
        let rows = end + 2 * self.padding;
        let samples = &self.samples[..rows * lanes];
        let totals = &mut self.totals[..(rows + 1) * lanes];
        // Preserve the reference's prefix order, including repeated edge
        // samples. The outer taps round to f32 before joining the f64 sum.
        totals[..lanes].fill(0.0);
        if lanes == 1 {
            let mut total = 0.0;
            for (&value, out) in samples.iter().zip(&mut totals[1..]) {
                total += f64::from(value);
                *out = total;
            }
        } else {
            for (index, row) in samples.chunks_exact(lanes).enumerate() {
                let (previous, next) = totals.split_at_mut((index + 1) * lanes);
                let previous = &previous[index * lanes..];
                for ((out, &total), &value) in next[..lanes].iter_mut().zip(previous).zip(row) {
                    *out = total + f64::from(value);
                }
            }
        }

        for (row, out) in output.enumerate().take(end).skip(self.write.start) {
            let near = row * lanes;
            let far = (row + self.width + 1) * lanes;
            let after_near = &totals[near + lanes..near + 2 * lanes];
            let after_core = &totals[far..far + lanes];
            let outer_near = &samples[near..near + lanes];
            let outer_far = &samples[far..far + lanes];
            for lane in 0..lanes {
                let core = after_core[lane] - after_near[lane];
                let edge = (outer_near[lane] + outer_far[lane]) * self.edge;
                out[lane] = ((core + f64::from(edge)) / self.divisor) as f32;
            }
        }
    }
}

impl BoxPass {
    fn new(padding: usize, width: usize, edge: f64, scratch_size: usize, strip: usize) -> Self {
        Self {
            padding,
            width,
            edge: edge as f32,
            write: 0..usize::MAX,
            divisor: width as f64 + 2.0 * edge,
            samples: vec![0.0; scratch_size],
            totals: vec![0.0; scratch_size + strip],
        }
    }
}

pub(crate) fn blur(pixels: &mut [f32], height: usize, width: usize, channels: usize, half: usize, edge: f64) {
    blur_occupied(pixels, height, width, channels, half, edge, [0, height, 0, width], None);
}

// Pixels outside the occupied rectangle are zero. Expand by exactly one
// pass at a time. Each shortened line starts and ends on a zero sample
// unless it reaches a canvas edge, preserving edge replication and sums.
pub(crate) fn blur_occupied(
    pixels: &mut [f32], height: usize, width: usize, channels: usize,
    half: usize, edge: f64, [mut top, mut bottom, mut left, mut right]: [usize; 4],
    output: Option<[usize; 4]>,
) {
    let padding = half + 1;
    let box_width = 2 * half + 1;
    let row_length = width * channels;
    let strip = (32 * channels).min(row_length);
    let scratch_size = ((height + 2 * padding) * strip).max((width + 2 * padding) * channels);
    let area = height.saturating_mul(width);
    let bands = (area / (64 * 1024)).min(8);
    let workers = if !cfg!(target_arch="wasm32") && bands > 1 {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
    } else {
        1
    };
    if workers <= 1 {
        let mut pass = BoxPass::new(padding, box_width, edge, scratch_size, strip);
        for _ in 0..3 {
            if height > 1 {
                for start in (0..row_length).step_by(strip) {
                    pass.lines(pixels, start, row_length, height, strip.min(row_length - start));
                }
            }
            if width > 1 {
                for row in 0..height {
                    pass.lines(pixels, row * row_length, channels, width, channels);
                }
            }
        }
        return;
    }
    for iteration in 0..3 {
        // Only the final pass may discard the halo. Preserve prefix sums
        // from the original row/column origin for bit-exact edge pixels.
        let [out_y, out_end, out_x, out_right] = output.filter(|_| iteration == 2)
            .unwrap_or([0, height, 0, width]);
        top = top.saturating_sub(padding);
        bottom = (bottom + padding).min(height);
        let rows = bottom - top;
        let y0 = out_y.max(top);
        let y1 = out_end.min(bottom);
        if y0 >= y1 { return; }
        let band = &mut pixels[top * row_length..bottom * row_length];
        let first = left * channels;
        let end = right * channels;
        let strip_count = (end - first).div_ceil(strip);
        let v_workers = workers.min(strip_count);
        if rows > 1 {
            if v_workers <= 1 {
                let mut pass = BoxPass::new(padding, box_width, edge, scratch_size, strip);
                pass.write = y0 - top..y1 - top;
                for start in (first..end).step_by(strip) {
                    pass.lines(band, start, row_length, rows, strip.min(end - start));
                }
            } else {
                let strips_per = strip_count.div_ceil(v_workers);
                let chunk = strips_per * strip;
                let mut groups: Vec<_> = (0..strip_count.div_ceil(strips_per))
                    .map(|_| Vec::with_capacity(rows)).collect();
                for row in band.chunks_exact_mut(row_length) {
                    for (group, slice) in groups.iter_mut().zip(row[first..end].chunks_mut(chunk)) {
                        group.push(slice);
                    }
                }
                std::thread::scope(|scope| {
                    for mut group in groups {
                        scope.spawn(move || {
                            let mut pass = BoxPass::new(padding, box_width, edge, (rows + 2 * padding) * strip, strip);
                            pass.write = y0 - top..y1 - top;
                            pass.columns(&mut group, strip);
                        });
                    }
                });
            }
        }
        left = left.saturating_sub(padding);
        right = (right + padding).min(width);
        let columns = right - left;
        let rows = y1 - y0;
        let band = &mut pixels[y0 * row_length..y1 * row_length];
        let x0 = out_x.saturating_sub(left);
        let x1 = out_right.saturating_sub(left);
        let h_workers = workers.min(rows);
        if columns > 1 {
            if h_workers <= 1 {
                let mut pass = BoxPass::new(padding, box_width, edge, (columns + 2 * padding) * channels, channels);
                pass.write = x0..x1;
                for row in 0..rows {
                    pass.lines(band, row * row_length + left * channels, channels, columns, channels);
                }
            } else {
                let rows_per = rows.div_ceil(h_workers);
                std::thread::scope(|scope| {
                    for band in band.chunks_mut(rows_per * row_length) {
                        let band_rows = band.len() / row_length;
                        scope.spawn(move || {
                            let mut pass = BoxPass::new(padding, box_width, edge, (columns + 2 * padding) * channels, channels);
                            pass.write = x0..x1;
                            for row in 0..band_rows {
                                pass.lines(band, row * row_length + left * channels, channels, columns, channels);
                            }
                        });
                    }
                });
            }
        }
    }
}
