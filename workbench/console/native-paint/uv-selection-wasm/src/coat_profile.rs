//! Compile a coating to regular layers so masks stay live and old renderers
//! understand the result. Each placement is relative to the same anchor.
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Profile {
    source: String,
    channel: String,
    width: u8,
    depth: i32,
    rim: i32,
    shadow: u8,
}

pub fn plan(bytes: &[u8]) -> Result<Vec<Value>, &'static str> {
    const BAD: &str = "涂层边缘设置无效";
    let p: Profile = serde_json::from_slice(bytes).map_err(|_| BAD)?;
    if p.source.is_empty()
        || !matches!(p.channel.as_str(), "mask" | "coverage")
        || !(1..=12).contains(&p.width)
        || !(-100..=100).contains(&p.depth)
        || !(-100..=100).contains(&p.rim)
        || p.shadow > 100
        || (p.depth == 0 && p.rim == 0 && p.shadow == 0)
    {
        return Err(BAD);
    }
    let anchor = |blend: &str| {
        json!({"kind":"anchor","source":p.source,"channel":p.channel,
        "enabled":true,"opacity":1,"blend":blend})
    };
    let filter = |kind: &str, r: u8| json!({"kind":kind,"enabled":true,"opacity":1,"blend":"replace","radius":r});
    let mut ops = vec![json!({"op":"update","id":p.source,"patch":{"anchorPoint":true}})];
    let mut add = |label: &str, k: &str, value: f64, effects: Vec<Value>| {
        let mut values = super::material_stack::default_values();
        values[k] = json!(value);
        ops.push(json!({"op":"add","kind":"fill","placement":{"targetId":p.source,"zone":"above"},
            "patch":{"name":label,"channels":{"color":false,"metallic":false,"roughness":false,(k):true},
              "values":values,"maskBase":0,"maskEnabled":true,"maskEffects":effects}}));
    };
    let soft = p.width.div_ceil(3);
    if p.shadow != 0 {
        // Dilation minus the original isolates the outer ring.
        add(
            "接触阴影",
            "ao",
            1. - p.shadow as f64 / 100.,
            vec![
                anchor("replace"),
                filter("dilate", p.width),
                anchor("subtract"),
                filter("blur", soft),
            ],
        );
    }
    if p.rim != 0 {
        // Retain only the inner half of the outline. Sign selects lip or groove.
        add(
            if p.rim > 0 {
                "漆边凸起"
            } else {
                "漆边凹陷"
            },
            "height",
            0.5 + p.rim as f64 / 200.,
            vec![
                anchor("replace"),
                filter("outline", p.width),
                anchor("multiply"),
                filter("blur", soft),
            ],
        );
    }
    if p.depth != 0 {
        add(
            "漆层厚度",
            "height",
            0.5 + p.depth as f64 / 200.,
            vec![anchor("replace"), filter("blur", soft)],
        );
    }
    Ok(ops)
}
