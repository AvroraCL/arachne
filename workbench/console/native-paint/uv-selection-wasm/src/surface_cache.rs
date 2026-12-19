//! Small per-worker LRU for immutable connectivity. Reuse requires exact
//! equality, so edits, split seams and collapsed animated faces are safe.
use std::{collections::VecDeque, rc::Rc};

pub struct Plans<K, V> {
    entries: VecDeque<(K, Rc<V>, usize)>,
    bytes: usize,
    limit: usize,
}
impl<K: PartialEq, V> Plans<K, V> {
    pub const fn new(limit: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            bytes: 0,
            limit,
        }
    }
    pub fn get(&mut self, key: K, build: impl FnOnce(&K) -> (V, usize)) -> Rc<V> {
        if let Some(i) = self.entries.iter().position(|e| e.0 == key) {
            let hit = self.entries.remove(i).unwrap();
            let plan = hit.1.clone();
            self.entries.push_back(hit);
            return plan;
        }
        let (plan, bytes) = build(&key);
        let plan = Rc::new(plan);
        if bytes <= self.limit {
            while self.bytes + bytes > self.limit || self.entries.len() >= 64 {
                self.bytes -= self.entries.pop_front().unwrap().2;
            }
            self.entries.push_back((key, plan.clone(), bytes));
            self.bytes += bytes;
        }
        plan
    }
}
