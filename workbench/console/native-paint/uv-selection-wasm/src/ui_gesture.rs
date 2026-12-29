//! Plan a single gesture on the editor clock. Never decimate the actual
//! pressure samples or UDIM mask. Only the presentation timeline is thinned.
use serde_json::Value;

type Result<T> = std::result::Result<T, &'static str>;
const BAD: &str = "笔触或拖拽轨迹无效";

fn number(value: &Value, lo: f64, hi: f64) -> Result<f64> {
    value.as_f64().filter(|x| (lo..=hi).contains(x)).ok_or(BAD)
}

fn text(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| !s.is_empty() && s.len() <= 512)
        .ok_or(BAD)
}

fn path(value: &Value, dimensions: usize) -> Result<Vec<f64>> {
    sampled_path(value, dimensions, false)
}

fn sampled_path(value: &Value, dimensions: usize, pressure: bool) -> Result<Vec<f64>> {
    let rows = value
        .as_array()
        .filter(|p| (1..=8192).contains(&p.len()))
        .ok_or(BAD)?;
    let mut ms = Vec::with_capacity(rows.len());
    for row in rows {
        let row = row
            .as_array()
            .filter(|r| r.len() == dimensions + 1 + usize::from(pressure))
            .ok_or(BAD)?;
        let t = number(&row[0], *ms.last().unwrap_or(&0.0), 120_000.0)?;
        if ms.is_empty() && t != 0.0 {
            return Err(BAD);
        }
        ms.push(t);
        for n in &row[1..=dimensions] {
            let limit = if dimensions == 2 { 8.0 } else { 1e12 };
            number(n, -limit, limit)?;
        }
        if pressure {
            number(&row[dimensions + 1], 0., 1.)?;
        }
    }
    Ok(ms)
}

fn stamps(v: &Value, image: bool) -> Result<Vec<f64>> {
    text(&v["layer"])?;
    text(if image { &v["document"] } else { &v["slot"] })?;
    if !matches!(text(&v["plane"])?, "material" | "mask") {
        return Err(BAD);
    }
    let duration = number(&v["duration"], 0., 120_000.)?;
    let brush = &v["brush"];
    if brush["uv"].as_bool().unwrap_or(false) != image {
        return Err(BAD);
    }
    number(&brush["radius"], 1e-12, 1e8)?;
    for field in ["opacity", "hardness"] {
        number(&brush[field], 0., 1.)?;
    }
    let points = brush["stamps"]
        .as_array()
        .filter(|p| (1..=2049).contains(&p.len()))
        .ok_or(BAD)?;
    let dim = if image { 2 } else { 6 };
    let mut distance = 0.0;
    let mut lengths = Vec::with_capacity(points.len());
    let mut prev = None::<[f64; 3]>;
    for p in points {
        let p = p
            .as_array()
            .filter(|r| (dim..=dim + 1).contains(&r.len()))
            .ok_or(BAD)?;
        let mut pos = [0.; 3];
        for (i, n) in p.iter().enumerate() {
            if i == dim {
                number(n, 0., 1.)?;
            } else {
                let x = number(n, -1e9, 1e9)?;
                if i < 3 {
                    pos[i] = x;
                }
            }
        }
        if let Some(a) = prev {
            distance += (pos[0] - a[0]).hypot(pos[1] - a[1]).hypot(pos[2] - a[2]);
        }
        lengths.push(distance);
        prev = Some(pos);
    }
    if let Some(breaks) = brush.get("breaks") {
        let mut last = 0;
        for n in breaks.as_array().filter(|v| v.len() <= 64).ok_or(BAD)? {
            last = n
                .as_u64()
                .filter(|&v| v > last && v < points.len() as u64)
                .ok_or(BAD)?;
        }
    }
    for x in &mut lengths {
        *x = *x / distance.max(1e-15) * duration;
    }
    Ok(lengths)
}

fn rgb(value: &Value) -> Result<()> {
    let ink = text(value)?;
    if ink.len() != 7 || !ink.starts_with('#') || !ink[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(BAD);
    }
    Ok(())
}

