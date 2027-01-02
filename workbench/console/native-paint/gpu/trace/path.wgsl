struct Triangle { a:vec4f,b:vec4f,c:vec4f,na:vec4f,nb:vec4f,nc:vec4f,color:vec4f,uv01:vec4f,uv2:vec4f }
struct Hit {t:f32, id:u32, uv:vec2f}
@group(0) @binding(0) var<storage,read> tris:array<Triangle>;
@group(0) @binding(2) var<storage,read_write> pixels:array<vec4f>;
struct Frame { size:vec4u, band:vec4u, window:vec4u }
@group(0) @binding(3) var<uniform> dispatchInfo:Frame;
var<private> config:vec4u;
var<private> covered:f32;
@group(0) @binding(4) var<storage,read> studio:array<vec4f>;
var<private> state:u32;
var<private> stratum:u32;
var<private> mask:u32;
fn rand()->f32 {
    state=state*747796405u+2891336453u;
    let word=((state>>((state>>28u)+4u))^state)*277803737u;
    let key=(word>>22u)^word;
    // Independent Latin hypercube permutations per pixel and dimension.
    // Odd products are bijections modulo a power of two.
    var j=((stratum^key)*((key>>8u)|1u))&mask;
    j^=j>>max(1u,firstLeadingBit(mask+1u)/2u);
    j=(j*((key>>16u)|1u)+(key>>24u))&mask;
    let jitter=f32((key+stratum*0x9e3779b9u)>>8u)/16777216.;
    return (f32(j)+jitter)/f32(mask+1u);
}
const PI=3.14159265;
const GROUND=0xfffffffeu;
const MISS=0xffffffffu;
struct Surface { base:vec3f, metal:f32, n:vec3f, rough:f32, emission:vec3f, ao:f32 }
fn surface(t:Triangle,uv:vec2f,face:vec3f)->Surface{
    var n=t.na.xyz*(1.-uv.x-uv.y)+t.nb.xyz*uv.x+t.nc.xyz*uv.y;
    n=select(face,normalize(n),dot(n,n)>1e-8);
    n=select(n,-n,dot(n,face)<0.);
    return Surface(t.color.xyz,t.na.w,n,t.nb.w,vec3f(t.a.w,t.b.w,t.c.w),1.);
}
fn groundDistance(o:vec3f,d:vec3f)->f32{
    if(studio[6].x>0.&&abs(d.y)>1e-8){
        let dist=(studio[5].w-o.y)/d.y;
        if(dist>1e-5&&dist<1e8&&all(abs(o.xz+dist*d.xz)<vec2f(40.))){return dist;}
    }
    return 1e8;
}
fn sceneHit(o:vec3f,d:vec3f)->Hit{
    let hit=intersect(o,d,1e8,false);
    let dist=groundDistance(o,d);
    if(dist<hit.t){return Hit(dist,GROUND,vec2f(0));}
    return hit;
}
// All geometry here is opaque. A shadow ray only needs one blocker before
// its emitter, and a hit exactly at the emitter is still visible.
fn visible(o:vec3f,d:vec3f,limit:f32)->bool{
    if(groundDistance(o,d)<limit){return false;}
    return intersect(o,d,limit,true).t>=limit;
}
// Header and inverse-CDF directions are prepared by sky.rs.
fn skyFactor(d:vec3f)->f32{
    let y=d.y*studio[7].w-studio[7].z*sqrt(max(0.,1.-d.y*d.y));
    let t=0.5*y+0.5;
    return 0.45+0.55*t*t;
}
fn skyPdf(d:vec3f,factor:f32)->f32{
    if(HAS_WORLD){return panoPdf(d);}
    return factor*studio[7].y*inverseSqrt(max(1e-10,1.-d.y*d.y));
}
fn sampleSky(u:f32,v:f32)->vec3f{
    if(HAS_WORLD){return samplePano(u,v);}
    let row=studio[7].x*u;
    let i=min(u32(row),u32(studio[7].x)-1u);
    let angle=normalize(mix(studio[8u+i].xy,studio[9u+i].xy,row-f32(i)));
    return vec3f(angle.x*cos(v),angle.y,angle.x*sin(v));
}
fn frame(n:vec3f)->mat3x3f{
    let u=normalize(cross(select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>0.99),n));
    return mat3x3f(u,cross(n,u),n);
}
fn distribution(nh:f32,a2:f32)->f32{
    let x=nh*nh*(a2-1.)+1.;
    return a2/(PI*x*x);
}
fn masking(c:f32,a2:f32)->f32{
    return 2.*c/(c+sqrt(a2+(1.-a2)*c*c));
}
// BRDF times cosine, followed by the mixture sampling density.
fn evaluate(s:Surface,v:vec3f,l:vec3f,p:f32)->vec4f{
    let h=normalize(l+v);
    let nv=max(dot(s.n,v),1e-4);
    let nl=max(dot(s.n,l),0.);
    let nh=max(dot(s.n,h),0.);
    let vh=max(dot(v,h),1e-5);
    let f0=mix(vec3f(0.04),s.base,s.metal);
    let f=f0+(1.-f0)*pow(clamp(1.-vh,0.,1.),5.);
    let alpha=s.rough*s.rough;
    let a2=alpha*alpha;
    let d=distribution(nh,a2);
    let gv=masking(nv,a2);
    let gl=masking(nl,a2);
    let g=gv*gl/max(1e-7,gv+gl-gv*gl);
    let spec=f*d*g/(4.*nv);
    // Workbench Disney diffuse scattering, with default dielectric IOR 1.5.
    let transmitted=sqrt(1.25+vh*vh);
    let rs=(vh-transmitted)/(vh+transmitted);
    let rp=(2.25*vh-transmitted)/(2.25*vh+transmitted);
    let reflected=mix(0.5*(rs*rs+rp*rp),0.04+0.96*pow(max(0.,1.-vh),5.),s.metal);
    let fl=pow(max(0.,1.-nl),5.);
    let fv=pow(max(0.,1.-nv),5.);
    let rr=0.5+2.*alpha*fl*fl;
    let scatter=(1.-0.5*fl)*(1.-0.5*fv)+rr*(fl+fv+fl*fv*(rr-1.));
    let diffuse=(1.-reflected)*s.base*(1.-s.metal)*nl*scatter/PI;
    return vec4f(diffuse+spec,mix(nl/PI,d*gv/(4.*nv),p));
}
fn powerWeight(a:f32,b:f32)->f32{return a*a/max(1e-20,a*a+b*b);}
// Sample the GGX normals visible to the incoming ray in a stretched
// hemisphere, so grazing metal reflections do not amplify rare paths.
fn visibleNormal(basis:mat3x3f,v:vec3f,a:f32,r:f32,phi:f32)->vec3f{
    let local=transpose(basis)*v;
    let eye=normalize(vec3f(a*local.xy,max(local.z,1e-5)));
    let cap=1.-r*(1.+eye.z);
    let radial=sqrt(max(0.,1.-cap*cap));
    let m=eye+vec3f(cos(phi)*radial,sin(phi)*radial,cap);
    return basis*normalize(vec3f(a*m.xy,max(0.,m.z)));
}
fn radiance(eye:vec3f,ray:vec3f)->vec3f{
    var o=eye;
    var d=ray;
    var throughput=vec3f(1);
    var total=vec3f(0);
    var lastPdf=0.;
    var indirectAo=1.;
    let firstLight=9u+u32(studio[7].x);
    let count=(arrayLength(&studio)-firstLight)/4u;
    let choices=count+select(0u,1u,studio[4].w>0.&&(HAS_WORLD||any(studio[4].xyz>vec3f(0.))));
    for(var depth=0u;depth<config.w;depth++){
        let hit=sceneHit(o,d);
        // Pair explicit area-light sampling with BSDF paths hitting an emitter.
        if(depth>0u){
            for(var k=firstLight;k<arrayLength(&studio);k+=4u){
                let pos=studio[k];
                if(pos.w!=0.){continue;}
                let normal=normalize(pos.xyz);
                let cosine=dot(d,normal);
                if(cosine<=0.){continue;}
                let dist=dot(pos.xyz-o,normal)/cosine;
                if(dist<=0.||dist>=hit.t){continue;}
                let q=o+d*dist-pos.xyz;
                let u=studio[k+2u].xyz;
                let v=studio[k+3u].xyz;
                if(abs(dot(q,u))<=0.5*dot(u,u)&&abs(dot(q,v))<=0.5*dot(v,v)){
                    let pdf=dist*dist/(cosine*length(cross(u,v))*f32(choices));
                    total+=throughput*studio[k+1u].xyz*studio[k+1u].w*powerWeight(lastPdf,pdf);
                }
            }
        }
        // Ambient occlusion attenuates indirect paths, never the emitter
        // intersections above or their paired direct-light samples.
        throughput*=indirectAo;
        if(HAS_WORLD&&panoValue(2u)>0.&&(hit.id!=MISS||depth>0u||(panoValue(1u)>=0.&&dispatchInfo.band.w==0u))){
            let haze=air(o,d,hit);
            total+=throughput*haze.xyz*haze.w;
            throughput*=1.-haze.w;
        }
        if(hit.id==MISS){
            if(depth==0u){
                if(dispatchInfo.band.w!=0u){covered=0.;return vec3f(0);}
                if(!HAS_WORLD){return studio[4].xyz;}
                return total+throughput*background(d);
            }
            let factor=skyFactor(d);
            let w=powerWeight(lastPdf,skyPdf(d,factor)/max(1.,f32(choices)));
            if(HAS_WORLD){return total+throughput*panorama(d)*(studio[4].w*w);}
            return total+throughput*studio[4].xyz*(studio[4].w*factor*w);
        }
        var face=vec3f(0,1,0);
        var s=Surface(studio[5].xyz,0.,face,0.78,vec3f(0),1.);
        let point=o+d*hit.t;
        if(hit.id==GROUND){
            if(depth==0u){
                let behind=dot(point.xz,studio[1].xz);
                let sweep=1.-smoothstep(2.5/18.,1.,2.5/max(2.5,behind));
                let fade=max(sweep,smoothstep(18.,36.,length(point.xz)));
                total+=throughput*background(d)*fade;
                throughput*=1.-fade;
                if(fade>=1.){break;}
            }
            if(d.y>0.){face=-face;s.n=face;}
        }else{
            let t=tris[hit.id];
            face=normalize(cross(t.b.xyz-t.a.xyz,t.c.xyz-t.a.xyz));
            let exiting=dot(face,d)>0.;
            face=select(face,-face,exiting);
            s=materialMaps(t,hit.uv,surface(t,hit.uv,face));
            // Isotropic dielectric. Keep the geometric side separate from
            // the shading normal when entering or leaving a closed shell.
            if(HAS_GLASS&&t.nc.w>0.){
              if(rand()<t.nc.w){
                total+=throughput*s.emission;
                let ior=t.uv2.w;
                let eta=select(1./ior,ior,exiting);
                let rough=clamp(s.rough,0.001,1.);
                let m=visibleNormal(frame(s.n),-d,rough*rough,rand(),2.*PI*rand());
                let transmitted=refract(d,m,eta);
                let f0=(ior-1.)/(ior+1.);
                let fresnel=f0*f0+(1.-f0*f0)*pow(1.-saturate(dot(-d,m)),5.);
                if(dot(transmitted,face)<0.&&rand()>=fresnel){
                    d=transmitted;
                    o=point-face*1.5e-5;
                    if(!exiting){throughput*=s.base;}
                }else{
                    d=reflect(d,m);
                    if(dot(d,face)<=0.){break;}
                    o=point+face*1.5e-5;
                }
                lastPdf=1e8;
                indirectAo=1.;
                continue;
              }
            }
        }
        s.metal=clamp(s.metal,0.,1.);
        s.rough=clamp(s.rough,0.05,1.);
        let p=0.5+0.5*s.metal;
        o=point+face*1.5e-5;
        total+=throughput*s.emission;
        let last=depth+1u==config.w;
        let phi=2.*PI*rand();
        let r=rand();
        let spec=rand()<p;
        let a=s.rough*s.rough;
        let basis=frame(s.n);
        var outgoing=basis*vec3f(cos(phi)*sqrt(r),sin(phi)*sqrt(r),sqrt(1.-r));
        if(spec){outgoing=reflect(d,visibleNormal(basis,-d,a,r,phi));}
        // The reference launches its shadow ray on the side selected by
        // the scatter. For opaque surfaces a below-face sample is blocked.
        if(dot(outgoing,face)<=0.){break;}
        let slot=u32(rand()*f32(choices));
        if(slot<count){
            let k=firstLight+4u*slot;
            let pos=studio[k];
            let c=studio[k+1u];
            let u=studio[k+2u];
            let v=studio[k+3u];
            var delta=pos.xyz-o;
            if(pos.w==0.){delta+=u.xyz*(rand()-0.5)+v.xyz*(rand()-0.5);}
            if(pos.w==1.){delta=normalize(pos.xyz)*1e6;}
            let l=normalize(delta);
            let distance2=max(1e-10,dot(delta,delta));
            let cosine=dot(normalize(pos.xyz),l);
            if(dot(l,s.n)>0.&&dot(l,face)>0.&&visible(o,l,sqrt(distance2))){
                let bsdf=evaluate(s,-d,l,p);
                var gain=f32(choices)/distance2;
                if(pos.w==0.){
                    let invPdf=gain*max(0.,cosine)*length(cross(u.xyz,v.xyz));
                    gain=invPdf*powerWeight(1.,bsdf.w*invPdf);
                }else if(pos.w==1.){gain=f32(choices);}
                else if(pos.w==3.){gain*=smoothstep(u.w,max(u.w+1e-6,v.w),cosine);}
                total+=throughput*bsdf.xyz*c.xyz*c.w*gain;
            }
        }else if(slot<choices){
            let l=sampleSky(rand(),2.*PI*rand());
            if(dot(l,face)>0.&&dot(l,s.n)>0.&&visible(o,l,1e8)){
                let bsdf=evaluate(s,-d,l,p);
                let factor=skyFactor(l);
                let pdf=skyPdf(l,factor)/f32(choices);
                if(HAS_WORLD){
                    total+=throughput*bsdf.xyz*panorama(l)*(studio[4].w*s.ao*powerWeight(pdf,bsdf.w)/pdf);
                }else{
                    total+=throughput*bsdf.xyz*studio[4].xyz*(studio[4].w*factor*s.ao*powerWeight(pdf,bsdf.w)/pdf);
                }
            }
        }
        if(last||dot(outgoing,s.n)<=0.){break;}
        let bsdf=evaluate(s,-d,outgoing,p);
        lastPdf=bsdf.w;
        indirectAo=s.ao;
        throughput*=bsdf.xyz/max(1e-8,lastPdf);
        d=outgoing;
    }
    return total;
}
@compute @workgroup_size(8,8)
fn trace(@builtin(global_invocation_id) id:vec3u){
    config=dispatchInfo.size;
    if(id.x>=dispatchInfo.window.y||id.y>=dispatchInfo.band.y){return;}
    let pixel=id.xy+vec2u(dispatchInfo.window.x,dispatchInfo.band.x);
    let index=pixel.y*config.x+pixel.x;
    let address=id.y*dispatchInfo.window.y+id.x;
    let size=vec2f(config.xy);
    let first=dispatchInfo.band.z;
    var value=vec4f(0);
    if(first!=0u){value=pixels[address];}
    let steps=min(4u,config.z-first);
    for(var i=0u;i<steps;i++){
        // Split arbitrary sample counts into aligned binary blocks, e.g.
        // 192 = 128 + 64. Each block has its own randomized permutations.
        let sampleIndex=first+i;
        mask=(1u<<firstLeadingBit(config.z^sampleIndex))-1u;
        state=index+(sampleIndex&~mask)*0x9e3779b9u;
        stratum=sampleIndex&mask;
        let xy=(vec2f(pixel)+vec2f(rand(),rand())-size*0.5)*2.*studio[0].w/size.y;
        let shift=studio[2].xyz*xy.x-studio[3].xyz*xy.y;
        let ortho=studio[1].w!=0.;
        let o=studio[0].xyz+select(vec3f(0),shift,ortho);
        let d=normalize(studio[1].xyz+select(shift,vec3f(0),ortho));
        var origin=o;
        var direction=d;
        if(studio[6].y>0.){
            let sides=studio[6].z;
            let sector=rand()*max(1.,sides);
            let angle=2.*PI/max(1.,sides);
            let a=angle*floor(sector)+studio[6].w;
            var lens=vec2f(cos(angle*sector),sin(angle*sector));
            if(sides>=3.){
                lens=mix(vec2f(cos(a),sin(a)),vec2f(cos(a+angle),sin(a+angle)),fract(sector));
            }
            let ratio=studio[3].w;
            lens*=sqrt(rand())*studio[6].y*min(vec2f(1.),vec2f(ratio,1./ratio));
            let offset=studio[2].xyz*lens.x+studio[3].xyz*lens.y;
            origin+=offset;
            direction=normalize((studio[1].xyz+shift)*studio[2].w-offset);
        }
        covered=1.;
        let rgb=radiance(origin,direction);
        value+=vec4f(rgb,covered);
    }
    pixels[address]=value;
}
