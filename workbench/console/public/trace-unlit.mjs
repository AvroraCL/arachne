// GLTFLoader maps KHR_materials_unlit to MeshBasicMaterial. In
// three-gpu-pathtracer 0.0.24 the same material otherwise becomes a glossy
// black surface in an unlit scene. Use the free bit above the vertex,
// flat-shading and fog bits of material texel 14. No extra texture or pass.
export function installTraceUnlit(shader){
  const pixels=shader.defines.MATERIAL_PIXELS;
  const flags='m.fogVolume = bool( int( s14.b ) & 4 );';
  const scatter='scatterRec = bsdfSample( - ray.direction, surf );';
  const source=shader.fragmentShader;
  if(pixels!==47||!source.includes('struct Material {')||!source.includes(flags)||
      !source.includes('surf.color = albedo.rgb;')||source.split(scatter).length!==2)
    throw Error('路径追踪无光照材质接口已变化');
  // After getSurfaceRecord has applied UV selection, vertex color,
  // sidedness and coverage. Do not turn the texture into a light source.
  shader.fragmentShader=source.replace('struct Material {','struct Material { bool unlit;')
    .replace(flags,flags+' m.unlit = bool( int( s14.b ) & 8 );')
    .replace(scatter,`
      if ( material.unlit ) {
        if ( state.firstRay || state.transmissiveRay || ! state.isShadowRay ) {
          gl_FragColor.rgb += surf.color * state.throughputColor;
        }
        break;
      }
      `+scatter);
  const table=shader.materials,update=table.updateFrom;
  let previous=[];
  table.updateFrom=function(materials,textures){
    const changed=update.call(this,materials,textures);
    const indices=[];
    for(let i=0;i<materials.length;i++){
      if(!materials[i].isMeshBasicMaterial)continue;
      indices.push(i);
      this.image.data[i*pixels*4+14*4+2]|=8;
    }
    // Upstream hashes its own packed values before the unlit bit is added.
    const dirty=indices.length!==previous.length||indices.some((id,i)=>previous[i]!==id);
    previous=indices;
    if(dirty&&!changed)this.needsUpdate=true;
    return changed||dirty;
  };
}