// A repair is one atomic revision, even when it targets several maps.
// Validate the entire channel list and the source in the recorded camera
// before allowing any earlier action in the script to run.
fn texture_stroke(v: &Value) -> Result<Vec<f64>> {
    use crate::material_graph::{paint_channels, valid_paint_channel};
    text(&v["slot"])?;
    let channel = text(&v["channel"])?;
    if !valid_paint_channel(channel) {
        return Err(BAD);
    }
    rgb(&v["ink"])?;
    let side = |key: &str| {
        v[key]
            .as_u64()
            .filter(|&n| (1..=8192).contains(&n))
            .ok_or(BAD)
    };
    let (w, h) = (side("width")?, side("height")?);
    if w * h > 16_777_216 {
        return Err(BAD);
    }
    number(&v["diameter"], 1., 512.)?;
    number(&v["scale"], 1e-10, 1e10)?;
    let mode = v.get("mode").map(text).transpose()?.unwrap_or("paint");
    let pressure = match v.get("pressure").map(text).transpose()? {
        None => false,
        Some("size" | "opacity" | "both") if mode != "path" => true,
        _ => return Err(BAD),
    };
    let ms = sampled_path(&v["path"], 2, pressure)?;
    for (key, minimum) in [("opacity", 1), ("hardness", 0)] {
        if let Some(value) = v.get(key) {
            if (mode == "path" && key == "hardness")
                || !value.as_u64().is_some_and(|n| (minimum..=100).contains(&n))
            {
                return Err(BAD);
            }
        }
    }
    if (mode == "clone") != v.get("offset").is_some()
        || (mode == "path") != v.get("pattern").is_some()
        || (mode != "paint") != v.get("channels").is_some()
    {
        return Err(BAD);
    }
    if let Some(mask) = v.get("maskTarget") {
        // A recorded erasure must match the original tile, stroke and source.
        if mode != "paint"
            || mask.as_object().is_none_or(|m| m.len() != 4)
            || !mask["number"]
                .as_u64()
                .is_some_and(|n| (1001..=1999).contains(&n))
            || !mask["index"].as_u64().is_some_and(|n| n < 65536)
            || !mask["reveal"].is_boolean()
            || !mask["asset"].as_str().is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            })
        {
            return Err(BAD);
        }
    }
    if mode == "paint" {
        return Ok(ms);
    }
    let channels = v["channels"].as_array().ok_or(BAD)?;
    if channels.first().and_then(Value::as_str) != Some(channel)
        || channels.len() > paint_channels().len()
    {
        return Err(BAD);
    }
    for (i, c) in channels.iter().enumerate() {
        if !valid_paint_channel(text(c)?) || channels[..i].contains(c) {
            return Err(BAD);
        }
    }
    match mode {
        "clone" => {
            let offset = v["offset"].as_array().filter(|a| a.len() == 2).ok_or(BAD)?;
            for (i, n) in [w as f64, h as f64].into_iter().enumerate() {
                let origin = number(&v["path"][0][i + 1], 0., 1. + 0.5 / n)? * n;
                // The CSS viewport is rounded to integer canvas pixels.
                number(&offset[i], -origin, n + 0.5 - origin)?;
            }
        }
        "smear" if ms.len() >= 2 => {}
        "path" => {
            let p = &v["pattern"];
            if !matches!(
                text(&p["shape"])?,
                "rivet" | "stitch" | "weld" | "stripe" | "rain" | "mud" | "flow"
            ) || !p["smooth"].is_boolean()
                || p["seed"].as_u64().is_none_or(|s| s > u32::MAX as u64)
                || !crate::path_brush::valid_links(&p["nodes"])
            {
                return Err(BAD);
            }
            rgb(&p["tint"])?;
            number(&p["spacing"], 5., 800.)?;
            number(&p["angle"], -360., 360.)?;
            number(&p["spread"], 0., 400.)?;
            number(&p["gravity"], 0., 400.)?;
        }
        _ => return Err(BAD),
    }
    Ok(ms)
}

// A vertical drag can visit one frame many times. Keep the time/frame path
// compatible with older scripts, and pair its samples with optional values.
fn key_path(v: &Value) -> Result<Vec<f64>> {
    let times = path(&v["path"], 1)?;
    let path = v["path"].as_array().ok_or(BAD)?;
    let first = path[0][1].as_u64().ok_or(BAD)?;
    if path
        .iter()
        .any(|row| row[1].as_u64().is_none_or(|n| n > 100_000))
    {
        return Err(BAD);
    }
    let rows = v["selected"]
        .as_array()
        .filter(|a| (1..=1000).contains(&a.len()))
        .ok_or(BAD)?;
    let axis = v["index"].as_u64().filter(|n| *n <= 256).ok_or(BAD)?;
    let value = v.get("value").map(|n| number(n, -1e12, 1e12)).transpose()?;
    let view = match v.get("view") {
        Some(mode) => text(mode)?,
        None if value.is_some() => "graph",
        None => "sheet",
    };
    if !matches!(view, "graph" | "sheet" | "ease") || value.is_some() && view != "graph" {
        return Err(BAD);
    }
    let mut seen = std::collections::HashSet::with_capacity(rows.len());
    let mut anchored = false;
    for row in rows {
        if row.as_array().is_none_or(|r| r.len() != 4) {
            return Err(BAD);
        }
        let kind = text(&row[0])?;
        let target = text(&row[1])?;
        let frame = row[2].as_u64().filter(|n| *n <= 100_000).ok_or(BAD)?;
        let component = row[3].as_u64();
        if !row[3].is_null() && component.is_none_or(|i| i > 256)
            || !seen.insert((kind, target, frame, component))
            || view != "sheet" && (row[0] != rows[0][0] || row[1] != rows[0][1])
            || view == "graph" && component != Some(axis)
        {
            return Err(BAD);
        }
        anchored |= frame == first;
    }
    if !anchored || (value.is_none() && path.last().ok_or(BAD)?[1].as_u64() == Some(first)) {
        return Err(BAD);
    }
    // Multi-key drags translate an existing shape. Require one source value
    // per key in the same order, so a replay cannot flatten unrelated points.
    if value.is_some() && rows.len() > 1 {
        let starts = v["starts"]
            .as_array()
            .filter(|a| a.len() == rows.len())
            .ok_or(BAD)?;
        if rows[0][2].as_u64() != Some(first) || v["values"][0] != starts[0] {
            return Err(BAD);
        }
        for n in starts {
            number(n, -1e12, 1e12)?;
        }
    } else if v.get("starts").is_some() {
        return Err(BAD);
    }
    if let Some(samples) = v.get("values") {
        let samples = samples
            .as_array()
            .filter(|a| a.len() == times.len())
            .ok_or(BAD)?;
        for n in samples {
            number(n, -1e12, 1e12)?;
        }
        if value.is_none() || samples.last().and_then(Value::as_f64) != value {
            return Err(BAD);
        }
    }
    Ok(times)
}

