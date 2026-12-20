use super::{Domain, NodeSpec};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::LazyLock;

pub(super) type NodeSpecs = IndexMap<String, NodeSpec>;

pub(super) struct Schema {
    material: NodeSpecs,
    brush: NodeSpecs,
    pub(super) optional_pbr: Map<String, Value>,
    pub(super) brush_ranges: IndexMap<String, [f64; 2]>,
    pub(super) brush_images: Vec<String>,
    pub(super) brush_image_max_size: f64,
    texture_spaces: HashSet<String>,
    pub(super) ui: Value,
}

pub(super) static SCHEMA: LazyLock<Schema> = LazyLock::new(Schema::new);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Preset {
    Material,
    LibraryMaterial,
    Brush,
}

impl Schema {
    fn new() -> Self {
        let mut data: Value = serde_json::from_str(include_str!("catalog.json")).unwrap();
        let channels = data["channels"].as_object().unwrap();
        let channel_ports = channels
            .iter()
            .map(|(key, value)| (key.clone(), value["type"].clone()))
            .collect::<Map<_, _>>();
        let channel_defaults = channels
            .iter()
            .map(|(key, value)| (key.clone(), value["value"].clone()))
            .collect::<Map<_, _>>();
        let optional_pbr = channel_defaults
            .iter()
            .filter(|(key, _)| !matches!(key.as_str(), "color" | "metallic" | "roughness"))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        let mut pbr_defaults = channel_defaults;
        pbr_defaults["color"] = json!("#808080");
        pbr_defaults["roughness"] = json!(0.5);
        let labels = data["portNames"].as_object().unwrap();
        let port_names: Map<_, _> = ["input", "output"]
            .into_iter()
            .map(|key| (key.to_owned(), labels[key].clone()))
            .chain(
                channels
                    .iter()
                    .map(|(key, channel)| (key.clone(), channel["name"].clone())),
            )
            .chain(
                labels
                    .iter()
                    .map(|(key, label)| (key.clone(), label.clone())),
            )
            .collect();
        let mut material = data["material"].take();
        material["paint"]["outputs"] = json!(channel_ports);
        material["paint"]["defaults"] = json!({});
        material["sourceStack"] = json!({"name":"图层合成","inputs":channel_ports,"outputs":channel_ports,"defaults":{"layerId":""}});
        material["pbr"]["inputs"] = material["paint"]["outputs"].clone();
        material["pbr"]["defaults"] = Value::Object(pbr_defaults);
        material["principled"]["inputs"] = material["pbr"]["inputs"].clone();
        let base = material["pbr"]["defaults"].as_object().unwrap().clone();
        material["principled"]["defaults"].as_object_mut().unwrap().extend(base);
        let material: NodeSpecs = serde_json::from_value(material).unwrap();
        let brush_ranges =
            serde_json::from_value::<IndexMap<String, [f64; 2]>>(data["brushParamRanges"].clone())
                .unwrap();
        let brush_images: Vec<String> =
            serde_json::from_value(data["brushImageFields"].clone()).unwrap();
        let mut brush = data["brush"].take();
        let defaults = brush["brush"]["defaults"].as_object_mut().unwrap();
        defaults.extend(data["brushTipDefaults"].as_object().unwrap().clone());
        for key in &brush_images {
            defaults.insert(key.clone(), json!(""));
        }
        brush["brush"]["inputs"] = Value::Object(
            brush_ranges
                .keys()
                .map(|key| (key.clone(), json!("scalar")))
                .collect(),
        );
        let brush: NodeSpecs = ["reroute", "value", "math"]
            .into_iter()
            .map(|key| (key.into(), material[key].clone()))
            .chain(serde_json::from_value::<NodeSpecs>(brush).unwrap())
            .collect();
        let brush_image_max_size = data["brushImageMaxSize"].as_f64().unwrap();
        let mut texture_spaces = HashSet::from(["auto".to_owned()]);
        let mut texture_choices = vec![json!(["auto", "读取图像配置（ICC）"])];
        for group in data["colorGroups"].as_array().unwrap() {
            for choice in group[1].as_array().unwrap() {
                let space = choice[0].as_str().unwrap();
                if !matches!(space, "gray-g22" | "gray-linear") {
                    texture_spaces.insert(space.to_owned());
                    texture_choices.push(choice.clone());
                }
            }
        }
        let ui = json!({
            "nodeTypes": material,
            "brushNodeTypes": brush,
            "libraryNodeTypes": material.iter().filter(|(key, _)| !matches!(key.as_str(), "paint" | "sourceStack" | "glass")).collect::<IndexMap<_, _>>(),
            "channels": data["channels"],
            "packedLayouts": data["packedLayouts"],
            "colorGroups": data["colorGroups"],
            "textureColorSpaces": texture_choices,
            "wavePatterns": data["wavePatterns"],
            "waveProfiles": data["waveProfiles"],
            "brushTipDefaults": data["brushTipDefaults"],
            "brushParamRanges": brush_ranges,
            "brushImageFields": brush_images,
            "brushImageMaxSize": brush_image_max_size,
            "portNames": port_names,
        });
        Self {
            material,
            brush,
            optional_pbr,
            brush_ranges,
            brush_images,
            brush_image_max_size,
            texture_spaces,
            ui,
        }
    }

