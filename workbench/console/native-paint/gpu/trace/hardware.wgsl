@group(0) @binding(1) var scene:acceleration_structure;
fn closest(o:vec3f,d:vec3f)->Hit {
    var query:ray_query;
    rayQueryInitialize(&query,scene,RayDesc(0u,255u,1e-5,1e8,o,d));
    while(rayQueryProceed(&query)){}
    let hit=rayQueryGetCommittedIntersection(&query);
    if(hit.kind==0u){return Hit(1e8,0xffffffffu,vec2f(0));}
    return Hit(hit.t,hit.primitive_index,hit.barycentrics);
}
