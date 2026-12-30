//! Filters use the registered UV grid. A missing sample breaks a run so
//! disconnected charts separated by empty texels cannot exchange values.
use super::{Coverage, Op};
use std::collections::VecDeque;

#[derive(Clone, Copy)]
enum Pass {
    Mean,
    Max,
    Min,
}

pub(super) fn radius(op: &Op, side: usize) -> usize {
    let r = match *op {
        Op::DirectionalBlur { radius, .. }
        | Op::Blur { radius }
        | Op::Sharpen { radius, .. }
        | Op::Dilate { radius }
        | Op::Erode { radius }
        | Op::Outline { radius } => radius,
        _ => return 0,
    };
    (r.clamp(1, 12) * side).div_ceil(1024)
}

// Sliding mean or monotone queue, O(n) even at export resolution.
fn pass(src: &[f32], out: &mut [f32], width: usize, radius: usize, mode: Pass, vertical: bool) {
    let height = src.len() / width;
    let (lines, length, step) = if vertical {
        (width, height, width)
    } else {
        (height, width, 1)
    };
    let mut queue: VecDeque<usize> = VecDeque::new();
    for line in 0..lines {
        let start = if vertical { line } else { line * width };
        let at = |i: usize| src[start + i * step];
        let mut end = 0;
        while end < length {
            if at(end).is_nan() {
                end += 1;
                continue;
            }
            let first = end;
            while end < length && !at(end).is_nan() {
                end += 1;
            }
            queue.clear();
            let mut nonzero_end = first;
            let (mut left, mut right, mut sum) = (first, first, 0f64);
            for i in first..end {
                while left + radius < i {
                    if matches!(mode, Pass::Mean) {
                        sum -= f64::from(at(left));
                    }
                    if queue.front() == Some(&left) {
                        queue.pop_front();
                    }
                    left += 1;
                }
                while right < end && right <= i + radius {
                    let x = at(right);
                    if matches!(mode, Pass::Mean) {
                        if x != 0. { nonzero_end = right + 1; }
                        sum += f64::from(x);
                    } else {
                        while queue.back().is_some_and(|&j| {
                            if matches!(mode, Pass::Max) {
                                at(j) <= x
                            } else {
                                at(j) >= x
                            }
                        }) {
                            queue.pop_back();
                        }
                        queue.push_back(right);
                    }
                    right += 1;
                }
                if left >= nonzero_end {
                    sum = 0.;
                } else if sum <= 0. {
                    sum = (left..right).map(|j| f64::from(at(j))).sum();
                }
                out[start + i * step] = match queue.front() {
                    Some(&j) => at(j),
                    None => (sum / (right - left) as f64) as f32,
                };
            }
        }
    }
}

