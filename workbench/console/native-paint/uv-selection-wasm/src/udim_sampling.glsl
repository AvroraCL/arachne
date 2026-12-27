// The packet is present only for live materials with independent UDIM
// channels. Its first 999 cells point into the existing packed atlas. The
// three tail cells carry the shared map's original multiplier and transform.
#ifdef ARACHNE_UDIM_PAGES
uniform highp sampler2D arachneUdimPages;
vec4 arachnePage(int row, int cell) {
    return texelFetch(arachneUdimPages, ivec2(cell, row), 0);
}

// Match the raster viewport and exported glTF normal map. Use the actual
// resident cell dimensions, clamping reads to this tile even after packing.
vec4 arachneBump(vec4 normal, ivec4 cell, vec2 local) {
    vec2 size = vec2(cell.zw);
    vec2 stepUV = 1. / size;
    float h = arachneReadRect(cell, local).r;
    vec2 delta = vec2(arachneReadRect(cell, local + vec2(stepUV.x, 0.)).r,
                      arachneReadRect(cell, local + vec2(0., stepUV.y)).r) - h;
    vec3 n = normal.xyz * 2. - 1.;
    n *= inversesqrt(max(dot(n, n), 1e-12));
    n.xy -= delta * size * .05;
    return vec4(.5 + .5 * n * inversesqrt(max(dot(n, n), 1e-12)), 1.);
}
#endif

vec4 arachneSampleTexture(float wrapMode, vec3 coord) {
    ivec4 tile = arachneTiles[int(coord.z)];
    #ifdef ARACHNE_UDIM_PAGES
    int flag = textureSize(textures, 0).x * 9;
    int row = tile.x / flag - 1;
    if (row >= 0) {
        tile.x %= flag;
        vec4 factor = arachnePage(row, 999);
        vec3 p = vec3(coord.xy, 1.);
        vec2 uv = vec2(coord.x, 1. - coord.y);
        vec2 origin = floor(uv);
        if (all(greaterThanEqual(origin, vec2(0.))) && origin.x < 10. && origin.y < 100.) {
            int number = int(origin.x) + 10 * int(origin.y);
            if (number < 999) {
                vec4 rect = arachnePage(row, number);
                vec2 local = uv - origin;
                local.y = 1. - local.y;
                if (factor.w == -2. && factor.z > 1.) {
                    ivec4 heightCell = ivec4(arachnePage(int(factor.z) - 1, number));
                    if (heightCell.z > 0) {
                        vec4 normal;
                        if (rect.z > 0.) {
                            normal = arachneReadRect(ivec4(rect), local);
                        } else {
                            vec2 baseUV = vec2(dot(arachnePage(row, 1000).xyz, p), dot(arachnePage(row, 1001).xyz, p));
                            normal = arachneReadRect(tile, baseUV);
                            normal.xy = 0.5 + (normal.xy - 0.5) * factor.xy;
                        }
                        return arachneBump(normal, heightCell, local);
                    }
                }
                if (rect.z > 0.) {
                    vec4 value = arachneReadRect(ivec4(abs(rect)), local);
                    // The shared sheet contains both linear data and sRGB
                    // images. Opacity lives in its own channel.
                    if (rect.w < 0.) value = sRGBTransferEOTF(value);
                    // A color-only page replaces RGB, not the coverage from
                    // the base texture. Read it only on cutouts/blended maps.
                    if (factor.w == -4.) {
                        vec2 baseUV = vec2(dot(arachnePage(row, 1000).xyz, p), dot(arachnePage(row, 1001).xyz, p));
                        return vec4(value.rgb, arachneReadRect(tile, baseUV).a);
                    }
                    // A negative marker tells both camera and shadow rays to
                    // discard the shared opacity and keep only vertex alpha.
                    if (factor.w == -3.) return vec4(0., value.r * factor.x, 0., -1.);
                    return vec4(value.rgb, 1.);
                }
            }
        }
        // glTF OPAQUE ignores the base texture's fourth byte. Adding
        // opacity on another page must not reinterpret it as coverage.
        if (factor.w == -3. && factor.y == 0.) return vec4(0., factor.x, 0., -1.);
        vec2 baseUV = vec2(dot(arachnePage(row, 1000).xyz, p), dot(arachnePage(row, 1001).xyz, p));
        vec4 sampleValue = arachneReadRect(tile, baseUV);
        // Negative alpha tags per-channel fallbacks. Only the shared texture
        // uses its glTF scale or strength. Tile data above is already final.
        if (factor.w == -4.) return vec4(sampleValue.rgb * factor.rgb, sampleValue.a);
        if (factor.w == -3.) return sampleValue;
        if (factor.w == -2.) {
            sampleValue.xy = 0.5 + (sampleValue.xy - 0.5) * factor.xy;
            return sampleValue;
        }
        if (factor.w < 0.) return vec4(vec3(mix(1., sampleValue.r, factor.r)), 1.);
        return sampleValue * factor;
    }
    #endif
    #if defined(ARACHNE_ALIAS_WRAP) && ARACHNE_ALIAS_WRAP
    if (wrapMode > 0.) {
        int width = textureSize(textures, 0).x;
        tile.x = tile.x % width + width * (int(wrapMode) - 1);
    }
    #endif
    return arachneReadRect(tile, coord.xy);
}

vec4 arachneSampleTexture(vec3 coord) {
    return arachneSampleTexture(0., coord);
}
