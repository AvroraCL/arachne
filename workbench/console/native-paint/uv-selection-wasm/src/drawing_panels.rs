//! Data shared by the drawing panels and the paint command endpoint.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize, Serialize)]
struct Folder {
    name: String,
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct Transfer {
    ids: Vec<String>,
    folder: String,
    before: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Comps {
        views: Vec<Value>,
        layers: Vec<Value>,
        command: String,
        options: Value,
    },
    Palette {
        colors: Vec<String>,
    },
    Brushes {
        available: Vec<String>,
        folders: Vec<Folder>,
        transfer: Option<Transfer>,
    },
}

pub fn plan(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes) {
        Ok(Request::Comps { views, layers, command, options }) =>
            super::drawing_comps::plan(views, layers, &command, options)
                .unwrap_or_else(|error| json!({"error":error})),
        Ok(Request::Palette { colors }) => {
            let mut seen = HashSet::new();
            let mut palette = Vec::new();
            for color in colors {
                if color.len() != 7
                    || !color.starts_with('#')
                    || !color[1..].bytes().all(|c| c.is_ascii_hexdigit())
                {
                    return json!({"error":"配色应为六位十六进制颜色"});
                }
                let color = color.to_ascii_lowercase();
                if seen.insert(color.clone()) {
                    palette.push(color);
                }
            }
            json!({"colors":palette})
        }
        Ok(Request::Brushes {
            available,
            mut folders,
            transfer,
        }) => {
            // Keep one entry per installed preset. Never mutate brush assets when
            // their local shelf changes, including when deleting a folder.
            let mut names = HashSet::new();
            let mut unused: HashSet<_> = available.iter().map(String::as_str).collect();
            for folder in &mut folders {
                folder.name = folder.name.trim().to_owned();
                if !names.insert(folder.name.clone()) || folder.name.chars().count() > 64 {
                    return json!({"error":"分组名称重复或超过 64 个字符"});
                }
                folder.ids.retain(|id| unused.remove(id.as_str()));
            }
            if !names.contains("") {
                folders.insert(
                    0,
                    Folder {
                        name: String::new(),
                        ids: vec![],
                    },
                );
            }
            let base = folders.iter_mut().find(|f| f.name.is_empty()).unwrap();
            base.ids.extend(
                available
                    .iter()
                    .filter(|id| unused.remove(id.as_str()))
                    .cloned(),
            );
            if let Some(t) = transfer {
                let selected: HashSet<_> = t.ids.into_iter().collect();
                let mut moved = Vec::new();
                for folder in &mut folders {
                    folder.ids.retain(|id| {
                        if !selected.contains(id) {
                            return true;
                        }
                        moved.push(id.clone());
                        false
                    });
                }
                let Some(target) = folders.iter_mut().find(|f| f.name == t.folder) else {
                    return json!({"error":"目标分组不存在"});
                };
                let at = target
                    .ids
                    .iter()
                    .position(|id| Some(id) == t.before.as_ref())
                    .unwrap_or(target.ids.len());
                target.ids.splice(at..at, moved);
            }
            json!({"folders":folders})
        }
        Err(_) => json!({"error":"配色或笔刷分组数据无效"}),
    }
}

// Clip the rotated viewport to the image. The intersection of two convex
// quadrilaterals has at most eight vertices. Keep this hot path off the heap.
#[no_mangle]
pub extern "C" fn navigator_clip(points: &mut [[f64; 2]; 8]) -> usize {
    let mut n = 4;
    for (axis, sign, bound) in [(0, -1., 0.), (0, 1., 1.), (1, -1., 0.), (1, 1., 1.)] {
        if n == 0 {
            break;
        }
        let source = *points;
        let mut prev = source[n - 1];
        let count = n;
        n = 0;
        for &p in &source[..count] {
            let a = (prev[axis] - bound) * sign;
            let b = (p[axis] - bound) * sign;
            if (a < 0. && b > 0.) || (a > 0. && b < 0.) {
                let mut cut = [bound; 2];
                let other = 1 - axis;
                cut[other] = prev[other] + (p[other] - prev[other]) * a / (a - b);
                points[n] = cut;
                n += 1;
            }
            if b <= 0. {
                points[n] = p;
                n += 1;
            }
            prev = p;
        }
    }
    n
}
