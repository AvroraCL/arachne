//! Assemble the backdrop shader from the ordered opacity planes and their crops.

use crate::document_dimensions::{EDITING_SIDE, GRID};
use serde::{Deserialize, Serialize};

const INVALID: &str = "不透明度预览图层数据无效";

const VERTEX: &str = "#version 300 es
out vec2 uv;
void main(){
  uv=vec2(gl_VertexID==1 ? 2.0 : 0.0,gl_VertexID==2 ? 2.0 : 0.0);
  gl_Position=vec4(uv*2.0-1.0,0.0,1.0);
}";

const HEADER: &str = "#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
uniform float opacity;
uniform vec3 fill;
out vec4 color;\n";

const FUNCTIONS: &str = r#"
vec3 linearRGB(vec3 c){
  return mix(c/12.92,pow((c+0.055)/1.055,vec3(2.4)),step(0.04045,c));
}
vec3 srgb(vec3 c){
  return mix(c*12.92,1.055*pow(max(c,0.0),vec3(1.0/2.4))-0.055,step(0.0031308,c));
}
vec4 plane(sampler2D tex,ivec2 xy,ivec4 box){
  ivec2 p=xy-box.xy;
  if(any(lessThan(p,ivec2(0)))||any(greaterThanEqual(p,box.zw)))return vec4(0.0);
  return texelFetch(tex,p,0);
}
void invertColor(inout vec4 result,float amount){
  if(result.a>0.0&&amount>0.0)
    result.rgb=mix(result.rgb,linearRGB(1.0-srgb(result.rgb/result.a))*result.a,amount);
}
void main(){
  ivec2 xy=ivec2(vec2(uv.x,1.0-uv.y)*4096.0);
  vec4 result=vec4(linearRGB(fill)*opacity,opacity);
  "#;

const OUTPUT: &str = r#"
  color=vec4(result.a>0.0 ? srgb(result.rgb/result.a) : vec3(0.0),result.a);
}"#;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    planes: Vec<Plane>,
    fill: String,
    packet_length: usize,
}

#[derive(Deserialize)]
struct Plane {
    mode: Mode,
    opacity: Option<f64>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Invert,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Entry {
    Raster {
        #[serde(rename = "box")]
        bounds: [usize; 4],
        length: usize,
    },
    Uniform {
        opacity: f64,
    },
}

#[derive(Serialize)]
struct Upload {
    unit: usize,
    sampler: String,
    start: usize,
    end: usize,
}

#[derive(Serialize)]
pub(super) struct Packet {
    vertex: &'static str,
    fragment: String,
    fill: [f64; 3],
    uploads: Vec<Upload>,
}

fn stage(plane: &Plane, pixel: &str) -> Result<String, &'static str> {
    let blend = match plane.mode {
        Mode::Normal => return Ok(format!("{{\n      vec4 p={pixel};\n      if(p.a>0.0)result=p.a*vec4(linearRGB(p.rgb),1.0)+result*(1.0-p.a);\n    }}")),
        Mode::Invert => {
            let opacity = plane.opacity
                .filter(|value| (0.0..=1.0).contains(value)).ok_or(INVALID)?;
            // The original decimal formatting rounded exact halfway values up.
            let rounded = if opacity * 512.0 % 2.0 == 1.0 { opacity.next_up() } else { opacity };
            return Ok(format!("invertColor(result,{pixel}.r*{rounded:.8});"));
        }
        Mode::Multiply => "b*s",
        Mode::Screen => "b+s-b*s",
        Mode::Overlay => "mix(2.0*b*s,1.0-2.0*(1.0-b)*(1.0-s),step(0.5,b))",
    };
    Ok(format!(
        r#"{{
      vec4 p={pixel};
      if(p.a>0.0){{
      vec3 s=linearRGB(p.rgb);
      vec3 b=result.a>0.0 ? result.rgb/result.a : vec3(0.0);
      vec3 mixed={blend};
      result.rgb=result.rgb*(1.0-p.a) + p.a*(s*(1.0-result.a)+mixed*result.a);
      result.a=p.a+result.a*(1.0-p.a);
      }}
    }}"#
    ))
}

pub(super) fn header_end(bytes: &[u8], packet_length: usize) -> Option<usize> {
    let length = usize::try_from(u32::from_le_bytes(bytes.try_into().ok()?)).ok()?;
    length.checked_add(4).filter(|end| *end <= packet_length)
}

pub(super) fn prepare(input: &[u8], metadata: &[u8]) -> Result<Packet, &'static str> {
    let request: Request = serde_json::from_slice(input).map_err(|_| INVALID)?;
    let entries: Vec<Option<Entry>> = serde_json::from_slice(metadata).map_err(|_| INVALID)?;
    let rgb = request
        .fill
        .strip_prefix('#')
        .filter(|hex| hex.len() == 6)
        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
        .ok_or(INVALID)?;
    let fill = [16, 8, 0].map(|shift| f64::from((rgb >> shift) & 255) / 255.0);
    if request.planes.len() != entries.len() {
        return Err(INVALID);
    }
    let mut offset = 4 + metadata.len();
    let mut uploads = Vec::new();
    let mut declarations = Vec::new();
    let mut composite = Vec::new();
    for (i, (plane, entry)) in request.planes.iter().zip(entries).enumerate() {
        let Some(entry) = entry else {
            declarations.push(String::new());
            composite.push(String::new());
            continue;
        };
        let pixel = match entry {
            Entry::Raster {
                bounds: [x, y, width, height],
                length,
            } => {
                let valid = |origin: usize, size: usize| {
                    size > 0
                        && origin
                            .checked_add(size)
                            .is_some_and(|end| end <= EDITING_SIDE as usize)
                };
                if length == 0 || !valid(x, width) || !valid(y, height) {
                    return Err(INVALID);
                }
                let end = offset
                    .checked_add(length)
                    .filter(|&end| end <= request.packet_length)
                    .ok_or(INVALID)?;
                let sampler = format!("t{i}");
                declarations.push(format!("uniform sampler2D {sampler};"));
                let pixel = format!("plane({sampler},xy,ivec4({x},{y},{width},{height}))");
                uploads.push(Upload {
                    unit: i,
                    sampler,
                    start: offset,
                    end,
                });
                offset = end;
                pixel
            }
            Entry::Uniform { opacity }
                if matches!(plane.mode, Mode::Invert) && (0.0..=1.0).contains(&opacity) =>
            {
                declarations.push(String::new());
                String::from("vec4(1.0)")
            }
            Entry::Uniform { .. } => return Err(INVALID),
        };
        composite.push(stage(plane, &pixel)?);
    }
    if offset != request.packet_length {
        return Err(INVALID);
    }
    let fragment = [
        HEADER,
        &declarations.join("\n"),
        FUNCTIONS,
        &composite.join("\n"),
        OUTPUT,
    ]
    .concat();
    Ok(Packet {
        vertex: VERTEX,
        fragment,
        uploads,
        fill,
    })
}

pub(super) fn display_size([width, height]: [f64; 2], ratio: f64) -> [f64; 2] {
    [width, height].map(|side| (side * ratio).ceil().clamp(1.0, GRID))
}
