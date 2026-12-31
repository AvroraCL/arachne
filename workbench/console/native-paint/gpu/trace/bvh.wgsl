struct BoxNode { lo:vec4f, hi:vec4f }
@group(0) @binding(1) var<storage,read> nodes:array<BoxNode>;
fn intersect(o:vec3f,d:vec3f,limit:f32,shadow:bool)->Hit {
    var found=Hit(limit,0xffffffffu,vec2f(0));
    let inv=1./select(d,vec3f(1e-18),abs(d)<vec3f(1e-18));
    var i=0u;
    while (i<arrayLength(&nodes)){
        let node=nodes[i];
        let a=(node.lo.xyz-o)*inv;
        let b=(node.hi.xyz-o)*inv;
        let near=min(a,b);
        let far=max(a,b);
        let leaf=node.lo.w<0.;
        if (max(max(near.x,near.y),max(near.z,0.))>min(min(far.x,far.y),min(far.z,found.t))+1e-6){
            i=select(u32(max(0.,node.lo.w)),i+1u,leaf);
            continue;
        }
        i++;
        if(!leaf){continue;}
        let first=u32(node.hi.w)-1u;
        for(var j=first;j<first+u32(-node.lo.w);j++){
            let v=tris[j].a.xyz;
            let e=tris[j].b.xyz-v;
            let f=tris[j].c.xyz-v;
            let p=cross(d,f);
            let det=dot(e,p);
            if(abs(det)<1e-13){continue;}
            let s=o-v;
            let u=dot(s,p)/det;
            if(u<0.||u>1.){continue;}
            let q=cross(s,e);
            let w=dot(d,q)/det;
            let t=dot(f,q)/det;
            // Preserve the previous median traversal's first hit for
            // coplanar triangles even after a surface-area reorder.
            if(w>=0.&&u+w<=1.&&t>1e-5&&
                (t<found.t||(t==found.t&&found.id!=MISS&&tris[j].uv2.z<tris[found.id].uv2.z))){
                found=Hit(t,j,vec2f(u,w));
                if(shadow){return found;}
            }
        }
    }
    return found;
}
