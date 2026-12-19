// Compare a surviving leading stroke with the right-hand ends of the same
// type samples as the native scanner. Never infer from the serial's spelling.
const FONTS: &[u8] = include_bytes!("../proof_views/inspection/labels/type-samples.bin");
const CHARS: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
type Mask = [u16; 21];

fn template(font: &[u8], index: usize) -> Mask {
    let start = index * 42;
    std::array::from_fn(|y| {
        let offset = start + 2 * y;
        u16::from_le_bytes([font[offset], font[offset + 1]])
    })
}
fn similarity(a: &Mask, b: &Mask) -> u32 {
    let mut common = 0;
    let mut total = 0;
    for (&x, &y) in a.iter().zip(b) {
        common += (x & y).count_ones();
        total += x.count_ones() + y.count_ones();
    }
    200 * common / total.max(1)
}

#[derive(Clone, Copy)]
struct Span {
    l: usize,
    r: usize,
    t: usize,
    b: usize,
}
impl Span {
    fn grid(self, pixels: &[u8], width: usize, cols: usize) -> Mask {
        std::array::from_fn(|j| {
            let y = self.t + (2 * j + 1) * (self.b - self.t) / 42;
            let mut row = 0;
            for i in 0..cols {
                let x = self.l + (2 * i + 1) * (self.r - self.l) / (2 * cols);
                if pixels[y * width + x] < 128 {
                    row |= 1 << i;
                }
            }
            row
        })
    }
}

// Require a real fragment, a separator and at least two readable neighbours.
// Use the full line height so that the missing lower stroke also counts.
pub fn leading(pixels: &[u8], w: usize, h: usize, raw: &str) -> Option<u8> {
    let tail = raw.strip_prefix('-')?.as_bytes();
    if !(2..=10).contains(&tail.len()) || h < 24 {
        return None;
    }
    let mut spans: Vec<Span> = vec![];
    for x in 0..w {
        for y in 0..h {
            if pixels[y * w + x] >= 128 {
                continue;
            }
            if spans.last().is_none_or(|s| s.r < x) {
                if spans.len() == tail.len() + 2 {
                    return None;
                }
                spans.push(Span {
                    l: x,
                    r: x + 1,
                    t: y,
                    b: y + 1,
                });
            }
            let s = spans.last_mut()?;
            s.r = x + 1;
            s.t = s.t.min(y);
            s.b = s.b.max(y + 1);
        }
    }
    if spans.len() != tail.len() + 2 {
        return None;
    }
    let (frag, sep) = (spans[0], spans[1]);
    let end = &spans[2..];
    let top = end.iter().map(|s| s.t).min()?;
    let base = end.iter().map(|s| s.b).max()?;
    let height = base - top;
    let fw = frag.r - frag.l;
    let fh = frag.b - frag.t;
    if height < 20
        || fw < 5
        || fw * 2 >= height
        || fh * 3 < height
        || fh * 4 > height * 3
        || frag.t.abs_diff(top) > height / 7
        || sep.r - sep.l < height / 4
        || sep.b - sep.t > height / 3
        || (sep.t + sep.b).abs_diff(top + base) > height / 2
    {
        return None;
    }
    let mut context = vec![];
    for (&ch, &s) in tail.iter().zip(end) {
        if s.b - s.t < height * 3 / 4 || s.r - s.l < 4 {
            return None;
        }
        context.push((CHARS.iter().position(|&c| c == ch)?, s.grid(pixels, w, 15)));
    }
    let width = end.iter().map(|s| s.r - s.l).max()?;
    let columns = (15 * fw + width / 2) / width;
    if !(3..=9).contains(&columns) {
        return None;
    }
    let fragment = Span {
        t: top,
        b: base,
        ..frag
    };
    let grids: Vec<_> = (columns.saturating_sub(1).max(3)..=(columns + 1).min(10))
        .map(|k| (k, fragment.grid(pixels, w, k)))
        .collect();
    let mut votes = vec![];
    for font in FONTS.chunks_exact(CHARS.len() * 42) {
        let quality = context
            .iter()
            .map(|(i, m)| similarity(m, &template(font, *i)))
            .min()?;
        if quality < 82 {
            continue;
        }
        let (mut best, mut second) = ((0, 0), 0);
        for (index, &ch) in CHARS.iter().enumerate() {
            let shape = template(font, index);
            let score = grids
                .iter()
                .map(|(k, grid)| similarity(grid, &shape.map(|r| r >> (15 - k))))
                .max()?;
            if score > best.0 {
                second = best.0;
                best = (score, ch);
            } else {
                second = second.max(score);
            }
        }
        if best.0 >= 88 && best.0 >= second + 9 {
            votes.push((quality, best.1));
        }
    }
    let &(score, letter) = votes.iter().max()?;
    let mut support = 0;
    for (quality, ch) in votes {
        if quality + 5 < score {
            continue;
        }
        if ch != letter {
            return None;
        }
        support += 1;
    }
    (support >= 2).then_some(letter)
}
