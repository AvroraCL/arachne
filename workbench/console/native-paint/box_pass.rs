struct BoxPass {
    padding: usize,
    edge: f32,
    divisor: f64,
    write: std::ops::Range<usize>,
    samples: Vec<f32>,
    totals: Vec<f64>,
}

impl BoxPass {
    // Keep a running f64 prefix per channel, including replicated border
    // samples. Only the outer taps are combined (and rounded) in f32.
    fn prefix<const N: usize>(samples: &[f32], totals: &mut [f64]) {
        let mut running = [0.0; N];
        let rows = samples.as_chunks::<N>().0;
        for (row, sum) in rows.iter().zip(totals.as_chunks_mut::<N>().0) {
            for i in 0..N {
                running[i] += f64::from(row[i]);
            }
            *sum = running;
        }
    }

    fn line(&mut self, line: &mut [f32], lanes: usize) {
        let pad = self.padding * lanes;
        let samples = &mut self.samples[..line.len() + 2 * pad];
        samples[pad..pad + line.len()].copy_from_slice(line);
        for row in samples[..pad].chunks_exact_mut(lanes) {
            row.copy_from_slice(&line[..lanes]);
        }
        for row in samples[pad + line.len()..].chunks_exact_mut(lanes) {
            row.copy_from_slice(&line[line.len() - lanes..]);
        }
        let end = self.write.end.min(line.len() / lanes) * lanes;
        let start = self.write.start.min(end / lanes) * lanes;
        let samples = &samples[..end + 2 * pad];
        let totals = &mut self.totals[..samples.len() + lanes];
        totals[..lanes].fill(0.0);
        match lanes {
            1 => Self::prefix::<1>(samples, &mut totals[lanes..]),
            4 => Self::prefix::<4>(samples, &mut totals[lanes..]),
            8 => Self::prefix::<8>(samples, &mut totals[lanes..]),
            _ => {
                for (i, &value) in samples.iter().enumerate() {
                    totals[i + lanes] = totals[i] + f64::from(value);
                }
            }
        }
        // All channels have the same window offsets, so the output spans
        // are contiguous even when only a cropped portion is requested.
        let out = &mut line[start..end];
        let after_near = &totals[start + lanes..end + lanes];
        let after_core = &totals[start + 2 * pad..end + 2 * pad];
        let outer_near = &samples[start..end];
        let outer_far = &samples[start + 2 * pad..end + 2 * pad];
        for i in 0..out.len() {
            let core = after_core[i] - after_near[i];
            let edge = (outer_near[i] + outer_far[i]) * self.edge;
            out[i] = ((core + f64::from(edge)) / self.divisor) as f32;
        }
    }

    // A strip needs only the prefix at the near edge of each live window
    // and its outer sample. Preserve the padded prefix order exactly.
    fn columns(&mut self, rows: &mut [&mut [f32]], strip: usize) {
        let height = rows.len();
        let period = 2 * self.padding;
        let mut input = vec![0.0; strip];
        for start in (0..rows[0].len()).step_by(strip) {
            let end = (start + strip).min(rows[0].len());
            let lanes = end - start;
            let (running, history) = self.totals.split_at_mut(lanes);
            running.fill(0.0);
            let input = &mut input[..lanes];
            for index in 0..period + height.min(self.write.end) {
                let source = index.saturating_sub(self.padding).min(height - 1);
                input.copy_from_slice(&rows[source][start..end]);
                let slot = (index % period) * lanes;
                let near = &mut self.samples[slot..slot + lanes];
                let previous = &mut history[slot..slot + lanes];
                if index < period + self.write.start {
                    for i in 0..lanes {
                        running[i] += f64::from(input[i]);
                        previous[i] = running[i];
                        near[i] = input[i];
                    }
                } else {
                    let out = &mut rows[index - period][start..end];
                    for i in 0..lanes {
                        let core = running[i] - previous[i];
                        let edge = (near[i] + input[i]) * self.edge;
                        out[i] = ((core + f64::from(edge)) / self.divisor) as f32;
                        running[i] += f64::from(input[i]);
                        previous[i] = running[i];
                        near[i] = input[i];
                    }
                }
            }
        }
    }

