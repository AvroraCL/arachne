struct Triangle { a:vec4f,b:vec4f,c:vec4f,na:vec4f,nb:vec4f,nc:vec4f,color:vec4f }
struct Hit {t:f32, id:u32, uv:vec2f}
@group(0) @binding(0) var<storage,read> tris:array<Triangle>;
@group(0) @binding(2) var<storage,read_write> pixels:array<vec4f>;
@group(0) @binding(3) var<uniform> config:vec4u;
var<private> state:u32;
fn rand()->f32 {
    state=state*747796405u+2891336453u;
    let word=((state>>((state>>28u)+4u))^state)*277803737u;
    return f32((word>>22u)^word)*2.3283064e-10;
}
fn sphere()->vec3f {
    let a=rand()*6.2831853;
    let z=rand()*2.-1.;
    let r=sqrt(max(0.,1.-z*z));
    return vec3f(r*cos(a),r*sin(a),z);
}
fn radiance(eye:vec3f,ray:vec3f)->vec3f {
    var o=eye;
    var d=ray;
    var throughput=vec3f(1);
    var total=vec3f(0);
    for(var depth=0u;depth<config.w;depth++){
        let hit=closest(o,d);
        if(hit.id==0xffffffffu){
            if(depth==0u){return vec3f(0.21586);}
            return total+throughput*(0.15+0.065*d.y);
        }
        let t=tris[hit.id];
        let base=t.color.xyz;
        var face=normalize(cross(t.b.xyz-t.a.xyz,t.c.xyz-t.a.xyz));
        face=select(face,-face,dot(face,d)>0.);
        var n=t.na.xyz*(1.-hit.uv.x-hit.uv.y)+t.nb.xyz*hit.uv.x+t.nc.xyz*hit.uv.y;
        n=select(face,normalize(n),dot(n,n)>1e-8);
        n=select(n,-n,dot(n,face)<0.);
        o=o+hit.t*d+face*1.5e-5;
        let metal=clamp(t.na.w,0.,1.);
        let rough=clamp(t.nb.w,0.06,1.);
        let light=normalize(vec3f(0.5,1.,0.32)+0.19*sphere());
        let nl=max(dot(n,light),0.);
        let diffuse=base*(1.-metal);
        let spec=mix(vec3f(0.04),base,metal);
        total+=throughput*vec3f(t.a.w,t.b.w,t.c.w);
        if(nl>0.&&closest(o,light).id==0xffffffffu){
            let h=normalize(light-d);
            let power=2./(rough*rough)-2.;
            let gloss=pow(max(dot(n,h),1e-6),power)*(power+2.)/8.;
            total+=throughput*(diffuse+spec*gloss)*nl*0.31;
        }
        if(depth+1u==config.w){
            total+=throughput*(diffuse+spec)*0.15;
            break;
        }
        let p=0.15+metal*0.85;
        if(rand()<p){
            d=normalize(reflect(d,n)+sphere()*rough*rough);
            throughput*=spec/p;
        }else{
            d=normalize(n+sphere());
            throughput*=diffuse/(1.-p);
        }
        if(dot(d,face)<=0.){break;}
    }
    return total;
}
@compute @workgroup_size(8,8)
fn trace(@builtin(global_invocation_id) id:vec3u){
    if(any(id.xy>=config.xy)){return;}
    let index=id.y*config.x+id.x;
    let size=vec2f(config.xy);
    let back=normalize(vec3f(1.,0.75,1.));
    let right=normalize(cross(vec3f(0,1,0),back));
    let up=cross(back,right);
    let eye=back*1.12/sin(radians(19.*min(1.,size.x/size.y)));
    var value=pixels[index];
    state=index+u32(value.w)*0x9e3779b9u;
    for(var i=0u;i<min(4u,config.z-u32(value.w));i++){
        let xy=(vec2f(id.xy)+vec2f(rand(),rand())-size*0.5)*2.*tan(radians(19.))/size.y;
        value=vec4f(value.xyz+radiance(eye,normalize(right*xy.x-up*xy.y-back)),value.w);
    }
    pixels[index]=vec4f(value.xyz,min(value.w+4.,f32(config.z)));
}
