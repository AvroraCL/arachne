//! Present the same layer hierarchy in drawing and material panels.

use super::{append_tree, Error, Request, Tree};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Options {
    material: bool,
    #[serde(default)]
    query: String,
    #[serde(default)]
    collapsed: BTreeSet<String>,
    filter: Option<Vec<bool>>,
    reveal_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    index: usize,
    depth: usize,
    open: bool,
    visible: bool,
    lock_owner: Option<usize>,
}

struct Rows<'a> {
    options: &'a Options,
    tree: &'a Tree<'a>,
    rows: Vec<Row>,
}

impl Rows<'_> {
    fn visit(
        &mut self,
        parent: usize,
        depth: usize,
        ancestor_matches: bool,
        parent_visible: bool,
        parent_lock: Option<usize>,
    ) {
        for &index in self.tree.children[parent].iter().rev() {
            let item = &self.tree.layers[index];
            let options = self.options;
            let matches = ancestor_matches
                || options.filter.as_ref().is_none_or(|filter| filter[index])
                    && item.title.contains(&options.query);
            let open = item.group()
                && (!options.query.is_empty()
                    || options.filter.is_some()
                    || !options.collapsed.contains(&item.id));
            let visible = parent_visible && item.visible;
            let lock_owner = parent_lock.or_else(|| item.locked.then_some(index));
            let before = self.rows.len();
            self.rows.push(Row {
                index,
                depth,
                open,
                visible,
                lock_owner,
            });
            if open {
                self.visit(index, depth + 1, matches, visible, lock_owner);
            }
            if !matches
                && self.rows.len() == before + 1
                && options.reveal_id.as_deref() != Some(&item.id)
            {
                self.rows.pop();
            }
        }
    }
}

pub(super) fn run(request: &Request) -> Result<Value, Error> {
    let options = request.tree_view.as_ref().ok_or("图层列表参数无效")?;
    let tree = Tree::build(&request.layers, options.material)?;
    let root = tree.layers.len();
    if request.operation == "layerTreeOrder" {
        if request.target_id.is_null() {
            return Ok(json!(tree.ordered));
        }
        let mut order = Vec::new();
        if let Some(parent) = request.target_id.as_str().and_then(|id| tree.by_id.get(id)) {
            append_tree(&mut order, &tree.children, *parent);
        }
        return Ok(json!(order));
    }
    if options
        .filter
        .as_ref()
        .is_some_and(|filter| filter.len() != root)
    {
        return Err("图层列表参数无效".into());
    }
    let mut presentation = Rows {
        options,
        tree: &tree,
        rows: Vec::with_capacity(root),
    };
    presentation.visit(root, 0, false, true, None);
    Ok(json!(presentation.rows))
}