    fn new(padding: usize, edge: f64, scratch_size: usize, strip: usize) -> Self {
        Self {
            padding,
            edge: edge as f32,
            write: 0..usize::MAX,
            divisor: (2 * padding - 1) as f64 + 2.0 * edge,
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
    if height == 0 || width == 0 || channels == 0 { return; }
    let padding = half + 1;
    let row_length = width * channels;
    let strip = (32 * channels).min(row_length);
    let area = height.saturating_mul(width);
    let bands = (area / (64 * 1024)).min(8);
    let workers = if !cfg!(target_arch="wasm32") && bands > 1 {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
    } else {
        1
    };
    if workers <= 1 {
        let scratch_size = (2 * padding * strip).max((width + 2 * padding) * channels);
        let mut pass = BoxPass::new(padding, edge, scratch_size, strip);
        let mut rows: Vec<_> = pixels.chunks_exact_mut(row_length).take(height).collect();
        for _ in 0..3 {
            if height > 1 {
                pass.columns(&mut rows, strip);
            }
            if width > 1 {
                for row in &mut rows {
                    pass.line(row, channels);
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
                let mut pass = BoxPass::new(padding, edge, 2 * padding * strip, strip);
                pass.write = y0 - top..y1 - top;
                let mut group: Vec<_> = band.chunks_exact_mut(row_length)
                    .map(|row| &mut row[first..end]).collect();
                pass.columns(&mut group, strip);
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
                            let mut pass = BoxPass::new(padding, edge, 2 * padding * strip, strip);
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
                let mut pass = BoxPass::new(padding, edge, (columns + 2 * padding) * channels, channels);
                pass.write = x0..x1;
                for row in band.chunks_exact_mut(row_length) {
                    pass.line(&mut row[left * channels..right * channels], channels);
                }
            } else {
                let rows_per = rows.div_ceil(h_workers);
                std::thread::scope(|scope| {
                    for band in band.chunks_mut(rows_per * row_length) {
                        scope.spawn(move || {
                            let mut pass = BoxPass::new(padding, edge, (columns + 2 * padding) * channels, channels);
                            pass.write = x0..x1;
                            for row in band.chunks_exact_mut(row_length) {
                                pass.line(&mut row[left * channels..right * channels], channels);
                            }
                        });
                    }
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cropped_passes_keep_exact_prefix_and_edge_rounding() {
        // Reading a line as a single pixel column lets the same reference
        // check both the row implementation and the wraparound column history.
        for (len, lanes, half, edge) in [
            (3, 1, 7, 0.7),
            (7, 3, 1, 0.0),
            (37, 4, 0, 0.37),
            (41, 8, 5, 0.99),
        ] {
            let pad = half + 1;
            let strip = 3;
            let src: Vec<_> = (0..len * lanes)
                .map(|i| match i % 13 {
                    0 => 1e12,
                    4 => -1e12,
                    _ => (i as f32 - 50.0) / 137.0,
                })
                .collect();
            for write in [0..len, 1..len - 1] {
                let mut expected = src.clone();
                for lane in 0..lanes {
                    let sample = |i: usize| src[i.saturating_sub(pad).min(len - 1) * lanes + lane];
                    let mut totals = vec![0.0];
                    for i in 0..len + 2 * pad {
                        totals.push(totals[i] + f64::from(sample(i)));
                    }
                    for i in write.clone() {
                        let far = i + 2 * pad;
                        let core = totals[far] - totals[i + 1];
                        let outer = (sample(i) + sample(far)) * edge as f32;
                        let divisor = (2 * half + 1) as f64 + 2.0 * edge;
                        expected[i * lanes + lane] = ((core + f64::from(outer)) / divisor) as f32;
                    }
                }
                let mut line = src.clone();
                let mut row_pass = BoxPass::new(pad, edge, (len + 2 * pad) * lanes, lanes);
                row_pass.write = write.clone();
                row_pass.line(&mut line, lanes);
                let mut columns = src.clone();
                let mut rows: Vec<_> = columns.chunks_exact_mut(lanes).collect();
                let mut column_pass = BoxPass::new(pad, edge, 2 * pad * strip, strip);
                column_pass.write = write;
                column_pass.columns(&mut rows, strip);
                for (i, value) in expected.iter().enumerate() {
                    assert_eq!(line[i].to_bits(), value.to_bits());
                    assert_eq!(columns[i].to_bits(), value.to_bits());
                }
            }
        }
    }
}
