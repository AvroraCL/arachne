//! An accessor may contain multiple distant UV islands. The same vertex
//! must keep a single mapping across all index buffers using that accessor.
//! Never duplicate geometry, change indices or separate a crossing triangle.
use super::{BTreeMap, BTreeSet, Grid, Layout, RegisteredGlb, Result};

type Owners = BTreeMap<isize, Vec<u16>>;

/// The last UDIM row is one tile shorter. A triangle can cross the
/// missing corner even when all three of its vertices are legal.
pub(super) fn check_terminal_corner(model: &RegisteredGlb<'_>, slot: usize) -> Result<()> {
    let mut seen = BTreeSet::new();
    for part in model
        .plan
        .primitives
        .iter()
        .filter(|p| p.material == slot as isize)
    {
        if !seen.insert((part.uv, part.indices)) {
            continue;
        }
        let primitive = model.primitive(part)?;
        let uv = primitive.uv.as_ref().ok_or("UDIM 网格缺少 UV")?;
        let mut vertices = primitive.vertex_order();
        for _ in 0..primitive.triangle_count() {
            let triangle = std::array::from_fn(|_| uv.vector(vertices.next().unwrap()));
            if !crate::registration_surface::valid_udim_triangle(triangle) {
                return Err(format!(
                    "网格 {} 图元 {} 的三角面越过 UDIM 1999 边界",
                    part.mesh, part.primitive
                )
                .into());
            }
        }
    }
    Ok(())
}

pub(super) fn fold(
    model: &RegisteredGlb<'_>,
    slot: usize,
    locations: &BTreeMap<isize, Option<usize>>,
    layout: &Layout,
    grid: &mut Grid,
) -> Result<Owners> {
    let [cols, rows] = grid.size();
    let mut used: BTreeSet<_> = locations.values().copied().flatten().collect();
    used.extend(layout.tiles.iter().map(|t| t.number));
    // No more than (longest - 1)^2 distinct tiles can yield a denser atlas.
    let capacity = (cols.max(rows) - 1).pow(2);
    if used.len() > capacity {
        return Ok(Owners::new());
    }
    let mut owners = Owners::new();
    if locations.values().any(Option::is_none) {
        let mut seen = BTreeSet::new();
        for part in model
            .plan
            .primitives
            .iter()
            .filter(|p| p.material == slot as isize)
        {
            if locations[&part.uv].is_some() || !seen.insert((part.uv, part.indices)) {
                continue;
            }
            let primitive = model.primitive(part)?;
            let uv = primitive.uv.as_ref().ok_or("UDIM 网格缺少 UV")?;
            let tiles = owners
                .entry(part.uv)
                .or_insert_with(|| vec![0; uv.shape.count]);
            let mut vertices = primitive.vertex_order();
            for _ in 0..primitive.triangle_count() {
                let corners: [usize; 3] = std::array::from_fn(|_| vertices.next().unwrap());
                let Some(tile) = Grid::owner(corners.into_iter().map(|i| uv.vector(i))) else {
                    return Ok(Owners::new());
                };
                for i in corners {
                    if tiles[i] != 0 && tiles[i] != tile {
                        return Ok(Owners::new());
                    }
                    tiles[i] = tile;
                }
            }
        }
        for (&id, tiles) in &mut owners {
            let uv = model.read(id as usize, "VEC2", 2)?;
            let mut previous = 0;
            for (i, tile) in tiles.iter_mut().enumerate() {
                // Unused vertices remain intact, including vertices referenced
                // only by another material in a shared buffer.
                if *tile == 0 {
                    let Some(cell) = Grid::owner(std::iter::once(uv.vector(i))) else {
                        return Ok(Owners::new());
                    };
                    *tile = cell;
                }
                if *tile != previous {
                    used.insert(usize::from(*tile));
                    previous = *tile;
                    if used.len() > capacity {
                        return Ok(Owners::new());
                    }
                }
            }
        }
    }
    if !grid.pack(used) {
        owners.clear();
    }
    Ok(owners)
}
