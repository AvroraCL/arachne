//! Scene hierarchy, disclosure and selection rules shared by the model editors.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
mod actions;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(untagged)]
enum Id {
    Number(i64),
    Text(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: Id,
    parent_id: Option<Id>,
    #[serde(default)]
    names: Vec<String>,
}

struct Tree<'a> {
    items: &'a [Item],
    by_id: HashMap<&'a Id, usize>,
    children: Vec<Vec<usize>>,
}

impl<'a> Tree<'a> {
    fn new(items: &'a [Item]) -> Self {
        let by_id: HashMap<_, _> = items
            .iter()
            .enumerate()
            .map(|(index, item)| (&item.id, index))
            .collect();
        let root = items.len();
        let mut children = vec![Vec::new(); root + 1];
        for (index, item) in items.iter().enumerate() {
            let parent = item
                .parent_id
                .as_ref()
                .filter(|parent| *parent != &item.id)
                .and_then(|parent| by_id.get(parent))
                .copied()
                .unwrap_or(root);
            children[parent].push(index);
        }
        Self {
            items,
            by_id,
            children,
        }
    }

    fn branches(&self, target: Option<&Id>) -> Vec<&Id> {
        let root = match target {
            None => self.items.len(),
            Some(id) => match self.by_id.get(id) {
                Some(&index) => index,
                None => return Vec::new(),
            },
        };
        let mut stack = vec![root];
        let mut seen = HashSet::new();
        let mut branches = Vec::new();
        while let Some(index) = stack.pop() {
            let children = &self.children[index];
            if children.is_empty() || !seen.insert(index) {
                continue;
            }
            if let Some(item) = self.items.get(index) {
                branches.push(&item.id);
            }
            stack.extend(children);
        }
        branches
    }

    fn ancestors(&self, target: &Id) -> Vec<&Id> {
        let mut result = Vec::new();
        let mut visited = HashSet::new();
        let mut next = self.by_id.get(target).copied();
        while let Some(index) = next.filter(|index| visited.insert(*index)) {
            let Some(parent) = self.items[index].parent_id.as_ref() else {
                break;
            };
            result.push(parent);
            next = self.by_id.get(parent).copied();
        }
        result
    }
}

fn matches_needle(names: &[String], query: &str) -> bool {
    query.is_empty() || names.iter().any(|name| name.contains(query))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    index: usize,
    depth: usize,
    ancestor_guides: Vec<bool>,
    has_next: bool,
    has_children: bool,
    expanded: bool,
    matched: bool,
}

fn rows(
    tree: &Tree<'_>,
    query: &str,
    filtering: bool,
    filter: Option<&HashSet<Id>>,
    collapsed: &HashSet<Id>,
) -> Vec<Row> {
    let matched: Vec<_> = tree
        .items
        .iter()
        .map(|item| {
            filter.is_none_or(|ids| ids.contains(&item.id)) && matches_needle(&item.names, query)
        })
        .collect();
    let mut included = matched.clone();
    if filtering {
        for (index, &chosen) in matched.iter().enumerate() {
            if !chosen {
                continue;
            }
            let mut item = &tree.items[index];
            while let Some(parent) = item.parent_id.as_ref().and_then(|id| tree.by_id.get(id)) {
                if included[*parent] {
                    break;
                }
                included[*parent] = true;
                item = &tree.items[*parent];
            }
        }
    }
    let filtered_children: Vec<Vec<_>> = tree
        .children
        .iter()
        .map(|children| {
            children
                .iter()
                .copied()
                .filter(|&index| included[index])
                .collect()
        })
        .collect();
    let mut stack = Vec::new();
    let mut result = Vec::new();
    let mut visited = vec![false; tree.items.len()];
    let mut guides = Vec::new();
    let push_siblings = |stack: &mut Vec<(usize, usize, bool)>, siblings: &[usize], depth| {
        for (index, &item) in siblings.iter().enumerate().rev() {
            stack.push((item, depth, index + 1 < siblings.len()));
        }
    };
    push_siblings(&mut stack, &filtered_children[tree.items.len()], 0);
    while let Some((index, depth, has_next)) = stack.pop() {
        if std::mem::replace(&mut visited[index], true) {
            continue;
        }
        guides.truncate(depth);
        let children = &filtered_children[index];
        let has_children = !children.is_empty();
        let expanded = has_children && (filtering || !collapsed.contains(&tree.items[index].id));
        result.push(Row {
            index,
            depth,
            ancestor_guides: guides.clone(),
            has_next,
            has_children,
            expanded,
            matched: matched[index],
        });
        if expanded {
            guides.push(has_next);
            push_siblings(&mut stack, children, depth + 1);
        }
    }
    result
}

fn click(selected: Vec<usize>, target: usize, already_active: bool, extend: bool) -> Value {
    let mut selected = if extend { selected } else { Vec::new() };
    if !selected.contains(&target) {
        selected.push(target);
    } else if already_active {
        selected.retain(|&item| item != target);
        return json!({"active":selected.last(),"selected":selected});
    }
    json!({"active":target,"selected":selected})
}

