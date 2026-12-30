// Rasterize one dirty rectangle. Each 16x16 bin contains only the dabs
// overlapping it, in stroke order. No atomics or cross-pixel writes.
@group(0) @binding(0) var<storage,read> rect: array<vec4u>;
@group(0) @binding(1) var<storage,read> dabs: array<vec4f>;
@group(0) @binding(2) var<storage,read> grid: array<u32>;
@group(0) @binding(3) var<storage,read_write> result: array<f32>;
@compute @workgroup_size(128)
fn brush(@builtin(global_invocation_id) id: vec3u) {
    let i=id.x;
    if(i>=arrayLength(&result)){return;}
    let r=rect[0];
    let xy=vec2u(i%r.x,i/r.x);
    let k=xy.y/16*((r.x+15)/16)+xy.x/16;
    let uv=(vec2f(xy+r.yz)+0.5)/f32(r.w);
    let shape=dabs[0];
    var w=0.0;
    for(var j=grid[k];j<grid[k+1];j++){
        let dab=dabs[grid[j]];
        let d=uv-dab.xy;
        var v=d;
        if(shape.y<1.0){v=vec2f(shape.z*d.x-shape.w*d.y,(shape.w*d.x+shape.z*d.y)/shape.y);}
        let c=clamp((1.0-length(v)/dab.z)/shape.x,0.0,1.0);
        if(dabs[1].x>0.0){w+=(1.0-w)*c*dab.w;}
        else{w=max(w,c*dab.w);}
    }
    result[i]=w;
}
