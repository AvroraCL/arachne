//! Install frozen UV textures and the verified shader graph in Blender RNA.

use crate::{
    blender_api::{Api, Json, Object, Result},
    blender_shader_graph::{
        material_recipe, BakedBindings, ChannelBindings, FrozenMaterial, GraphRecipe, Node, Port,
        Ports, Socket,
    },
};
use serde_json::{json, Value};
use std::{collections::HashMap, ffi::CString};

type Sockets<'a, 'py> = HashMap<&'a str, Object<'py>>;

struct Shader<'py> {
    api: &'py Api,
    values: Json<'py>,
    nodes: Object<'py>,
    links: Object<'py>,
    images: Object<'py>,
}

impl<'py> Shader<'py> {
    fn new(api: &'py Api, material: &Object<'py>, bpy: &Object<'py>) -> Result<Self> {
        let tree = material.attr(c"node_tree")?;
        Ok(Self {
            api,
            values: api.json()?,
            nodes: tree.attr(c"nodes")?,
            links: tree.attr(c"links")?,
            images: bpy.attr(c"data")?.attr(c"images")?,
        })
    }

    fn named_socket(
        &self,
        node: &Object<'py>,
        group: &std::ffi::CStr,
        name: &str,
    ) -> Result<Object<'py>> {
        node.attr(group)?.item(&self.api.string(name)?)
    }

    fn socket(
        &self,
        node: &Object<'py>,
        group: &std::ffi::CStr,
        address: Socket,
    ) -> Result<Object<'py>> {
        match address {
            Socket::Name(name) => self.named_socket(node, group, name),
            Socket::Index(index) => node.attr(group)?.item(&self.values.encode(&index)?),
        }
    }

    fn sockets<'a>(
        &self,
        nodes: &[Object<'py>],
        group: &std::ffi::CStr,
        addresses: &'a Ports,
    ) -> Result<Sockets<'a, 'py>> {
        addresses
            .iter()
            .map(|(&key, &Port(index, address))| {
                Ok((key, self.socket(&nodes[index], group, address)?))
            })
            .collect()
    }

    fn connect(&self, output: &Object<'py>, input: &Object<'py>) -> Result<()> {
        self.links.method(c"new", &[output, input])?;
        Ok(())
    }

    fn connect_internal(&self, nodes: &[Object<'py>], links: &[[Port; 2]]) -> Result<()> {
        for &[Port(output, output_socket), Port(input, input_socket)] in links {
            self.connect(
                &self.socket(&nodes[output], c"outputs", output_socket)?,
                &self.socket(&nodes[input], c"inputs", input_socket)?,
            )?;
        }
        Ok(())
    }

    fn load_image(&self, path: &str) -> Result<Object<'py>> {
        self.images.attr(c"load")?.call(
            &[&self.api.string(path)?],
            &[(c"check_existing", &self.api.boolean(false)?)],
        )
    }

    fn add_node(&self, kind: &str) -> Result<Object<'py>> {
        self.nodes.method(c"new", &[&self.api.string(kind)?])
    }

    fn create_nodes(
        &self,
        entries: &[Node<'_>],
        existing: Option<&Object<'py>>,
        mut create: impl FnMut(&Node<'_>) -> Result<Object<'py>>,
    ) -> Result<Vec<Object<'py>>> {
        let mut nodes = Vec::new();
        for (index, entry) in entries.iter().enumerate() {
            let node = if let Some(existing) = existing.filter(|_| index == 0) {
                existing.share()
            } else {
                create(entry)?
            };
            if let Some(label) = &entry.label {
                node.set(c"label", &self.api.string(label)?)?;
            }
            if let Some(texture) = &entry.texture {
                let image = self.load_image(texture.file)?;
                if texture.scalar {
                    image
                        .attr(c"colorspace_settings")?
                        .set(c"name", &self.api.string("Non-Color")?)?;
                    image.set(c"alpha_mode", &self.api.string("CHANNEL_PACKED")?)?;
                }
                node.set(c"image", &image)?;
                node.set(c"interpolation", &self.api.string("Linear")?)?;
                node.set(c"extension", &self.api.string("REPEAT")?)?;
            }
            for (name, value) in &entry.attributes {
                node.set(&CString::new(*name)?, &self.values.encode(value)?)?;
            }
            for (group, values) in [(c"inputs", &entry.inputs), (c"outputs", &entry.outputs)] {
                for (address, value) in values {
                    self.socket(&node, group, *address)?
                        .set(c"default_value", &self.values.encode(value)?)?;
                }
            }
            if let Some((&first, rest)) = entry.ramp.split_first() {
                let (&last, interior) = rest.split_last().ok_or("材质渐变缺少终点")?;
                let ramp = node.attr(c"color_ramp")?;
                ramp.set(c"interpolation", &self.api.string("LINEAR")?)?;
                let elements = ramp.attr(c"elements")?;
                for (index, (position, color)) in [(1, last), (0, first)] {
                    let element = elements.item(&self.values.encode(&index)?)?;
                    element.set(c"position", &self.values.encode(&position)?)?;
                    element.set(c"color", &self.values.encode(&color)?)?;
                }
                for (position, color) in interior {
                    let element = elements.method(c"new", &[&self.values.encode(position)?])?;
                    element.set(c"color", &self.values.encode(color)?)?;
                }
            }
            nodes.push(node);
        }
        Ok(nodes)
    }

    fn channel_targets<'a>(
        &self,
        bsdf: &Object<'py>,
        bindings: &'a ChannelBindings,
    ) -> Result<Sockets<'a, 'py>> {
        let nodes = self.create_nodes(&bindings.nodes, Some(bsdf), |entry| {
            let node = self.add_node(entry.kind)?;
            node.set(c"name", &self.api.string(&entry.suffix)?)?;
            Ok(node)
        })?;
        if let Some(Port(index, address)) = bindings.copy_color {
            let color = self
                .named_socket(bsdf, c"inputs", "Base Color")?
                .attr(c"default_value")?;
            self.socket(&nodes[index], c"inputs", address)?
                .set(c"default_value", &color)?;
        }
        for &(source, Port(index, address)) in &bindings.inherited_links {
            let links = self.named_socket(bsdf, c"inputs", source)?.attr(c"links")?;
            if links.truth()? {
                let source = links.item(&self.values.encode(&0)?)?.attr(c"from_socket")?;
                self.connect(&source, &self.socket(&nodes[index], c"inputs", address)?)?;
            }
        }
        self.connect_internal(&nodes, &bindings.links)?;
        self.sockets(&nodes, c"inputs", &bindings.inputs)
    }

    fn apply_channels(&self, bsdf: &Object<'py>, baked: BakedBindings<'_>) -> Result<Value> {
        let targets = self.channel_targets(bsdf, &baked.bindings)?;
        let mut report = serde_json::Map::new();
        for (name, texture) in baked.textures {
            if texture.report.applied {
                let image = self.load_image(texture.file)?;
                image
                    .attr(c"colorspace_settings")?
                    .set(c"name", &self.api.string(texture.report.color_space)?)?;
                let node = self.add_node("ShaderNodeTexImage")?;
                node.set(c"name", &self.api.string(&format!("Arachne_{name}"))?)?;
                node.set(c"image", &image)?;
                self.connect(
                    &self.named_socket(&node, c"outputs", "Color")?,
                    &targets[name],
                )?;
            }
            report.insert(name.to_owned(), serde_json::to_value(texture.report)?);
        }
        Ok(Value::Object(report))
    }

    fn apply_graph(
        &self,
        material: &Object<'py>,
        bsdf: &Object<'py>,
        graph: GraphRecipe<'_>,
    ) -> Result<Value> {
        for node in self.nodes.items()? {
            if node.attr(c"type")?.text()? == "OUTPUT_MATERIAL" {
                node.set(c"is_active_output", &self.api.boolean(false)?)?;
            }
        }
        enum Output<'a, 'py> {
            Sockets(Sockets<'a, 'py>),
            Reroute(Object<'py>),
        }
        let mut upstream = HashMap::<&str, Output<'_, '_>>::new();
        for instruction in &graph.recipes {
            let recipe = &instruction.recipe;
            let name = format!("Arachne {}", instruction.id);
            let (inputs, output) = if let Some(pbr) = &recipe.pbr {
                bsdf.set(c"name", &self.api.string(&name)?)?;
                bsdf.set(c"label", &self.api.string("基础 PBR")?)?;
                bsdf.set(
                    c"location",
                    &self.values.encode(&[instruction.x, -instruction.y])?,
                )?;
                let inputs = self.channel_targets(bsdf, &pbr.bindings)?;
                for (channel, value) in &pbr.values {
                    let target = &inputs[channel];
                    for link in target.attr(c"links")?.items()? {
                        self.links.method(c"remove", &[&link])?;
                    }
                    target.set(c"default_value", &self.values.encode(value)?)?;
                }
                let sockets =
                    HashMap::from([("surface", self.named_socket(bsdf, c"outputs", "BSDF")?)]);
                (inputs, Output::Sockets(sockets))
            } else {
                let nodes = self.create_nodes(&recipe.nodes, None, |entry| {
                    let node = self.add_node(entry.kind)?;
                    node.set(
                        c"name",
                        &self.api.string(&format!("{name}{}", entry.suffix))?,
                    )?;
                    node.set(
                        c"location",
                        &self.values.encode(&[
                            instruction.x + f64::from(entry.dx),
                            -instruction.y + f64::from(entry.dy),
                        ])?,
                    )?;
                    node.set(c"width", &self.values.encode(&210)?)?;
                    Ok(node)
                })?;
                self.connect_internal(&nodes, &recipe.links)?;
                if let Some(node) = nodes
                    .first()
                    .filter(|_| recipe.nodes[0].kind == "NodeReroute")
                {
                    (HashMap::new(), Output::Reroute(node.share()))
                } else {
                    (
                        self.sockets(&nodes, c"inputs", &recipe.inputs)?,
                        Output::Sockets(self.sockets(&nodes, c"outputs", &recipe.outputs)?),
                    )
                }
            };
            for (port, link) in instruction.incoming {
                let target = match &output {
                    Output::Reroute(node) => self.socket(node, c"inputs", Socket::Index(0))?,
                    Output::Sockets(_) => match inputs.get(port.as_str()) {
                        Some(target) => target.share(),
                        None => continue,
                    },
                };
                // Blender replaces reroute sockets as their inferred type changes.
                let source = upstream
                    .get(link.node.as_str())
                    .ok_or("材质图的上游节点不可用")?;
                let socket = match source {
                    Output::Reroute(node) => self.socket(node, c"outputs", Socket::Index(0))?,
                    Output::Sockets(sockets) => sockets
                        .get(link.port.as_str())
                        .ok_or("材质图的输出接口不可用")?
                        .share(),
                };
                self.connect(&socket, &target)?;
            }
            upstream.insert(instruction.id, output);
        }
        material.set_item(
            &self.api.string("arachne_material_fingerprint")?,
            &self.api.string(graph.fingerprint)?,
        )?;
        Ok(
            json!({"fingerprint":graph.fingerprint,"native":true,"nodes":self.nodes.len()?,
            "links":self.links.len()?,"paintStack":"baked-inputs"}),
        )
    }
}

