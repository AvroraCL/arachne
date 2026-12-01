import {ShaderChunk, Vector4} from 'three';
import {viewportUVContactBounds} from './uv-selection-geometry.mjs';

// A primitive can end on the very same atlas edge as a different surface.
// Padding cannot occupy either side. Only guard coincident straight UV edges
// with different model-space endpoints, leaving continuous texture charts alone.
export function touchingPaintBounds(root, materialName) {
  const bounds = new Map();
  const primitives = [];
  root.traverse(mesh => {
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    if ((mesh.material.userData.sourceMaterial || mesh.material.name) === materialName &&
        mesh.geometry.attributes.uv?.count && mesh.geometry.attributes.position) primitives.push(mesh);
  });
  if (primitives.length < 2) return bounds;
  root.updateMatrixWorld(true);
  for (const [index, range] of viewportUVContactBounds(primitives).entries()) {
    if (range) bounds.set(primitives[index], new Vector4(...range));
  }
  return bounds;
}

// UV derivatives for the normal's tangent frame must still use the original UV.
// Constrain only the texture lookup, retaining gradients for mip selection.
export function installPaintContactFilter(material, bounds) {
  material.onBeforeCompile = shader => {
    if (!material.defines?.PAINT_CONTACT_COLOR && !material.defines?.PAINT_CONTACT_NORMAL) return;
    shader.uniforms.paintContactBounds = {value:bounds};
    shader.fragmentShader = `
      uniform vec4 paintContactBounds;
      vec4 readPaintIsland(sampler2D atlas, vec2 uv) {
        vec2 size = vec2(textureSize(atlas,0));
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        vec2 footprint = abs(dx) + abs(dy);
        vec2 extra = max(footprint - 0.5/size, vec2(0.0));
        vec2 lo = (ceil(paintContactBounds.xy*size-0.5)+0.5)/size + extra;
        vec2 hi = (ceil(paintContactBounds.zw*size-0.5)-0.5)/size - extra;
        vec2 safe = clamp(uv,min(lo,(lo+hi)*0.5),max(hi,(lo+hi)*0.5));
        return textureGrad(atlas,safe,dx,dy);
      }
    ` + shader.fragmentShader;
    for (const [flag,chunk,lookup] of [
      ['PAINT_CONTACT_COLOR','map_fragment','map, vMapUv'],
      ['PAINT_CONTACT_NORMAL','normal_fragment_maps','normalMap, vNormalMapUv']
    ]) {
      if (!material.defines?.[flag]) continue;
      shader.fragmentShader = shader.fragmentShader.replace('#include <'+chunk+'>',
        ShaderChunk[chunk].replaceAll('texture2D( '+lookup+' )','readPaintIsland( '+lookup+' )'));
    }
  };
}
