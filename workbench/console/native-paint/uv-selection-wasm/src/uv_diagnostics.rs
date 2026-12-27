//! Local distortion and exact overlaps for the evaluated texture set.
//! Results are in triangle order, independent of material seam duplication.
use super::{area, overlap, Point, Uv};
#[path = "uv_stitch.rs"]
mod stitch;
#[path = "uv_tile_metrics.rs"]
mod tile_metrics;
#[path = "../../texel_density.rs"]
mod texel_density;
use serde::Deserialize;
use serde_json::{json, Value};
pub(super) use texel_density::{minimum, stretch};

#[derive(Deserialize)]
struct Input {
    positions: Vec<Point>,
    uv: Vec<Uv>,
    indices: Vec<usize>,
}
#[derive(Clone, Copy)]
struct Bounds {
    min: Uv,
    max: Uv,
}
impl Bounds {
    fn union(mut self, b: Self) -> Self {
        for i in 0..2 {
            self.min[i] = self.min[i].min(b.min[i]);
            self.max[i] = self.max[i].max(b.max[i]);
        }
        self
    }
    fn meets(self, b: Self) -> bool {
        (0..2).all(|i| self.min[i] < b.max[i] && b.min[i] < self.max[i])
    }
}
struct Face {
    index: usize,
    bounds: Bounds,
    uv: [Uv; 3],
}
struct Tree {
    bounds: Bounds,
    first: usize,
    last: usize,
    children: Option<Box<[Tree; 2]>>,
}
impl Tree {
    fn build(faces: &mut [Face], first: usize) -> Self {
        let bounds = faces.iter().fold(faces[0].bounds, |b, t| b.union(t.bounds));
        let last = first + faces.len();
        let children = if faces.len() <= 8 {
            None
        } else {
            let axis = usize::from(bounds.max[1] - bounds.min[1] > bounds.max[0] - bounds.min[0]);
            let center = |f: &Face| f.bounds.min[axis] + f.bounds.max[axis];
            let mid = faces.len() / 2;
            faces.select_nth_unstable_by(mid, |a, b| {
                center(a).total_cmp(&center(b)).then(a.index.cmp(&b.index))
            });
            let (a, b) = faces.split_at_mut(mid);
            Some(Box::new([
                Self::build(a, first),
                Self::build(b, first + mid),
            ]))
        };
        Tree {
            bounds,
            first,
            last,
            children,
        }
    }
    // One actual partner is sufficient. Completely stacked copies do not
    // materialize a list of every pair of triangles.
    fn hit(&self, faces: &[Face], face: &Face, budget: &mut usize) -> Option<usize> {
        self.hit_where(faces, face, budget, &|_| true)
    }
    fn hit_where(
        &self,
        faces: &[Face],
        face: &Face,
        budget: &mut usize,
        include: &impl Fn(usize) -> bool,
    ) -> Option<usize> {
        if *budget == 0 || !self.bounds.meets(face.bounds) {
            return None;
        }
        *budget -= 1;
        if let Some(node) = &self.children {
            node[0]
                .hit_where(faces, face, budget, include)
                .or_else(|| node[1].hit_where(faces, face, budget, include))
        } else {
            faces[self.first..self.last]
                .iter()
                .find(|t| {
                    t.index != face.index
                        && include(t.index)
                        && face.bounds.meets(t.bounds)
                        && overlap(&t.uv, &face.uv)
                })
                .map(|t| t.index)
        }
    }
}

#[derive(Deserialize)]
struct Request {
    parts: Option<Vec<Input>>,
    stitch: Option<stitch::Stitch>,
    candidates: Option<stitch::Search>,
    size: [u32; 2],
    #[serde(default)]
    tiles: Vec<[u32; 2]>,
}

fn inspect(request: Request) -> Result<Value, &'static str> {
    let size = request.size;
    if !size.iter().all(|n| (1..=65536).contains(n)) {
        return Err("贴图尺寸无效");
    }
    let parts = match (request.parts, request.stitch, request.candidates) {
        (Some(parts), None, None) => parts,
        (None, Some(request), None) => return stitch::plan(request, size),
        (None, None, Some(request)) => return stitch::find(request, size),
        _ => return Err("UV 检查数据无效"),
    };
    let mut pages = tile_metrics::Pages::new(size, &request.tiles)?;
    let mut minimum = Vec::new();
    let mut triangles = Vec::new();
    let mut ratio = Vec::new();
    let mut mirrored = Vec::new();
    let mut densities = Vec::new();
    let (mut world, mut atlas) = (0., 0.);
    for part in parts {
        if part.indices.len() % 3 != 0
            || part
                .indices
                .iter()
                .any(|&i| i >= part.uv.len() || i >= part.positions.len())
        {
            return Err("UV 三角面索引无效");
        }
        if part.indices.len() / 3 + ratio.len() > crate::capacity::TRIANGLES {
            return Err("三角面超过 UV 检查容量");
        }
        for tri in part.indices.chunks_exact(3) {
            let index = ratio.len();
            let mut uv = [0, 1, 2].map(|i| part.uv[tri[i]]);
            let positions = [0, 1, 2].map(|i| part.positions[tri[i]]);
            let Some((s, a, b, weak)) = pages.face(index, positions, uv)? else {
                minimum.push(0u32);
                ratio.push(0u16);
                densities.push(0.);
                continue;
            };
            world += a;
            minimum.push(weak.round() as u32);
            atlas += b;
            densities.push((b / a).sqrt());
            ratio.push((s * 1000.).round() as u16);
            // glTF uses V down. A positive signed area is mirrored in DCC UVs.
            if area(uv[0], uv[1], uv[2]) > 0. {
                mirrored.push(index);
            } else {
                uv.swap(1, 2);
            }
            let bounds = uv.iter().fold(
                Bounds {
                    min: uv[0],
                    max: uv[0],
                },
                |b, &p| b.union(Bounds { min: p, max: p }),
            );
            triangles.push(Face { index, bounds, uv });
        }
    }
    let mut flags = vec![false; ratio.len()];
    let mut budget = 24_000_000;
    if !triangles.is_empty() {
        let tree = Tree::build(&mut triangles, 0);
        for t in &triangles {
            if flags[t.index] {
                continue;
            }
            if let Some(other) = tree.hit(&triangles, t, &mut budget) {
                flags[t.index] = true;
                flags[other] = true;
            }
            if budget == 0 {
                break;
            }
        }
    }
    let overlapping = flags
        .into_iter()
        .enumerate()
        .filter_map(|(i, yes)| yes.then_some(i))
        .collect::<Vec<_>>();
    let mean = if world > 0. {
        (atlas / world).sqrt()
    } else {
        1.
    };
    let density = densities
        .into_iter()
        .map(|v| (1000. * v / mean).round() as u16)
        .collect::<Vec<_>>();
    Ok(
        json!({"stretch":ratio,"density":density,"mirrored":mirrored,"outside":pages.outside,
        "pageCount":1+request.tiles.len(),"missingTiles":pages.missing,"crossing":pages.crossing,
        "overlap":overlapping,"complete":budget>0,"minimum":minimum,"size":size,"texels":if world>0.{mean}else{0.}}),
    )
}

pub(crate) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "UV 检查数据无效")
        .and_then(inspect)
        .unwrap_or_else(|error| json!({"error":error}))
}