pub(super) fn filter<T: Coverage>(
    op: &Op,
    values: &[T],
    ids: &[isize],
    count: usize,
) -> Option<Vec<f32>> {
    let side = count.isqrt();
    if side == 0 || side * side != count {
        return None;
    }
    let r = radius(op, side);
    let first = (*ids.iter().min()? as usize / side) * side;
    let last = (*ids.iter().max()? as usize / side + 1) * side;
    let mut source = vec![f32::NAN; last - first];
    for (&id, &value) in ids.iter().zip(values) {
        source[id as usize - first] = value.into() as f32;
    }
    if matches!(op, Op::Blur { .. }) {
        super::blur::plane(&mut source, side, r);
        return Some(ids.iter().map(|&id| source[id as usize - first]).collect());
    }
    if let Op::DirectionalBlur { angle, .. } = *op {
        let (dy, dx) = angle.to_radians().sin_cos();
        let offsets: Vec<_> = (1..=r)
            .map(|i| {
                (
                    (dx * i as f32).round() as isize,
                    (dy * i as f32).round() as isize,
                )
            })
            .collect();
        return Some(
            ids.iter()
                .map(|&id| {
                    let i = id - first as isize;
                    let w = side as isize;
                    let (mut sum, mut n) = (source[i as usize], 1);
                    for sign in [-1, 1] {
                        let mut previous = i;
                        for &(x, y) in &offsets {
                            if !(0..w).contains(&(i % w + sign * x)) {
                                break;
                            }
                            let at = i + sign * (x + w * y);
                            if at == previous {
                                continue;
                            }
                            let Some(&v) = source.get(at as usize) else {
                                break;
                            };
                            if v.is_nan() {
                                break;
                            }
                            sum += v;
                            n += 1;
                            previous = at;
                        }
                    }
                    sum / n as f32
                })
                .collect(),
        );
    }
    let run = |mode| {
        let mut mid = vec![f32::NAN; source.len()];
        let mut result = vec![f32::NAN; source.len()];
        pass(&source, &mut mid, side, r, mode, false);
        pass(&mid, &mut result, side, r, mode, true);
        result
    };
    let field = run(match op {
        Op::Dilate { .. } | Op::Outline { .. } => Pass::Max,
        Op::Erode { .. } => Pass::Min,
        _ => Pass::Mean,
    });
    let inner = matches!(op, Op::Outline { .. }).then(|| run(Pass::Min));
    Some(
        ids.iter()
            .map(|&id| {
                let i = id as usize - first;
                if let Op::Sharpen { amount, .. } = *op {
                    (source[i] + amount * (source[i] - field[i])).clamp(0., 1.)
                } else if let Some(inner) = &inner {
                    field[i] - inner[i]
                } else {
                    field[i]
                }
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blocked_blur_matches_sliding_mean_across_gaps_and_partial_strips() {
        for (w,h,r) in [(1,1,4),(15,3,1),(16,20,3),(39,81,12),(128,63,44)] {
            let src: Vec<f32> = (0..w*h).map(|i| {
                if (i%w==7 && i/w<28) || i%113==0 {f32::NAN}
                else if i%9 < 5 {0.} else { ((i*163)%997) as f32/997. }
            }).collect();
            let mut mid=vec![f32::NAN;src.len()];
            let mut expected=mid.clone();
            pass(&src,&mut mid,w,r,Pass::Mean,false);
            pass(&mid,&mut expected,w,r,Pass::Mean,true);
            let mut actual=src;
            super::super::blur::plane(&mut actual,w,r);
            for (i,(a,b)) in actual.iter().zip(&expected).enumerate() {
                assert_eq!(a.to_bits(),b.to_bits(),"width={w}, index={i}");
            }
        }
    }

    #[test]
    fn filters_use_area_and_do_not_cross_empty_uvs() {
        let ids: Vec<_> = (0..25).collect();
        let mut x = [0f32; 25];
        x[12] = 1.;
        let run = |op, x: &[f32]| filter(&op, x, &ids, 25).unwrap();
        let line = |angle| run(Op::DirectionalBlur { radius: 1, angle }, &x);
        assert_eq!((line(0.)[11], line(0.)[7]), (1. / 3., 0.));
        assert_eq!((line(90.)[11], line(90.)[7]), (0., 1. / 3.));
        let large = run(Op::Dilate { radius: 1 }, &x);
        assert_eq!(large.iter().sum::<f32>(), 9.);
        assert_eq!(run(Op::Erode { radius: 1 }, &large), x);
        assert_eq!(run(Op::Outline { radius: 1 }, &large)[12], 0.);
        let blurred = run(Op::Blur { radius: 1 }, &x);
        assert_eq!(blurred[12], 1. / 9.);
        assert!(
            run(
                Op::Sharpen {
                    radius: 1,
                    amount: 1.
                },
                &blurred
            )[6] > blurred[6]
        );
        assert_eq!(
            filter(&Op::Dilate { radius: 1 }, &[1f32, 0., 0.], &[2, 4, 5], 25).unwrap(),
            [1., 0., 0.]
        );
    }
}
