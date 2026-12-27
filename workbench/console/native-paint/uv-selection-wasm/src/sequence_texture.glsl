// Primary-ray differential on the hit triangle. Screen derivatives of
// divergent BVH hits would also sample unrelated objects at silhouettes.
mat2 arachneFootprint(SurfaceHit hit, Ray cameraRay, out mat2 secondary) {
    secondary = mat2(0.);
    uvec3 ids = hit.faceIndices.xyz;
    vec3 a = texelFetch1D(bvh.position, ids.x).xyz;
    vec3 b = texelFetch1D(bvh.position, ids.y).xyz;
    vec3 c = texelFetch1D(bvh.position, ids.z).xyz;
    mat3 view = transpose(mat3(cameraWorldMatrix));
    vec3 ab = view * (b - a), ac = view * (c - a);
    vec2 span = 2. * abs(vec2(invProjectionMatrix[0][0], invProjectionMatrix[1][1])) / resolution;
    #if CAMERA_TYPE != 1
    vec3 local = view * (cameraRay.origin + cameraRay.direction * hit.dist - cameraWorldMatrix[3].xyz);
    if (local.z >= -1e-6) return mat2(0.);
    span *= -local.z;
    ab.xy -= local.xy * (ab.z / local.z);
    ac.xy -= local.xy * (ac.z / local.z);
    #endif
    mat2 projected = mat2(ab.xy, ac.xy);
    if (abs(determinant(projected)) < 1e-12) return mat2(0.);
    // Both UV sets share these fetches and the screen-space differential.
    vec4 uv = texelFetch1D(attributesArray, ATTR_UV, ids.x);
    vec4 abUV = texelFetch1D(attributesArray, ATTR_UV, ids.y) - uv;
    vec4 acUV = texelFetch1D(attributesArray, ATTR_UV, ids.z) - uv;
    mat2 inv = inverse(projected), pixel = mat2(span.x, 0., 0., span.y);
    #if defined(ARACHNE_SECONDARY_UV) && ARACHNE_SECONDARY_UV
    secondary = mat2(abUV.zw, acUV.zw) * inv * pixel;
    #endif
    return mat2(abUV.xy, acUV.xy) * inv * pixel;
}

vec4 arachneFiltered(vec3 coord, mat2 footprint, float wrapMode) {
    vec2 size = vec2(arachneTiles[int(coord.z)].zw);
    vec2 span = vec2(length(footprint[0] * size), length(footprint[1] * size));
    if (max(span.x, span.y) <= 1.25) return arachneSampleTexture(wrapMode,coord);
    // Four subpixel taps in the local UV axes. Fade in at minification,
    // cap reach at grazing angles and wrap each tap inside its own tile.
    vec2 weight = smoothstep(vec2(1.25), vec2(2.5), span) * min(vec2(1.), 12. / max(span, vec2(1.)));
    vec2 dx = footprint[0] * weight.x, dy = footprint[1] * weight.y;
    vec3 a = vec3(.375 * dx + .125 * dy, 0.);
    vec3 b = vec3(.375 * dy - .125 * dx, 0.);
    return .25 * (arachneSampleTexture(wrapMode,coord + a) + arachneSampleTexture(wrapMode,coord - a)
                + arachneSampleTexture(wrapMode,coord + b) + arachneSampleTexture(wrapMode,coord - b));
}
