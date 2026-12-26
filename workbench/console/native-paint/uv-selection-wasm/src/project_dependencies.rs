//! Build both directions once, from identities only. Keep display names out
//! of the join: two nodes may have the same localized name.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

type Key = (String, String);

#[derive(Deserialize)]
struct Input {
    resources: Vec<(Key, String)>,
    links: Vec<(Key, Key, String)>,
}

#[derive(Serialize)]
struct Row {
    kind: String,
    id: String,
    name: String,
    missing: bool,
    uses: Vec<(usize, String)>,
    users: Vec<(usize, String)>,
}

#[derive(Default)]
struct Graph {
    index: HashMap<Key, usize>,
    rows: Vec<Row>,
}

impl Graph {
    fn resolve(&mut self, key: Key, name: Option<String>) -> usize {
        *self.index.entry(key).or_insert_with_key(|(kind, id)| {
            let index = self.rows.len();
            self.rows.push(Row {
                kind: kind.clone(),
                id: id.clone(),
                missing: name.is_none(),
                name: name.unwrap_or_else(|| id.clone()),
                uses: Vec::new(),
                users: Vec::new(),
            });
            index
        })
    }
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(input) = serde_json::from_slice::<Input>(bytes) else {
        return json!({"error":"工程依赖数据无效"});
    };
    let mut graph = Graph::default();
    for (key, name) in input.resources {
        graph.resolve(key, Some(name));
    }
    let mut seen = HashSet::new();
    for (from, to, label) in input.links {
        let source = graph.resolve(from, None);
        let target = graph.resolve(to, None);
        if seen.insert((source, target, label.clone())) {
            graph.rows[source].uses.push((target, label.clone()));
            graph.rows[target].users.push((source, label));
        }
    }
    let missing = graph.rows.iter().filter(|r| r.missing).count();
    json!({"rows":graph.rows,"links":seen.len(),"missing":missing})
}
