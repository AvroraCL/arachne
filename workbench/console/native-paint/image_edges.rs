//! Candidate edges on the native colour plane. Do not classify a scaled screenshot.
//! The flags describe local evidence, not a judgement of the author's intent.
const STAIR: u8 = 1;
const SOFT: u8 = 2;
const CUT: u8 = 4;
pub(crate) fn inspect(pixels: &[[u8; 4]], [w, h]: [usize; 2]) -> Vec<u8> {
    let mut marks = vec![0; w * h];
    if w < 12 || h < 12 {
        return marks;
    }
    let gray: Vec<i16> = pixels
        .iter()
        .map(|p| (3 * p[0] as i16 + 6 * p[1] as i16 + p[2] as i16) / 10)
        .collect();
    for (len, lines, dx, dy) in [(w, h, 1, w), (h, w, w, 1)] {
        // Follow a contrast step across adjacent scanlines. Permit short horizontal
        // landings, but reject isolated corners, straight edges and softened ramps.
        let jump = |i: usize| gray[i] - gray[i - dx];
        for y in 0..lines {
            for x in 5..len - 5 {
                let i = y * dy + x * dx;
                let d = jump(i);
                if d.abs() >= 96 && y >= 3 && y + 3 < lines {
                    for sign in [-1, 1] {
                        let mut offsets = [0; 7];
                        let mut count = 0;
                        for (k, row) in (y - 3..=y + 3).enumerate() {
                            let t = (x as isize + sign * (k as isize - 3)) as usize;
                            let candidate = (x.min(t)..=x.max(t))
                                .map(|v| row * dy + v * dx)
                                .filter(|&j| jump(j) * d.signum() >= 96)
                                .min_by_key(|&j| j.abs_diff(row * dy + x * dx));
                            let Some(j) = candidate else { break };
                            offsets[k] = j;
                            count += 1;
                        }
                        if count == 7 {
                            let cols = offsets.map(|j| if dx == 1 { j % w } else { j / w });
                            let mut advances = cols
                                .windows(2)
                                .map(|v| (v[1] as isize - v[0] as isize) * sign);
                            if advances.all(|v| matches!(v, 0 | 1))
                                && cols[0].abs_diff(cols[6]) >= 3
                            {
                                for j in offsets {
                                    marks[j] |= STAIR
                                }
                            }
                        }
                    }
                }
                // A local maximum spread over at least four samples between two
                // plateaus. Reject broad gradients, peaks and double edges.
                if d.abs() < 12
                    || d.abs() > 85
                    || d.abs() <= jump(i - dx).abs()
                    || d.abs() < jump(i + dx).abs()
                {
                    continue;
                }
                let span = (gray[i + 3 * dx] - gray[i - 4 * dx]) * d.signum();
                if span < 85
                    || d.abs() * 3 > span
                    || jump(i - 4 * dx).abs() > 8
                    || jump(i + 4 * dx).abs() > 8
                {
                    continue;
                }
                if (1..=7)
                    .all(|k| (-2..=d.abs()).contains(&(jump(i - 4 * dx + k * dx) * d.signum())))
                {
                    marks[i] |= SOFT;
                }
            }
        }
        // Long straight ends where one side changes substantially and the other
        // stays nearly solid. Uniform stripes and the texture perimeter don't count.
        for x in 1..len {
            let mut start = 0;
            for y in 0..=lines {
                if y < lines && jump(y * dy + x * dx).abs() >= 55 {
                    continue;
                }
                if y >= start + 24 {
                    let spread = |c: usize| {
                        let mut lo = 255;
                        let mut hi = 0;
                        for k in start..y {
                            let v = gray[k * dy + c * dx];
                            lo = lo.min(v);
                            hi = hi.max(v)
                        }
                        hi - lo
                    };
                    let (a, b) = (spread(x - 1), spread(x));
                    if a.min(b) <= 12 && a.max(b) >= 60 {
                        for k in start..y {
                            marks[k * dy + x * dx] |= CUT
                        }
                    }
                }
                start = y + 1;
            }
        }
    }
    marks
}
