// Words 0..63 describe the world, followed by a 128x64 CDF and RGBE.
@group(0) @binding(6) var<storage,read> pano:array<u32>;
fn panoValue(i:u32)->f32{return bitcast<f32>(pano[i]);}
fn triple(i:u32)->vec3f{return vec3f(panoValue(i),panoValue(i+1u),panoValue(i+2u));}
fn panoUV(d:vec3f)->vec2f{
    var u=0.5;
    if(dot(d.xz,d.xz)>1e-12){u=fract(0.5+atan2(d.z,d.x)/(2.*PI));}
    return vec2f(u,0.5+asin(clamp(d.y,-1.,1.))/PI);
}
fn rgbE(p:vec2i)->vec3f{
    let w=i32(pano[0]);
    let i=u32(clamp(p.y,0,w/2-1)*w+((p.x+w)%w));
    let c=pano[8256u+i];
    return unpack4x8unorm(c).xyz*(255.*exp2(f32(c>>24u)-136.));
}
fn panorama(d:vec3f)->vec3f{
    let p=panoUV(d)*vec2f(1.,0.5)*f32(pano[0])-0.5;
    let i=vec2i(floor(p));
    let t=fract(p);
    return mix(mix(rgbE(i),rgbE(i+vec2i(1,0)),t.x),
        mix(rgbE(i+vec2i(0,1)),rgbE(i+vec2i(1)),t.x),t.y);
}
fn background(d:vec3f)->vec3f{
    if(HAS_WORLD&&panoValue(1u)>=0.){return panorama(d)*panoValue(1u);}
    return studio[4].xyz;
}
fn binStart(i:u32)->f32{return select(panoValue(63u+i),0.,i==0u);}
fn samplePano(u:f32,v:f32)->vec3f{
    var i=0u;
    for(var step=4096u;step>0u;step=step>>1u){
        if(panoValue(63u+i+step)<=u){i+=step;}
    }
    let a=binStart(i);
    let x=(f32(i%128u)+saturate((u-a)/max(1e-9,panoValue(64u+i)-a)))/128.;
    let y=(f32(i/128u)+v/(2.*PI))/64.;
    let theta=(x-0.5)*2.*PI;
    let phi=(y-0.5)*PI;
    return vec3f(cos(theta)*cos(phi),sin(phi),sin(theta)*cos(phi));
}
fn panoPdf(d:vec3f)->f32{
    let cell=min(vec2u(127,63),vec2u(panoUV(d)*vec2f(128.,64.)));
    let i=cell.y*128u+cell.x;
    return (panoValue(64u+i)-binStart(i))*8192./(2.*PI*PI*sqrt(max(1e-10,1.-d.y*d.y)));
}
fn air(o:vec3f,d:vec3f,hit:Hit)->vec4f{
    let base=panoValue(2u)*0.0025*exp(clamp(-(o.y*panoValue(4u)+panoValue(3u))/65.,-14.,8.));
    var optical=base*65./max(0.004,d.y);
    if(hit.id!=MISS){
        let dist=hit.t*panoValue(4u);
        let dy=clamp(d.y*dist/65.,-14.,14.);
        optical=base*dist;
        if(abs(dy)>=0.001){optical*=(1.-exp(-dy))/dy;}
    }
    var tint=mix(vec3f(0.49,0.59,0.72),vec3f(1.38,0.86,0.46),pow(max(0.,dot(d,triple(5u))),6.));
    if(panoValue(9u)>=0.){
        let x=fract(panoUV(d).x+panoValue(8u))*16.+15.5;
        let k=u32(x)%16u;
        tint=mix(triple(10u+3u*k),triple(10u+3u*((k+1u)%16u)),fract(x))*panoValue(9u);
    }
    return vec4f(tint,1.-exp(-optical));
}
