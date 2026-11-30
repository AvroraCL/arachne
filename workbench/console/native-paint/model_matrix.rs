//! Matrix operations shared by GLB replay and live modeling.

use crate::mesh_vectors::Point;

pub(crate) type Matrix = [[f64; 4]; 4];

pub(crate) const IDENTITY: Matrix = [
    [1., 0., 0., 0.],
    [0., 1., 0., 0.],
    [0., 0., 1., 0.],
    [0., 0., 0., 1.],
];

pub(crate) fn rotation([x, y, z, w]: [f64; 4]) -> [Point; 3] {
    [
        [
            1. - 2. * (y * y + z * z),
            2. * (x * y - z * w),
            2. * (x * z + y * w),
        ],
        [
            2. * (x * y + z * w),
            1. - 2. * (x * x + z * z),
            2. * (y * z - x * w),
        ],
        [
            2. * (x * z - y * w),
            2. * (y * z + x * w),
            1. - 2. * (x * x + y * y),
        ],
    ]
}

pub(crate) fn multiply(left: Matrix, right: Matrix) -> Matrix {
    left.map(|[a, b, c, d]| {
        std::array::from_fn(|j| {
            a * right[0][j] + b * right[1][j] + c * right[2][j] + d * right[3][j]
        })
    })
}

pub(crate) fn solve(mut a: Matrix, mut b: Matrix) -> Option<Matrix> {
    // Partial pivoting on the full 4x4 basis also preserves scenes whose
    // accepted affine bottom row has floating-point round-off.
    for axis in 0..4 {
        let mut pivot = axis;
        for candidate in axis + 1..4 {
            if a[candidate][axis].abs() > a[pivot][axis].abs() {
                pivot = candidate;
            }
        }
        a.swap(axis, pivot);
        b.swap(axis, pivot);
        let diagonal = a[axis][axis];
        if diagonal == 0. || !diagonal.is_finite() {
            return None;
        }
        for row in axis + 1..4 {
            let factor = a[row][axis] / diagonal;
            for col in axis + 1..4 {
                a[row][col] -= factor * a[axis][col];
            }
            for col in 0..4 {
                b[row][col] -= factor * b[axis][col];
            }
        }
    }
    for row in (0..4).rev() {
        for col in 0..4 {
            for axis in (row + 1..4).rev() {
                b[row][col] -= a[row][axis] * b[axis][col];
            }
            b[row][col] /= a[row][row];
        }
    }
    b.iter()
        .flatten()
        .all(|value| value.is_finite())
        .then_some(b)
}
