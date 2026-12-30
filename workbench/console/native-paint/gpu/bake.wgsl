// Sparse UV receivers stay resident across all 32 sky directions.
struct Receiver { point: vec3f, face: u32 }
@group(0) @binding(0) var<storage, read> samples: array<Receiver>;
@group(0) @binding(1) var<storage, read> data: array<f32>;
@group(0) @binding(2) var<storage, read> indices: array<u32>;
@group(0) @binding(3) var<storage, read_write> result: array<u32>;

fn xyz(i:u32)->vec3f { return vec3f(data[i],data[i+1],data[i+2]); }
fn blocked(p:vec3f)->bool {
    let bins=indices[0];
    let cell=min(vec2u((p.xy+0.5)*f32(bins)),vec2u(bins-1));
    let k=1+cell.x+bins*cell.y;
    for(var i=indices[k];i<indices[k+1];i++){
        let f=indices[i];
        let d=p.xy-vec2f(data[f],data[f+1]);
        let a=dot(vec2f(data[f+2],data[f+3]),d)/data[f+6];
        let b=dot(vec2f(data[f+4],data[f+5]),d)/data[f+6];
        let c=1.0-a-b;
        if(min(a,min(b,c)) >= -1e-6 && dot(vec3f(a,b,c),xyz(f+7))>p.z+0.0002){return true;}
    }
    return false;
}

@compute @workgroup_size(128)
fn sky(@builtin(global_invocation_id) id:vec3u){
    let i=id.x;
    if(i>=arrayLength(&samples)){return;}
    let s=samples[i];
    let w=data[9+s.face];
    if(w<=0.0){return;}
    let p=vec3f(dot(s.point,xyz(0)),dot(s.point,xyz(3)),dot(s.point,xyz(6)));
    if(!blocked(p)){result[i]=bitcast<u32>(bitcast<f32>(result[i])+w);}
}

// Share a receiver fetch between the signed crease and world normal maps.
@compute @workgroup_size(128)
fn surface(@builtin(global_invocation_id) id:vec3u){
    let i=id.x;
    if(i>=arrayLength(&samples)){return;}
    let s=samples[i];
    let f=s.face*15;
    var coverage=vec2f(0);
    let width=bitcast<f32>(indices[0]);
    for(var j=0u;j<3;j++){
        let angle=data[f+9+j];
        if(abs(angle)<1.0){continue;}
        let start=xyz(f+3*j);
        let edge=xyz(f+3*((j+1)%3))-start;
        let delta=s.point-start;
        let t=clamp(dot(delta,edge)/max(1e-30,dot(edge,edge)),0.0,1.0);
        let a=clamp(1.0-length(delta-t*edge)/width,0.0,1.0);
        let value=a*a*(3.0-2.0*a)*min(1.0,abs(angle)/90.0);
        let channel=select(0u,1u,angle<0.0);
        coverage[channel]=max(coverage[channel],value);
    }
    let curve=u32(round(128.0+127.0*coverage.x-128.0*coverage.y));
    let n=vec3u(floor(clamp(0.5+0.5*xyz(f+12),vec3f(0),vec3f(1))*255.0+0.5));
    result[i]=curve|(n.x<<8)|(n.y<<16)|(n.z<<24);
}
