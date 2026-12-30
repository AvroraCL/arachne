@group(0) @binding(5) var<storage,read> atlas:array<u32>;
fn texel(base:u32,size:vec2u,pos:vec2i,srgb:bool)->vec3f{
    let p=vec2u(clamp(pos,vec2i(0),vec2i(size)-1));
    let page=atlas[base+2u+(p.y/8u)*((size.x+7u)/8u)+p.x/8u];
    var rgb=page;
    let i=(p.y%8u)*8u+p.x%8u;
    if((page&0x40000000u)!=0u){
        let word=atlas[base+(page&0x3fffffffu)+i/4u];
        rgb=((word>>((i%4u)*8u))&255u)*0x010101u;
    }
    else if((page&0x80000000u)==0u){rgb=atlas[base+page+i];}
    let c=unpack4x8unorm(rgb).xyz;
    if(!srgb){return c;}
    return select(c/12.92,pow((c+0.055)/1.055,vec3f(2.4)),c>vec3f(0.04045));
}
fn sampleMap(base:u32,uv:vec2f,srgb:bool)->vec3f{
    let size=vec2u(atlas[base],atlas[base+1u]);
    let pt=uv*vec2f(size)-0.5;
    let pixel=vec2i(floor(pt));
    let t=fract(pt);
    return mix(mix(texel(base,size,pixel,srgb),texel(base,size,pixel+vec2i(1,0),srgb),t.x),
               mix(texel(base,size,pixel+vec2i(0,1),srgb),texel(base,size,pixel+vec2i(1,1),srgb),t.x),t.y);
}
fn materialMaps(t:Triangle,bary:vec2f,original:Surface)->Surface{
    var s=original;
    let slot=u32(t.color.w);
    if(slot==0u){return s;}
    let ab=t.uv01.zw-t.uv01.xy;
    let ac=t.uv2.xy-t.uv01.xy;
    let uv=t.uv01.xy+ab*bary.x+ac*bary.y;
    if(atlas[slot]!=0u){s.base=sampleMap(atlas[slot],uv,true);}
    if(atlas[slot+1u]!=0u){s.metal=sampleMap(atlas[slot+1u],uv,false).b;}
    if(atlas[slot+2u]!=0u){s.rough=sampleMap(atlas[slot+2u],uv,false).g;}
    if(atlas[slot+3u]!=0u){s.emission=sampleMap(atlas[slot+3u],uv,true);}
    let det=ab.x*ac.y-ab.y*ac.x;
    if(atlas[slot+4u]!=0u&&abs(det)>1e-12){
        let u=((t.b.xyz-t.a.xyz)*ac.y-(t.c.xyz-t.a.xyz)*ab.y)/det;
        let axis=u-s.n*dot(u,s.n);
        if(dot(axis,axis)>1e-12){
            let tangent=normalize(axis);
            let map=sampleMap(atlas[slot+4u],uv,false)*2.-1.;
            s.n=normalize(tangent*map.x+sign(det)*cross(s.n,tangent)*map.y+s.n*map.z);
        }
    }
    if(atlas[slot+5u]!=0u){s.ao=sampleMap(atlas[slot+5u],uv,false).r;}
    return s;
}