    pub(super) fn specs(&self, domain: Domain) -> &NodeSpecs {
        match domain {
            Domain::Material => &self.material,
            Domain::Brush => &self.brush,
        }
    }

    pub(super) fn optional_brush(&self, key: &str) -> bool {
        matches!(key, "flow" | "spacing" | "smoothing" | "pressureSize")
            || self.ui["brushTipDefaults"].get(key).is_some()
            || self.brush_images.iter().any(|image| image == key)
    }

    pub(super) fn texture_space(&self, space: &str) -> bool {
        self.texture_spaces.contains(space)
    }

    pub(super) fn wave_option(&self, field: &str, value: &str) -> bool {
        let key = if field == "pattern" {
            "wavePatterns"
        } else {
            "waveProfiles"
        };
        self.ui[key].get(value).is_some()
    }
}

pub(super) fn node(
    domain: Domain,
    kind: &str,
    id: &str,
    x: f64,
    y: f64,
) -> Result<Value, &'static str> {
    let spec = SCHEMA.specs(domain).get(kind).ok_or(match domain {
        Domain::Material => "不支持的材质节点",
        Domain::Brush => "不支持的节点",
    })?;
    let mut params = spec.defaults.clone();
    if kind == "image" {
        params.insert("colorSpace".into(), json!("auto"));
    }
    Ok(json!({"id":id,"type":kind,"x":x,"y":y,"params":params}))
}

pub(super) fn default_graph(
    preset: &Preset,
    values: &Map<String, Value>,
    channels: Option<&[String]>,
) -> Value {
    let link = |from: &str, to: &str, port: &str| json!({"from":{"node":from,"port":port},"to":{"node":to,"port":port}});
    let material_node = |kind, x, y| node(Domain::Material, kind, kind, x, y).unwrap();
    let (domain, nodes, links) = match preset {
        Preset::Material => {
            let mut links = SCHEMA.material["paint"]
                .outputs
                .keys()
                .filter(|port| channels.is_none_or(|channels| channels.contains(port)))
                .map(|port| link("paint", "pbr", port))
                .collect::<Vec<_>>();
            let mut nodes = Vec::new();
            if !links.is_empty() {
                nodes.push(material_node("paint", 40., 90.));
            }
            let mut pbr = material_node("pbr", 360., 60.);
            if channels.is_some() {
                let params = pbr["params"].as_object_mut().unwrap();
                params.extend(values.clone());
                params.retain(|key, value| SCHEMA.optional_pbr.get(key) != Some(value));
            }
            nodes.extend([pbr, material_node("output", 680., 80.)]);
            links.push(link("pbr", "output", "surface"));
            (Domain::Material, nodes, links)
        }
        Preset::LibraryMaterial => {
            let mut pbr = material_node("pbr", 40., 40.);
            pbr["params"]
                .as_object_mut()
                .unwrap()
                .extend(values.clone());
            (
                Domain::Material,
                vec![pbr, material_node("output", 370., 80.)],
                vec![link("pbr", "output", "surface")],
            )
        }
        Preset::Brush => {
            let mut brush = node(Domain::Brush, "brush", "brush", 40., 40.).unwrap();
            for (key, default) in brush["params"].as_object_mut().unwrap() {
                if let Some(value) = values.get(key) {
                    *default = value.clone();
                }
            }
            for key in ["inkColor", "brushBlend"] {
                if let Some(value) = values.get(key) {
                    brush["params"][key] = value.clone();
                }
            }
            let output = node(Domain::Brush, "output", "output", 370., 80.).unwrap();
            (
                Domain::Brush,
                vec![brush, output],
                vec![link("brush", "output", "brush")],
            )
        }
    };
    json!({"version":1,"material":domain.as_str(),"nodes":nodes,"links":links})
}
