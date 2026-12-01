//! Apply still and viewport render-visibility rules through Blender RNA.

use crate::{
    blender_api::{Api, Object, Result},
    cycles_visibility::{self, Flags},
};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
pub(crate) struct Request {
    overrides: Option<Flags>,
    hidden: Vec<String>,
    base: Option<Flags>,
}

pub(crate) fn base(scene: &Object<'_>) -> Result<Value> {
    let mut result = Flags::new();
    for object in scene.attr(c"objects")?.items()? {
        let hide =
            object.method(c"hide_get", &[])?.truth()? || object.attr(c"hide_render")?.truth()?;
        result.insert(object.attr(c"name")?.text()?.to_owned(), hide);
    }
    Ok(json!(result))
}

pub(crate) fn apply(api: &Api, scene: &Object<'_>, request: Request) -> Result<Value> {
    let overrides = request.overrides.unwrap_or_default();
    let objects = scene.attr(c"objects")?;
    let yes = api.boolean(true)?;
    let no = api.boolean(false)?;
    let visibility = |hide| if hide { &yes } else { &no };
    if let Some(base) = request.base {
        let mut lights = Flags::new();
        for object in objects.items()? {
            if object.attr(c"type")?.text()? == "LIGHT" {
                lights.insert(
                    object.attr(c"name")?.text()?.to_owned(),
                    object.attr(c"hide_render")?.truth()?,
                );
            }
        }
        let changes = cycles_visibility::viewport(
            base,
            &lights,
            &overrides,
            &request.hidden.into_iter().collect(),
        );
        for (name, hide) in changes {
            let object = objects.method(c"get", &[&api.string(&name)?])?;
            if object.truth()? {
                object.method(c"hide_set", &[visibility(hide)])?;
            }
        }
        return Ok(Value::Null);
    }
    if overrides.is_empty() && request.hidden.is_empty() {
        return Ok(json!({}));
    }
    let mut types = IndexMap::new();
    for object in objects.items()? {
        types.insert(
            object.attr(c"name")?.text()?.to_owned(),
            object.attr(c"type")?.text()?.to_owned(),
        );
    }
    let (changes, report) = cycles_visibility::render(&types, overrides, request.hidden)?;
    for (name, hide) in changes {
        objects
            .item(&api.string(&name)?)?
            .set(c"hide_render", visibility(hide))?;
    }
    Ok(json!(report))
}
