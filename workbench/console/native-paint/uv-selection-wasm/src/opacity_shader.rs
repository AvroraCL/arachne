//! Assemble the backdrop shader from the ordered opacity planes and their crops.

use serde::Deserialize;

const INVALID: &str = "不透明度预览图层数据无效";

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
struct Request {
    planes: Vec<Plane>,
    metadata: Vec<Option<Texture>>,
}

#[derive(Deserialize)]
struct Plane {
    mode: Mode,
    opacity: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Invert,
}

#[derive(Deserialize)]
struct Texture {
    #[serde(rename = "box")]
    bounds: Option<[u32; 4]>,
}

fn stage(plane: &Plane, pixel: &str) -> Result<String, &'static str> {
    let blend = match plane.mode {
        Mode::Normal => return Ok(format!("{{\n      vec4 p={pixel};\n      if(p.a>0.0)result=p.a*vec4(linearRGB(p.rgb),1.0)+result*(1.0-p.a);\n    }}")),
        Mode::Invert => {
            let opacity = plane.opacity.as_deref().and_then(|value| value.parse::<f64>().ok())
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

pub(super) fn fragment(input: &[u8]) -> Result<String, &'static str> {
    let request: Request = serde_json::from_slice(input).map_err(|_| INVALID)?;
    if request.planes.len() != request.metadata.len() {
        return Err(INVALID);
    }
    let mut declarations = Vec::new();
    let mut composite = Vec::new();
    for (i, (plane, texture)) in request.planes.iter().zip(request.metadata).enumerate() {
        let Some(texture) = texture else {
            declarations.push(String::new());
            composite.push(String::new());
            continue;
        };
        let pixel = if let Some([x, y, width, height]) = texture.bounds {
            declarations.push(format!("uniform sampler2D t{i};"));
            format!("plane(t{i},xy,ivec4({x},{y},{width},{height}))")
        } else {
            declarations.push(String::new());
            String::from("vec4(1.0)")
        };
        composite.push(stage(plane, &pixel)?);
    }
    Ok([
        HEADER,
        &declarations.join("\n"),
        FUNCTIONS,
        &composite.join("\n"),
        OUTPUT,
    ]
    .concat())
}