pub(crate) fn apply<'py>(
    api: &'py Api,
    material: &Object<'py>,
    bpy: &Object<'py>,
    input: FrozenMaterial,
) -> Result<Value> {
    if !material.truth()? || !material.attr(c"use_nodes")?.truth()? {
        return Err("Registered material has no shader graph".into());
    }
    let shader = Shader::new(api, material, bpy)?;
    let mut bsdf = None;
    for node in shader.nodes.items()? {
        if node.attr(c"type")?.text()? == "BSDF_PRINCIPLED" {
            bsdf = Some(node);
            break;
        }
    }
    let bsdf = bsdf.ok_or("Registered material has no Principled BSDF")?;
    let plan = material_recipe(&input)?;
    let texture = shader.add_node("ShaderNodeTexImage")?;
    texture.set(c"image", &shader.load_image(plan.color)?)?;
    shader.connect(
        &shader.named_socket(&texture, c"outputs", "Color")?,
        &shader.named_socket(&bsdf, c"inputs", "Base Color")?,
    )?;
    let channels = match plan.channels {
        Some(channels) => shader.apply_channels(&bsdf, channels)?,
        None => json!({}),
    };
    let graph = plan
        .graph
        .map(|graph| shader.apply_graph(material, &bsdf, graph))
        .transpose()?;
    Ok(json!([channels, graph]))
}