fn step(
    rows: &[Id],
    active: Option<&Id>,
    forward: bool,
    mut selected: Vec<Id>,
    extend: bool,
) -> Value {
    if rows.is_empty() {
        return Value::Null;
    }
    let index = active.and_then(|id| rows.iter().position(|item| item == id));
    let next = &rows[match (forward, index) {
        (true, Some(index)) => (index + 1).min(rows.len() - 1),
        (false, Some(index)) => index.saturating_sub(1),
        (true, None) => 0,
        (false, None) => rows.len() - 1,
    }];
    if !extend {
        selected.clear();
    }
    selected.push(next.clone());
    let mut seen = HashSet::new();
    selected.retain(|item| seen.insert(item.clone()));
    json!({"active":next,"selected":selected})
}

fn fold_level(tree: &Tree<'_>, collapsed: &HashSet<Id>, expand: bool) -> Value {
    let rows = rows(tree, "", false, None, collapsed);
    if expand {
        let branches: Vec<_> = rows
            .iter()
            .filter(|row| row.has_children)
            .map(|row| &tree.items[row.index].id)
            .collect();
        return json!({"rootCollapsed":false,"branches":branches});
    }
    let deepest = rows
        .iter()
        .filter(|row| row.expanded)
        .map(|row| row.depth)
        .max();
    let branches: Vec<_> = rows
        .iter()
        .filter(|row| row.expanded && Some(row.depth) == deepest)
        .map(|row| &tree.items[row.index].id)
        .collect();
    json!({"rootCollapsed":deepest.is_none(),"branches":branches})
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Rows {
        items: Vec<Item>,
        query: String,
        filtering: bool,
        filter: Option<HashSet<Id>>,
        collapsed: HashSet<Id>,
    },
    Branches {
        items: Vec<Item>,
        root_id: Option<Id>,
    },
    Ancestors {
        items: Vec<Item>,
        target: Id,
    },
    NameMatches {
        names: Vec<Vec<String>>,
        query: String,
    },
    FoldLevel {
        items: Vec<Item>,
        collapsed: HashSet<Id>,
        expand: bool,
    },
    Click {
        selected: Vec<usize>,
        target: usize,
        already_active: bool,
        extend: bool,
    },
    Step {
        rows: Vec<Id>,
        active: Option<Id>,
        forward: bool,
        selected: Vec<Id>,
        extend: bool,
    },
    ValidateNames {
        names: Value,
    },
    Rename {
        items: Vec<actions::NamedItem>,
        selected: HashSet<Id>,
        template: Value,
    },
    Context {
        items: Vec<actions::ItemState>,
        selected: Vec<Id>,
        target: Option<Id>,
        outline: bool,
        render: actions::RenderFlags,
    },
    RenderPatch {
        items: Vec<actions::ItemState>,
        selected: HashSet<Id>,
        visible: bool,
        render: actions::RenderFlags,
    },
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes) {
        Ok(Request::Rows {
            items,
            query,
            filtering,
            filter,
            collapsed,
        }) => json!(rows(
            &Tree::new(&items),
            &query,
            filtering,
            filter.as_ref(),
            &collapsed
        )),
        Ok(Request::Branches { items, root_id }) => {
            json!(Tree::new(&items).branches(root_id.as_ref()))
        }
        Ok(Request::Ancestors { items, target }) => json!(Tree::new(&items).ancestors(&target)),
        Ok(Request::NameMatches { names, query }) => json!(names
            .iter()
            .map(|labels| matches_needle(labels, &query))
            .collect::<Vec<_>>()),
        Ok(Request::FoldLevel {
            items,
            collapsed,
            expand,
        }) => fold_level(&Tree::new(&items), &collapsed, expand),
        Ok(Request::Click {
            selected,
            target,
            already_active,
            extend,
        }) => click(selected, target, already_active, extend),
        Ok(Request::Step {
            rows,
            active,
            forward,
            selected,
            extend,
        }) => step(&rows, active.as_ref(), forward, selected, extend),
        Ok(Request::ValidateNames { names }) => actions::validate_names(&names)
            .map(|_| Value::Null)
            .unwrap_or_else(|error| json!({"error":error})),
        Ok(Request::Rename {
            items,
            selected,
            template,
        }) => actions::renamed(items, selected, template)
            .unwrap_or_else(|error| json!({"error":error})),
        Ok(Request::Context {
            items,
            selected,
            target,
            outline,
            render,
        }) => actions::context(&items, selected, target, outline, &render),
        Ok(Request::RenderPatch {
            items,
            selected,
            visible,
            render,
        }) => actions::render_patch(items, selected, visible, &render),
        Err(_) => json!({"error":"物体大纲参数无效"}),
    }
}