pub fn plan(input: &[u8]) -> Result<Vec<(usize, u32)>> {
    let step: Value = serde_json::from_slice(input).map_err(|_| BAD)?;
    let target = text(&step["target"])?;
    let v = &step["value"];
    let ms = match text(&step["op"])? {
        "stroke" if target == "texture.brush" => texture_stroke(v)?,
        "stroke" if matches!(target, "viewport.brush" | "image.brush") => {
            stamps(v, target == "image.brush")?
        }
        "drag" if v["kind"] == "keys" && target == "timeline.keys" => key_path(v)?,
        "drag"
            if v["kind"] == "value"
                && !target.ends_with(".transform")
                && !target.ends_with(".brush")
                && target != "timeline.keys" =>
        {
            path(&v["path"], 1)?
        }
        "drag" if v["kind"] == "objects" && target == "viewport.transform" => {
            text(&v["model"])?;
            let ids = v["ids"]
                .as_array()
                .filter(|a| (1..=4096).contains(&a.len()))
                .ok_or(BAD)?;
            for id in ids {
                if id.as_u64().is_none() {
                    text(id)?;
                }
            }
            let times = path(&v["path"], 16)?;
            for row in v["path"].as_array().ok_or(BAD)? {
                let mut m = [0.; 16];
                for (i, x) in m.iter_mut().enumerate() {
                    *x = number(&row[i + 1], -1e8, 1e8)?;
                }
                let det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[2] * m[9])
                    + m[8] * (m[1] * m[6] - m[2] * m[5]);
                if det.abs() < 1e-8
                    || m[3] != 0.
                    || m[7] != 0.
                    || m[11] != 0.
                    || (m[15] - 1.).abs() > 1e-9
                {
                    return Err(BAD);
                }
            }
            times
        }
        "drag" if v["kind"] == "layout" && target == "image.transform" => {
            text(&v["document"])?;
            let ids = v["ids"]
                .as_array()
                .filter(|a| (1..=1024).contains(&a.len()))
                .ok_or(BAD)?;
            for id in ids {
                text(id)?;
            }
            if !v["mask"].is_boolean() || v["mask"] == true && ids.len() != 1 {
                return Err(BAD);
            }
            let axes = v["path"][0].as_array().is_some_and(|r| r.len() == 8);
            let times = path(&v["path"], if axes { 7 } else { 6 })?;
            for row in v["path"].as_array().ok_or(BAD)? {
                if axes {
                    for index in [5, 7] {
                        if number(&row[index], -8., 8.)?.abs() < 0.05 {
                            return Err(BAD);
                        }
                    }
                } else {
                    number(&row[5], 0.05, 8.)?;
                }
                for i in 1..=4 {
                    number(&row[i], -8., 8.)?;
                }
                number(&row[6], -360., 360.)?;
            }
            times
        }
        "drag"
            if v["kind"] == "layer"
                && (target.starts_with("material.select.")
                    || target.starts_with("image.select.")) =>
        {
            if text(&v["to"])? == target.splitn(3, '.').nth(2).ok_or(BAD)?
                || !matches!(text(&v["placement"])?, "above" | "below" | "inside")
            {
                return Err(BAD);
            }
            vec![0., number(&v["duration"], 0., 120_000.)?]
        }
        _ => return Err(BAD),
    };
    // Limit presentation cost on both high-frequency styluses and long pauses.
    let total = ms.last().copied().ok_or(BAD)?;
    let duration = total.clamp(160., 5000.);
    let mut frames = Vec::new();
    let mut last = -34.;
    for (i, &t) in ms.iter().enumerate() {
        let at = if total > 0. {
            t / total
        } else {
            i as f64 / (ms.len() - 1).max(1) as f64
        } * duration;
        if at - last >= 33. || i + 1 == ms.len() {
            frames.push((i, at.round() as u32));
            last = at;
        }
    }
    Ok(frames)
}
