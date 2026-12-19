//! Fully smooth faces share a fan until a weld splits, merges or collapses.
//! Keep the previous representative of each corner, not its normal.
use super::{compact_edges, root, Edge};
use std::{cell::RefCell, collections::VecDeque};

struct Fans {
    aliases: Vec<u32>,
    roots: Vec<usize>,
}
const LIMIT: usize = 16 << 20;
thread_local! {
    static RECENT: RefCell<VecDeque<Fans>> = const { RefCell::new(VecDeque::new()) };
}
fn bytes(n: usize) -> usize {
    n * (4 + std::mem::size_of::<usize>())
}

pub(super) fn with_roots<T>(aliases: Vec<u32>, read: impl FnOnce(&[usize]) -> T) -> T {
    let n = aliases.len();
    // Matching by length only selects a candidate. Every triangle is checked.
    let prev = RECENT.with(|slots| {
        let mut slots = slots.borrow_mut();
        let i = slots.iter().position(|s| s.aliases.len() == n)?;
        slots.remove(i)
    });
    let fans = match prev {
        Some(old) if old.aliases == aliases => old,
        Some(old) => update(old, aliases),
        None => build(aliases),
    };
    let result = read(&fans.roots);
    if bytes(n) <= LIMIT {
        RECENT.with(|slots| {
            let mut slots = slots.borrow_mut();
            slots.push_front(fans);
            let mut used = 0;
            slots.truncate(64);
            slots.retain(|v| {
                used += bytes(v.aliases.len());
                used <= LIMIT
            });
        });
    }
    result
}

fn join(roots: &mut [usize], [a, b, c, d]: Edge) {
    for (i, j) in [(a, c), (b, d)] {
        let x = root(roots, i);
        let y = root(roots, j);
        roots[x] = y;
    }
}
fn build(aliases: Vec<u32>) -> Fans {
    let mut roots: Vec<_> = (0..aliases.len()).collect();
    for edge in compact_edges(&aliases).0 {
        join(&mut roots, edge);
    }
    for i in 0..roots.len() {
        roots[i] = root(&mut roots, i);
    }
    Fans { aliases, roots }
}
fn update(old: Fans, aliases: Vec<u32>) -> Fans {
    let mut dirty = vec![false; aliases.len()];
    let mut changed = 0;
    for (before, after) in old.aliases.chunks_exact(3).zip(aliases.chunks_exact(3)) {
        if before == after {
            continue;
        }
        changed += 3;
        if changed > aliases.len() / 4 {
            return build(aliases);
        }
        // All incident edges at both old and new endpoints can change.
        for &id in before.iter().chain(after) {
            if id != u32::MAX {
                dirty[id as usize] = true;
            }
        }
    }
    let mut roots = old.roots;
    let mut keys = Vec::new();
    let mut corners = Vec::new();
    for (f, tri) in aliases.chunks_exact(3).enumerate() {
        let i = 3 * f;
        if tri[0] == u32::MAX {
            roots[i..i + 3].copy_from_slice(&[i, i + 1, i + 2]);
        } else if tri.iter().any(|&x| dirty[x as usize]) {
            for j in i..i + 3 {
                if dirty[aliases[j] as usize] {
                    roots[j] = j;
                }
                corners.push(j);
            }
            keys.extend_from_slice(tri);
        }
    }
    // The subset contains the complete star of each dirty vertex, but
    // may omit incident faces at clean neighbors. Never rejoin those.
    for [a, b, c, d] in compact_edges(&keys).0 {
        for (x, y) in [(a, c), (b, d)] {
            if dirty[keys[x] as usize] {
                let i = root(&mut roots, corners[x]);
                let j = root(&mut roots, corners[y]);
                roots[i] = j;
            }
        }
    }
    for i in corners {
        roots[i] = root(&mut roots, i);
    }
    Fans { aliases, roots }
}
