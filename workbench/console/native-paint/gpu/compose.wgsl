// A missing UV texel terminates a run. Inspect the raw bits before any
// floating-point operations (NaN comparisons are not portable across GPUs).
struct Params {
    width: u32, height: u32, channels: u32, radius: u32,
    opacity: f32, mode: u32,
}
@group(0) @binding(0) var<storage,read_write> layer: array<Bits>;
@group(0) @binding(1) var<storage,read_write> scratch: array<Bits>;
@group(0) @binding(2) var<uniform> p: Params;

fn gap(v: Bits) -> bool {return (first(v) & 0x7f800000u) == 0x7f800000u;}
fn sample_at(i: u32, vertical: bool) -> Bits {
    if vertical {return scratch[i];}
    return layer[i];
}
fn mean(i: u32, x: u32, size: u32, stride: u32, vertical: bool) -> Pixel {
    var sum = bitcast<Pixel>(sample_at(i, vertical));
    var n = 1u;
    for(var d = 1u; d <= min(x, p.radius); d++){
        let v = sample_at(i-d*stride,vertical);
        if gap(v) {break;}
        sum += bitcast<Pixel>(v);
        n++;
    }
    for(var d = 1u; d <= min(size-x-1u, p.radius); d++){
        let v = sample_at(i+d*stride,vertical);
        if gap(v) {break;}
        sum += bitcast<Pixel>(v);
        n++;
    }
    return sum / f32(n);
}
@compute @workgroup_size(16, 8)
fn horizontal(@builtin(global_invocation_id) id: vec3<u32>) {
    if id.x >= p.width || id.y >= p.height {return;}
    let i = id.y*p.width+id.x;
    if gap(layer[i]) {scratch[i] = layer[i];}
    else {scratch[i] = bitcast<Bits>(mean(i,id.x,p.width,1u,false));}
}
@compute @workgroup_size(16, 8)
fn vertical(@builtin(global_invocation_id) id: vec3<u32>) {
    if id.x >= p.width || id.y >= p.height {return;}
    let i = id.y*p.width+id.x;
    if gap(scratch[i]) {return;}
    layer[i] = bitcast<Bits>(blend(bitcast<Pixel>(layer[i]),mean(i,id.y,p.height,p.width,true)));
}
