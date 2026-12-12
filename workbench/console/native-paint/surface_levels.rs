//! Exact center samples for live material previews. Both sizes are sampled from
//! the original atlas because a 256 grid is offset from a 512 grid by half a cell.
use crate::glb_surface_cache::ATLAS;
use crate::registration_atlas::Atlas;
use crate::registration_cache::{write_npz, CacheReader, NumericArray};
use std::path::Path;

const ORIGINAL: [&str; 4] = ["owner", "xyz", "collision", "protected"];
const MEDIUM: [&str; 4] = ["owner_512", "xyz_512", "collision_512", "protected_512"];
const SMALL: [&str; 4] = ["owner_256", "xyz_256", "collision_256", "protected_256"];

pub(crate) fn select(map: &CacheReader, step: usize) -> ([&'static str; 4], usize, usize) {
    let names = match step {
        8 => MEDIUM,
        16 => SMALL,
        _ => return (ORIGINAL, ATLAS, step),
    };
    if names.iter().all(|name| map.has_array(name)) {
        (names, ATLAS / step, 1)
    } else {
        // Original caches have only the full resolution arrays.
        (ORIGINAL, ATLAS, step)
    }
}

// A preview mask and its underlying paint must refer to the same 4K texel.
// Rows are reversed only when the packed pixels leave the compositor.
pub(crate) fn mask_uv(id: usize, side: usize) -> [f64; 2] {
    let step = ATLAS / side;
    let axis = |cell| (cell * step + step / 2) as f64 / (ATLAS - 1) as f64;
    [axis(id % side), 1. - axis(id / side)]
}

fn sample<T: Copy>(values: &[T], width: usize, step: usize) -> Vec<T> {
    let mut samples = Vec::with_capacity((width / step).pow(2));
    for row in values.chunks_exact(width).skip(step / 2).step_by(step) {
        samples.extend(row.iter().skip(step / 2).step_by(step).copied());
    }
    samples
}

fn reduced(atlas: &Atlas, width: usize, step: usize) -> Atlas {
    Atlas {
        owner: sample(&atlas.owner, width, step),
        xyz: sample(&atlas.xyz, width, step),
        collision: sample(&atlas.collision, width, step),
        protected: sample(&atlas.protected, width, step),
    }
}

fn arrays<'a>(
    atlas: &'a mut Atlas,
    shape: &'a [usize; 3],
    names: [&'static str; 4],
) -> [(&'static str, NumericArray<'a>); 4] {
    let plane = &shape[..2];
    [
        (names[0], NumericArray::scratch(&mut atlas.owner, plane)),
        (
            names[1],
            NumericArray::scratch(atlas.xyz.as_flattened_mut(), shape),
        ),
        (names[2], NumericArray::scratch(&mut atlas.collision, plane)),
        (names[3], NumericArray::scratch(&mut atlas.protected, plane)),
    ]
}

pub(crate) fn write(path: &Path, mut atlas: Atlas) -> Result<(), Box<dyn std::error::Error>> {
    let mut medium = reduced(&atlas, ATLAS, 8);
    let mut small = reduced(&atlas, ATLAS, 16);
    write_npz(
        path,
        arrays(&mut atlas, &[ATLAS, ATLAS, 3], ORIGINAL)
            .into_iter()
            .chain(arrays(&mut medium, &[512, 512, 3], MEDIUM))
            .chain(arrays(&mut small, &[256, 256, 3], SMALL))
            .map(Ok),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn levels_match_original_npz_reader_including_boundaries() {
        let dir = std::env::temp_dir().join(format!("atlas-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("surface.npz");
        let side = 64;
        let pixels = side * side;
        let mut atlas = Atlas {
            owner: (0..pixels).map(|i| i as i32 - 10).collect(),
            xyz: (0..pixels)
                .map(|i| [i as f32, -(i as f32), i as f32 * 0.001])
                .collect(),
            protected: (0..pixels).map(|i| (i % 3 == 0) as u8).collect(),
            collision: (0..pixels).map(|i| (i % 5 == 0) as u8).collect(),
        };
        let shape = [side, side, 3];
        write_npz(
            &path,
            arrays(&mut atlas, &shape, ORIGINAL).into_iter().map(Ok),
        )
        .unwrap();
        let mut reader = CacheReader::open(&path).unwrap();
        for step in [8, 16] {
            assert_eq!(select(&reader, step), (ORIGINAL, ATLAS, step));
            let sampled = reduced(&atlas, side, step);
            let plane = [Some(side); 2];
            assert_eq!(
                reader.array::<i32>("owner", &plane, step).unwrap(),
                sampled.owner
            );
            assert_eq!(
                reader.array::<u8>("protected", &plane, step).unwrap(),
                sampled.protected
            );
            assert_eq!(
                reader.array::<u8>("collision", &plane, step).unwrap(),
                sampled.collision
            );
            assert_eq!(
                reader
                    .array::<f32>("xyz", &[Some(side), Some(side), Some(3)], step)
                    .unwrap(),
                sampled.xyz.as_flattened()
            );
        }
        drop(reader);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
