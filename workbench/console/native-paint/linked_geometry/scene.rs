// Keep selected meshes, their ancestors, joints and only the animation
// channels driving that closure. Local node IDs must survive a refresh.
use super::*;
use std::collections::{BTreeSet, HashSet};

impl Merge<'_> {
    fn put_named(&mut self, kind: &str, mut item: Value, label: String) -> Result<usize> {
        item["name"] = json!(label);
        if let Some(i) = self.dst[kind]
            .as_array()
            .and_then(|a| a.iter().position(|v| v["name"] == label))
        {
            self.dst[kind][i] = item;
            Ok(i)
        } else {
            self.append(kind, item)
        }
    }
    pub(super) fn hierarchy(
        &mut self,
        parts: &[Part],
        refresh: bool,
        overrides: &HashMap<usize, usize>,
    ) -> Result<()> {
        let nodes = self.src["nodes"].as_array().ok_or("源节点无效")?;
        let mut parent = vec![None; nodes.len()];
        for (i, node) in nodes.iter().enumerate() {
            for c in node["children"].as_array().into_iter().flatten() {
                if parent
                    .get_mut(index(c)?)
                    .ok_or("子节点越界")?
                    .replace(i)
                    .is_some()
                {
                    return Err("源节点拥有多个父节点".into());
                }
            }
        }
        let selected: HashSet<_> = parts.iter().map(|p| p.index).collect();
        let mut needed = BTreeSet::new();
        let mut pending: Vec<_> = selected.iter().copied().collect();
        let mut skins = BTreeSet::new();
        for p in parts {
            if let Some(s) = nodes.get(p.index).ok_or("物体越界")?.get("skin") {
                let id = index(s)?;
                if skins.insert(id) {
                    let skin = &self.src["skins"][id];
                    for j in skin["joints"]
                        .as_array()
                        .ok_or("缺少关节")?
                        .iter()
                        .chain(skin.get("skeleton"))
                    {
                        pending.push(index(j)?);
                    }
                }
            }
        }
        while let Some(i) = pending.pop() {
            if needed.insert(i) {
                if let Some(p) = *parent.get(i).ok_or("关节越界")? {
                    pending.push(p);
                }
            }
        }
        let mut visited = HashSet::new();
        let roots: Vec<_> = needed
            .iter()
            .copied()
            .filter(|&i| parent[i].is_none())
            .collect();
        let mut queue = roots.clone();
        while let Some(i) = queue.pop() {
            if !visited.insert(i) {
                return Err("骨骼层级循环".into());
            }
            for c in nodes[i]["children"].as_array().into_iter().flatten() {
                let c = index(c)?;
                if needed.contains(&c) {
                    queue.push(c)
                }
            }
        }
        if visited.len() != needed.len() {
            return Err("无效骨骼层级".into());
        }
        let mut ids = HashMap::new();
        let mut labels = HashSet::new();
        for p in parts {
            if !labels.insert(format!("{}{}", self.prefix, p.name)) {
                return Err("引用物体名称重复".into());
            }
            ids.insert(p.index, self.part(p, refresh, overrides)?);
        }
        let tag = format!("{}joint_", self.prefix);
        if refresh {
            let previous = self.dst["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|n| {
                    n["name"].as_str().is_some_and(|s| s.starts_with(&tag))
                        && n.get("mesh").is_none()
                })
                .count();
            if previous != needed.len() - parts.len() {
                return Err("骨骼层级已改变，请重新引用".into());
            }
        }
        for &i in needed.iter().filter(|i| !selected.contains(*i)) {
            let label = format!(
                "{}{}_{}",
                tag,
                i,
                self.src["nodes"][i]["name"].as_str().unwrap_or("")
            );
            if !labels.insert(label.clone()) {
                return Err("骨骼名称冲突".into());
            }
            let found = self.dst["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .position(|n| n["name"] == label);
            let dst = match (found, refresh) {
                (Some(j), true) if self.dst["nodes"][j].get("mesh").is_none() => j,
                (None, false) => self.append("nodes", json!({"name":label}))?,
                _ => return Err("骨骼结构变化或名称冲突，请重新引用".into()),
            };
            ids.insert(i, dst);
        }
        let translate = |v: &Value| -> Result<Value> {
            Ok(json!(ids.get(&index(v)?).ok_or("引用骨骼不完整")?))
        };
        let mut skin_ids = HashMap::new();
        for i in skins {
            let mut skin = self.src["skins"][i].clone();
            for j in skin["joints"].as_array_mut().unwrap() {
                *j = translate(j)?;
            }
            if let Some(s) = skin.get_mut("skeleton") {
                *s = translate(s)?;
            }
            if let Some(a) = skin.get_mut("inverseBindMatrices") {
                self.remap("accessors", a)?;
            }
            let j = self.put_named("skins", skin, format!("{}skin_{}", self.prefix, i))?;
            skin_ids.insert(i, j);
        }
        for &i in &needed {
            let src = &self.src["nodes"][i];
            let dst = &mut self.dst["nodes"][ids[&i]];
            dst.as_object_mut()
                .unwrap()
                .retain(|k, _| k == "name" || k == "mesh");
            for k in ["matrix", "translation", "rotation", "scale"] {
                if let Some(v) = src.get(k) {
                    dst[k] = v.clone();
                }
            }
            if selected.contains(&i) {
                if let Some(s) = src.get("skin") {
                    dst["skin"] = json!(skin_ids[&index(s)?]);
                }
                if let Some(w) = src.get("weights") {
                    dst["weights"] = w.clone();
                }
            }
            let mut children = vec![];
            for c in src["children"].as_array().into_iter().flatten() {
                if needed.contains(&index(c)?) {
                    children.push(translate(c)?);
                }
            }
            if !children.is_empty() {
                dst["children"] = json!(children);
            }
        }
        let scene = self.dst["scene"].as_u64().unwrap_or_default() as usize;
        let root_list = self.dst["scenes"][scene]["nodes"]
            .as_array_mut()
            .ok_or("缺少场景根节点")?;
        let owned: HashSet<_> = ids.values().copied().collect();
        root_list.retain(|v| !index(v).is_ok_and(|i| owned.contains(&i)));
        root_list.extend(roots.iter().map(|i| json!(ids[i])));
        let prefix = format!("{}clip_", self.prefix);
        if let Some(a) = self.dst["animations"].as_array_mut() {
            a.retain(|v| {
                !v["name"]
                    .as_str()
                    .is_some_and(|name| name.starts_with(&prefix))
            });
        }
        for (i, clip) in self.src["animations"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .enumerate()
        {
            let mut channels = vec![];
            let mut samplers = vec![];
            let mut used = HashMap::new();
            for mut ch in clip["channels"]
                .as_array()
                .ok_or("动画通道无效")?
                .iter()
                .cloned()
            {
                let node = index(&ch["target"]["node"])?;
                if !needed.contains(&node)
                    || ch["target"]["path"] == "weights" && !selected.contains(&node)
                {
                    continue;
                }
                ch["target"]["node"] = json!(ids[&node]);
                let s = index(&ch["sampler"])?;
                if let std::collections::hash_map::Entry::Vacant(e) = used.entry(s) {
                    let mut sampler = clip["samplers"].get(s).ok_or("动画采样越界")?.clone();
                    for k in ["input", "output"] {
                        self.remap("accessors", sampler.get_mut(k).ok_or("动画缺少数据")?)?;
                    }
                    e.insert(samplers.len());
                    samplers.push(sampler);
                }
                ch["sampler"] = json!(used[&s]);
                channels.push(ch);
            }
            if !channels.is_empty() {
                self.append("animations",json!({"name":format!("{}{}_{}",prefix,i,clip["name"].as_str().unwrap_or("")),"channels":channels,"samplers":samplers}))?;
            }
        }
        if self.dst["animations"].as_array().is_some_and(Vec::is_empty) {
            self.dst.as_object_mut().unwrap().remove("animations");
        }
        Ok(())
    }
}
