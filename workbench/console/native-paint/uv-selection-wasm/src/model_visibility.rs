//! Viewport visibility and isolation over a parent-first model hierarchy.
use std::slice::{from_raw_parts, from_raw_parts_mut};

const OWN: u8 = 1;
const ORIGINAL: u8 = 2;
const OBJECT: u8 = 4;
const LOCAL_ROOT: u8 = 8;
const VISIBLE: u8 = 16;
const IN_LOCAL: u8 = 32;
const NO_OBJECT: u32 = u32::MAX;

/// Update the model and return local-view, hidden-object and accepted flags.
/// # Safety
/// Parents and nodes have count entries. A parent is -1 or precedes its child.
/// Targets have target_count entries and are valid node indices. Nodes is disjoint.
#[no_mangle]
pub unsafe extern "C" fn update_model_visibility(
    parents: *const i32,
    nodes: *mut u8,
    count: usize,
    targets: *const u32,
    target_count: usize,
    action: u32,
    mut local: bool,
) -> u32 {
    let (parents, nodes, targets) = unsafe {
        (
            from_raw_parts(parents, count),
            from_raw_parts_mut(nodes, count),
            from_raw_parts(targets, target_count),
        )
    };
    let mut accepted = true;
    match action {
        0 => {}
        1 => {
            let index = targets[0] as usize;
            let parent = parents[index];
            accepted = nodes[index] & IN_LOCAL != 0
                && (parent < 0 || nodes[parent as usize] & VISIBLE != 0);
            if accepted {
                nodes[index] ^= OWN;
            }
        }
        2 => {
            for &index in targets {
                nodes[index as usize] &= !OWN;
            }
        }
        3 => {
            for &index in targets {
                let mut current = index as i32;
                while current >= 0 {
                    nodes[current as usize] |= OWN;
                    current = parents[current as usize];
                }
            }
        }
        4 => {
            for node in nodes.iter_mut().filter(|node| **node & OBJECT != 0) {
                *node = (*node & !OWN) | ((*node & ORIGINAL) >> 1);
            }
        }
        5 => {
            local = true;
            for &index in targets {
                nodes[index as usize] |= LOCAL_ROOT;
            }
        }
        6 => {
            local = false;
            for node in &mut *nodes {
                *node &= !LOCAL_ROOT;
            }
        }
        _ => unreachable!("unknown model visibility operation"),
    }
    let mut has_hidden = local;
    for (index, &parent) in parents.iter().enumerate() {
        let parent = usize::try_from(parent)
            .ok()
            .map(|id| nodes[id])
            .unwrap_or(VISIBLE);
        let mut state = nodes[index] & (OWN | ORIGINAL | OBJECT | LOCAL_ROOT);
        let own = state & OWN != 0;
        let visible = own && parent & VISIBLE != 0;
        let in_local = !local || state & LOCAL_ROOT != 0 || parent & IN_LOCAL != 0;
        let status = if !in_local {
            0
        } else if !own {
            1
        } else if !visible {
            2
        } else {
            3
        };
        if visible {
            state |= VISIBLE;
        }
        if in_local {
            state |= IN_LOCAL;
        }
        nodes[index] = state | (status << 6);
        has_hidden |= state & OBJECT != 0 && own != (state & ORIGINAL != 0);
    }
    u32::from(local) | u32::from(has_hidden) << 1 | u32::from(accepted) << 2
}

fn selection_members(count: usize, indices: &[u32]) -> Vec<bool> {
    let mut members = vec![false; count];
    for &index in indices {
        members[index as usize] = true;
    }
    members
}

/// Apply an object selection as stable indices in viewport order.
/// # Safety
/// All input slices have their declared lengths and contain valid indices.
/// Active is a valid index or NO_OBJECT. Output has one header and count
/// indices of capacity and is disjoint from every input.
#[no_mangle]
pub unsafe extern "C" fn plan_model_object_selection(
    states: *const u8,
    count: usize,
    previous: *const u32,
    previous_count: usize,
    targets: *const u32,
    target_count: usize,
    active: u32,
    action: u32,
    output: *mut u32,
) -> usize {
    let (states, previous, targets) = unsafe {
        (
            from_raw_parts(states, count),
            from_raw_parts(previous, previous_count),
            from_raw_parts(targets, target_count),
        )
    };
    let eligible = |index: u32| {
        const REQUIRED: u8 = OBJECT | VISIBLE | IN_LOCAL;
        states[index as usize] & REQUIRED == REQUIRED
    };
    let selected: Vec<_> = match action {
        0 => (0..count as u32).filter(|&index| eligible(index)).collect(),
        1 => {
            let old = selection_members(count, previous);
            (0..count as u32)
                .filter(|&index| eligible(index) && !old[index as usize])
                .collect()
        }
        2 | 3 | 5 => {
            let mut members = vec![false; count];
            let start = if action == 3 { previous } else { &[] };
            start
                .iter()
                .chain(targets)
                .copied()
                .filter(|&index| {
                    (action != 5 || eligible(index))
                        && !std::mem::replace(&mut members[index as usize], true)
                })
                .collect()
        }
        4 => {
            let remove = selection_members(count, targets);
            previous
                .iter()
                .copied()
                .filter(|&index| !remove[index as usize])
                .collect()
        }
        6 => previous
            .iter()
            .copied()
            .filter(|&index| states[index as usize] & VISIBLE != 0)
            .collect(),
        _ => unreachable!("unknown model selection operation"),
    };
    let keep_active = match action {
        1 => false,
        6 => active == NO_OBJECT || states[active as usize] & VISIBLE != 0,
        _ => selected.contains(&active),
    };
    let active = if keep_active {
        active
    } else {
        selected.last().copied().unwrap_or(NO_OBJECT)
    };
    // Output slots are written before JS reads them, including an empty selection.
    unsafe {
        output.write(active);
        std::ptr::copy_nonoverlapping(selected.as_ptr(), output.add(1), selected.len());
    }
    selected.len()
}
