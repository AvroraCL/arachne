@group(0) @binding(1) var scene:acceleration_structure;
fn intersect(o:vec3f,d:vec3f,limit:f32,shadow:bool)->Hit {
    var query:ray_query;
    let flags=select(0u,RAY_FLAG_TERMINATE_ON_FIRST_HIT,shadow);
    rayQueryInitialize(&query,scene,RayDesc(flags,255u,1e-5,limit,o,d));
    while(rayQueryProceed(&query)){}
    let hit=rayQueryGetCommittedIntersection(&query);
    if(hit.kind==0u){return Hit(limit,0xffffffffu,vec2f(0));}
    return Hit(hit.t,hit.primitive_index,hit.barycentrics);
}
