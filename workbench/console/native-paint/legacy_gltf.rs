//! Indexed access to Blender's viewport GLBs, including custom topology tags.

use crate::glb_binary::{split_glb, AccessorDirectory, Component, Rows};
use serde::Deserialize;
use std::collections::BTreeMap;

const INVALID: &str = "旧工程的视口 GLB 无效";
pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
pub(crate) struct Scene {
    pub(crate) meshes: Vec<Mesh>,
    pub(crate) nodes: Vec<Node>,
    #[serde(default)]
    pub(crate) materials: Vec<Material>,
}

#[derive(Deserialize)]
pub(crate) struct Node {
    pub(crate) name: Option<String>,
    pub(crate) mesh: Option<usize>,
}

#[derive(Deserialize)]
pub(crate) struct Material {
    pub(crate) name: Option<String>,
    pub(crate) extras: Option<MaterialExtras>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MaterialExtras {
    pub(crate) source_material: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct Mesh {
    pub(crate) name: Option<String>,
    pub(crate) primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
pub(crate) struct Primitive {
    mode: Option<u32>,
    indices: Option<usize>,
    pub(crate) material: Option<usize>,
    pub(crate) attributes: BTreeMap<String, usize>,
}

pub(crate) struct LegacyGlb<'a> {
    pub(crate) scene: Scene,
    directory: AccessorDirectory,
    binary: &'a [u8],
}

impl<'a> LegacyGlb<'a> {
    pub(crate) fn parse(data: &'a [u8]) -> Result<Self> {
        let (json, binary) = split_glb(data).map_err(|_| INVALID)?;
        Ok(Self {
            scene: serde_json::from_slice(json)?,
            directory: serde_json::from_slice(json)?,
            binary,
        })
    }

    pub(crate) fn attribute(
        &self,
        part: &Primitive,
        name: &str,
        kind: &str,
        columns: usize,
    ) -> Result<Rows<'a>> {
        let id = part.attributes.get(name).copied().ok_or(INVALID)?;
        self.rows(id, kind, columns)
    }

    pub(crate) fn indices(&self, part: &Primitive) -> Result<Rows<'a>> {
        if part.mode.unwrap_or(4) != 4 {
            return Err(INVALID.into());
        }
        let rows = self.rows(part.indices.ok_or(INVALID)?, "SCALAR", 1)?;
        if rows.component == Component::F32 || rows.shape.count % 3 != 0 {
            return Err(INVALID.into());
        }
        Ok(rows)
    }

    fn rows(&self, id: usize, kind: &str, columns: usize) -> Result<Rows<'a>> {
        let entry = self
            .directory
            .accessors
            .get(id)
            .filter(|item| item.kind == kind)
            .ok_or(INVALID)?;
        let rows = Rows::read(self.binary, &self.directory, entry, columns)?;
        if !matches!(
            rows.component,
            Component::U8 | Component::U16 | Component::U32 | Component::F32
        ) {
            return Err(INVALID.into());
        }
        Ok(rows)
    }
}

pub(crate) fn legacy_values<const N: usize>(rows: &Rows<'_>, index: usize) -> Result<[f64; N]> {
    let row = rows.row(index).ok_or(INVALID)?;
    let size = rows.component.size();
    // Compare the exporter payload verbatim, independent of display normalization.
    Ok(std::array::from_fn(|column| {
        let bytes = &row[column * size..(column + 1) * size];
        if rows.component == Component::F32 {
            f64::from(f32::from_le_bytes(bytes.try_into().unwrap()))
        } else {
            rows.component.integer(bytes).unwrap() as f64
        }
    }))
}
