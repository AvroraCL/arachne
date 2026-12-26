//! Render the workbench's immutable text PNG and return its editable origin.

use crate::font_metadata::layout_font;
use crate::text_bounds::shadow_outsets;
use crate::text_effects::{encode_text, Gradient, Mask, Shadow};
use crate::text_flow::{self, TextStyle};
use crate::text_glyphs::{GlyphBitmap, GlyphFont, GlyphResult, GlyphRun};
use freetype::Library;
use serde::Deserialize;
use std::fs;
use std::path::Path;

const EMPTY: &str = "文字没有可用字形";
const TOO_LARGE: &str = "文字超出贴图尺寸，请缩小字号、段落框或样式范围";

#[derive(Deserialize)]
struct Color(String);

impl Color {
    fn rgb(&self) -> GlyphResult<[u8; 3]> {
        let hex = self
            .0
            .strip_prefix('#')
            .filter(|hex| hex.len() == 6 && hex.is_ascii())
            .ok_or("文字颜色无效")?;
        let mut rgb = [0; 3];
        for (i, component) in rgb.iter_mut().enumerate() {
            *component = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16)?;
        }
        Ok(rgb)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Style {
    content: String,
    color: Color,
    font_size: u32,
    weight: i32,
    align: Alignment,
    font: Option<String>,
    #[serde(default)]
    strict_glyphs: bool,
    tracking: Option<i32>,
    leading: Option<usize>,
    #[serde(rename = "box")]
    paragraph: Option<Paragraph>,
    effects: Option<Effects>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Alignment {
    Left,
    Center,
    Right,
}

impl Alignment {
    fn fraction(self) -> f64 {
        match self {
            Self::Left => 0.0,
            Self::Center => 0.5,
            Self::Right => 1.0,
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
struct Paragraph {
    width: usize,
    height: usize,
}

#[derive(Default, Deserialize)]
struct Effects {
    outline: Option<Outline>,
    shadow: Option<ShadowStyle>,
    gradient: Option<GradientStyle>,
    overlay: Option<Overlay>,
}

#[derive(Deserialize)]
struct Outline {
    width: i64,
    color: Color,
}

#[derive(Deserialize)]
struct ShadowStyle {
    x: isize,
    y: isize,
    blur: u8,
    opacity: u8,
    color: Color,
}

#[derive(Deserialize)]
struct GradientStyle {
    start: Color,
    end: Color,
    angle: i32,
}

#[derive(Deserialize)]
struct Overlay {
    color: Color,
}

#[derive(Clone, Copy)]
struct Raster {
    left: i64,
    top: i64,
    width: usize,
    height: usize,
}

impl Raster {
    fn new([left, top, right, bottom]: [f64; 4], minimum: usize) -> GlyphResult<Self> {
        let (left, top) = (left.floor() as i64, top.floor() as i64);
        let width = minimum.max((right.ceil() as i64 - left) as usize);
        let height = minimum.max((bottom.ceil() as i64 - top) as usize);
        if width > 8192 || height > 8192 || width * height > 16_777_216 {
            return Err(TOO_LARGE.into());
        }
        Ok(Self {
            left,
            top,
            width,
            height,
        })
    }
    fn size(self) -> [usize; 2] {
        [self.width, self.height]
    }
    fn zeroes(self) -> Vec<u8> {
        vec![0; self.width * self.height]
    }
    fn draw(
        self,
        glyphs: &Placed<'_>,
        lib: &Library,
        ascender: bool,
        stroke: i64,
    ) -> GlyphResult<GlyphBitmap> {
        let [x, y] = glyphs.position;
        glyphs.font.bitmap(
            lib,
            &glyphs.run,
            ascender,
            stroke,
            [x - self.left as f64, y - self.top as f64],
        )
    }
    fn mask(self, bounds: Raster, pixels: &[u8]) -> Mask<'_> {
        Mask {
            bytes: pixels,
            width: self.width,
            left: (self.left - bounds.left) as usize,
            top: (self.top - bounds.top) as usize,
        }
    }
}

struct Placed<'a> {
    font: &'a GlyphFont,
    run: GlyphRun,
    position: [f64; 2],
}

impl Placed<'_> {
    fn bbox(&self, ascender: bool, stroke: i64) -> GlyphResult<[f64; 4]> {
        let [x, y] = self.position;
        let [l, t, r, b] = self.font.bbox(&self.run, ascender, stroke)?;
        Ok([x + l as f64, y + t as f64, x + r as f64, y + b as f64])
    }
}

fn union([l, t, r, b]: [f64; 4], [left, top, right, bottom]: [f64; 4]) -> [f64; 4] {
    [l.min(left), t.min(top), r.max(right), b.max(bottom)]
}

fn draw_tile(
    lib: &Library,
    runs: &[Placed<'_>],
    bounds: Raster,
    stroke: i64,
) -> GlyphResult<Vec<u8>> {
    let mut tile = bounds.zeroes();
    for run in runs {
        if (run.position[1] as i64 - run.font.metrics()[0]) >= bounds.top + bounds.height as i64 {
            break;
        }
        bounds
            .draw(run, lib, false, stroke)?
            .composite_gray(&mut tile, bounds.size());
    }
    Ok(tile)
}

struct RasterText {
    png: Vec<u8>,
    origin: [i64; 2],
    // Pixel coordinates inside the padded PNG. Keep the horizontal
    // text-anchor and alphabetic baseline independent of ink bearings.
    baseline: [f64; 2],
}

impl RasterText {
    // Measure actual ink, not the font's advance (V and N have different bearings).
    fn anchor(&self) -> GlyphResult<[f64; 2]> {
        let mut reader = png::Decoder::new(std::io::Cursor::new(&self.png)).read_info()?;
        let (w, h) = reader.info().size();
        let mut left = w as usize;
        while let Some(row) = reader.next_row()? {
            if let Some(x) = row.data().chunks_exact(4).position(|p| p[3] >= 128) {
                left = left.min(x);
            }
        }
        if left == w as usize {
            return Err(EMPTY.into());
        }
        Ok([
            left as f64 - f64::from(w) / 2.,
            self.baseline[1] - f64::from(h) / 2.,
        ])
    }
}

fn modern(
    style: Style,
    lib: &Library,
    primary: &GlyphFont,
    fallback: &GlyphFont,
    coverage: Option<&[u32]>,
    private_font: bool,
) -> GlyphResult<RasterText> {
    if style.strict_glyphs {
        if let Some(ch) = style.content.chars().find(|&ch| !primary.contains(ch)) {
            return Err(format!("SVG 指定字体缺少字形 U+{:04X}，请导入匹配字体或将文字转为路径", ch as u32).into());
        }
    }
    if private_font {
        let missing = text_flow::missing_glyphs(&style.content, coverage.unwrap_or_default());
        if !missing.is_empty() {
            let first: Vec<_> = missing.iter().take(12).map(char::to_string).collect();
            return Err(format!("所选字体缺少字形：{}", first.join(" ")).into());
        }
    }

    let [mut ascent, mut descent] = primary.metrics();
    if !private_font {
        let [fallback_ascent, fallback_descent] = fallback.metrics();
        (ascent, descent) = (ascent.max(fallback_ascent), descent.max(fallback_descent));
    }
    let layout = TextStyle {
        width: style.paragraph.map_or(0, |b| b.width),
        height: style.paragraph.map_or(0, |b| b.height),
        ascent: usize::try_from(ascent).map_err(|_| "字体度量无效")?,
        descent: usize::try_from(descent).map_err(|_| "字体度量无效")?,
        leading: style
            .leading
            .filter(|n| *n != 0)
            .unwrap_or((f64::from(style.font_size) * 1.25).round_ties_even() as usize),
        tracking: style.tracking.unwrap_or(0),
        align: style.align.fraction(),
    };
    let fonts = [primary, fallback];
    let fallback_coverage = if private_font { None } else { coverage };
    let (width, height, locations) =
        text_flow::place(&style.content, fallback_coverage, &layout, |run, font| {
            Ok(fonts[usize::from(font)].layout(run)?.width())
        })?;
    let mut runs = Vec::with_capacity(locations.len());
    for run in locations {
        let font = fonts[usize::from(run.font)];
        runs.push(Placed {
            font,
            run: font.layout(run.text)?,
            position: [run.x, run.y as f64],
        });
    }

    let effects = style.effects.unwrap_or_default();
    let stroke = effects.outline.as_ref().map_or(0, |edge| edge.width);
    let margin = (stroke + 2) as f64;
    let mut bounds = [
        -margin,
        -margin,
        width as f64 + margin,
        height as f64 + margin,
    ];
    if style.paragraph.is_none() {
        for run in &runs {
            let [l, t, r, b] = run.bbox(false, stroke)?;
            bounds = union(bounds, [l - 2.0, t - 2.0, r + 2.0, b + 2.0]);
        }
    }
    let shadow = effects
        .shadow
        .map(|shadow| -> GlyphResult<Shadow> {
            let blur = f64::from(shadow.blur);
            let [left, right] = shadow_outsets(blur, shadow.x as f64);
            let [top, bottom] = shadow_outsets(blur, shadow.y as f64);
            bounds[0] -= left;
            bounds[1] -= top;
            bounds[2] += right;
            bounds[3] += bottom;
            Ok(Shadow {
                offset: [shadow.x, shadow.y],
                opacity: shadow.opacity,
                blur: f32::from(shadow.blur),
                color: shadow.color.rgb()?,
            })
        })
        .transpose()?;
    let canvas = Raster::new(bounds, 41)?;
    let tile = |stroke: i64| -> GlyphResult<_> {
        let raster = if style.paragraph.is_some() {
            Raster::new(
                [
                    -stroke as f64,
                    -stroke as f64,
                    (width as i64 + stroke) as f64,
                    (height as i64 + stroke) as f64,
                ],
                0,
            )?
        } else {
            Raster::new(bounds, 0)?
        };
        let pixels = draw_tile(lib, &runs, raster, stroke)?;
        Ok((raster, pixels))
    };
    let (ink, ink_pixels) = tile(0)?;
    let edge = effects
        .outline
        .map(|edge| -> GlyphResult<_> {
            let (raster, pixels) = tile(stroke)?;
            Ok((raster, pixels, edge.color.rgb()?))
        })
        .transpose()?;
    let fill = effects
        .overlay
        .as_ref()
        .map_or(&style.color, |overlay| &overlay.color)
        .rgb()?;
    let gradient = effects
        .gradient
        .map(|g| -> GlyphResult<Gradient> {
            Ok(Gradient {
                start: g.start.rgb()?,
                end: g.end.rgb()?,
                angle: g.angle,
            })
        })
        .transpose()?;
    let png = encode_text(
        ink.mask(canvas, &ink_pixels),
        edge.as_ref()
            .map(|(outline, pixels, color)| (outline.mask(canvas, pixels), *color)),
        canvas.size(),
        fill,
        shadow.as_ref(),
        gradient.as_ref(),
    )
    .ok_or(EMPTY)??;
    Ok(RasterText {
        png,
        origin: [-canvas.left, -canvas.top],
        baseline: [
            width as f64 * layout.align - canvas.left as f64,
            ascent as f64 - canvas.top as f64,
        ],
    })
}

fn legacy(style: Style, lib: &Library, font: &GlyphFont) -> GlyphResult<RasterText> {
    let size = f64::from(style.font_size);
    let mut runs: Vec<_> = style
        .content
        .split('\n')
        .map(|part| font.layout(part))
        .collect::<Result<_, _>>()?;
    let width = runs.iter().map(GlyphRun::width).fold(0.0, f64::max);
    let spacing = 2.0_f64.max((size * 0.18).round_ties_even());
    let line_height = font.bbox(&font.layout("A")?, true, 0)?[3] as f64 + spacing;
    let placed: Vec<_> = runs
        .drain(..)
        .enumerate()
        .map(|(i, run)| {
            let x = (width - run.width()) * style.align.fraction();
            Placed {
                font,
                run,
                position: [x, i as f64 * line_height],
            }
        })
        .collect();
    let mut bounds = placed[0].bbox(true, 0)?;
    for run in placed.iter().skip(1) {
        bounds = union(bounds, run.bbox(true, 0)?);
    }
    let padding = 2.0_f64.max((size * 0.025).round_ties_even());
    let [l, t, r, b] = bounds;
    let mut canvas = Raster::new(
        [
            l.floor() - padding,
            t.floor() - padding,
            r.ceil() + padding,
            b.ceil() + padding,
        ],
        0,
    )?;
    let mut origin = [padding as i64; 2];
    if canvas.width.max(canvas.height) < 41 {
        let extra = [
            (41 - canvas.width) as i64 / 2,
            (41 - canvas.height) as i64 / 2,
        ];
        (canvas.left, canvas.top) = (canvas.left - extra[0], canvas.top - extra[1]);
        (canvas.width, canvas.height) = (41, 41);
        origin = [origin[0] + extra[0], origin[1] + extra[1]];
    }
    let mut alpha = canvas.zeroes();
    for run in &placed {
        canvas
            .draw(run, lib, true, 0)?
            .composite_gray(&mut alpha, canvas.size());
    }
    if !alpha.iter().any(|&coverage| coverage != 0) {
        return Err(EMPTY.into());
    }

    let channels = style.color.rgb()?;
    let mut row = vec![[0; 4]; canvas.width];
    let mut info = png::Info::with_size(canvas.width as u32, canvas.height as u32);
    info.color_type = png::ColorType::Rgba;
    let mut png = Vec::new();
    crate::document_png::encode_scanlines(info, &mut png, |writer| {
        for line in alpha.chunks_exact(canvas.width) {
            for (pixel, &a) in row.iter_mut().zip(line) {
                *pixel = if a == 0 {
                    [0; 4]
                } else {
                    [channels[0], channels[1], channels[2], a]
                };
            }
            writer.write_all(row.as_flattened())?;
        }
        Ok(())
    })?;
    Ok(RasterText {
        png,
        origin,
        baseline: [width * style.align.fraction() - canvas.left as f64, -canvas.top as f64],
    })
}

pub fn prepare_text_asset(
    config: &Path,
    fallback: &Path,
    primary: &Path,
    previous: Option<(&Path, &str)>,
    anchor_style: Option<&Path>,
) -> GlyphResult<Option<serde_json::Value>> {
    // The caller supplies a previous asset only for unchanged editable text.
    if let Some((file, expected)) = previous {
        match crate::file_hash::file_sha256(file) {
            Ok(digest) if digest == expected => return Ok(None),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let folder = config.parent().ok_or("文字贴图暂存路径无效")?;
    let output = folder.join("text.png");
    let raster = render_text(config, fallback, primary)?;
    let anchors = if let Some(old) = anchor_style {
        Some([
            render_text(old, fallback, primary)?.anchor()?,
            raster.anchor()?,
        ])
    } else {
        None
    };
    fs::write(&output, &raster.png)?;
    if fs::metadata(&output)?.len() > 24 * 1024 * 1024 {
        return Err("素材须为完整的 PNG，且不超过 24 MiB 和 8192 像素宽高".into());
    }
    let mut result = serde_json::json!({
        "origin":raster.origin, "baseline":raster.baseline,
        "asset":crate::asset_png::stage_project_png(&output, folder)?
    });
    if let Some(anchors) = anchors {
        result["anchors"] = serde_json::json!(anchors);
    }
    Ok(Some(result))
}

pub fn write_text_asset(
    config: &Path,
    fallback: &Path,
    primary: &Path,
    output: &Path,
) -> GlyphResult<[i64; 2]> {
    let raster = render_text(config, fallback, primary)?;
    fs::write(output, raster.png)?;
    Ok(raster.origin)
}

fn render_text(config: &Path, fallback: &Path, primary: &Path) -> GlyphResult<RasterText> {
    let style: Style = serde_json::from_slice(&fs::read(config)?)?;
    if !(16..=512).contains(&style.font_size)
        || style.content.trim().is_empty()
        || style.content.encode_utf16().count() > 480
        || style.leading.is_some_and(|v| v > 1024)
        || style
            .paragraph
            .is_some_and(|b| !(16..=4096).contains(&b.width) || !(16..=4096).contains(&b.height))
        || style
            .effects
            .as_ref()
            .and_then(|e| e.outline.as_ref())
            .is_some_and(|e| !(0..=128).contains(&e.width))
    {
        return Err("文字参数无效".into());
    }
    let old = style.font.is_none()
        && style.tracking.is_none()
        && style.leading.is_none()
        && style.paragraph.is_none()
        && style.effects.is_none();
    let lib = Library::init()?;
    let fallback_weight = if old {
        style.weight
    } else {
        style.weight.clamp(250, 900)
    };
    let fallback_face = GlyphFont::new(
        &lib,
        fs::read(fallback)?,
        style.font_size,
        &[f64::from(fallback_weight)],
    )?;
    if old {
        legacy(style, &lib, &fallback_face)
    } else if primary == fallback {
        modern(style, &lib, &fallback_face, &fallback_face, None, false)
    } else {
        let bytes = fs::read(primary)?;
        let (coverage, axes) = layout_font(&bytes, &style.content, f64::from(style.weight))?;
        let font = GlyphFont::new(&lib, bytes, style.font_size, &axes)?;
        let private = primary
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("font-"));
        modern(style, &lib, &font, &fallback_face, Some(&coverage), private)
    }
}
