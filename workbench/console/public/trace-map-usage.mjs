// three-gpu-pathtracer 0.0.24 writes -1 for every absent map. The GLSL
// compiler cannot see that a channel is absent across the *whole* scene,
// so even solid models otherwise compile 20 atlas sampling paths.
export const traceMapChannels=Object.freeze([
  'map','normalMap','metalnessMap','roughnessMap','emissiveMap','alphaMap',
  'transmissionMap','clearcoatMap','clearcoatRoughnessMap','clearcoatNormalMap',
  'iridescenceMap','iridescenceThicknessMap','sheenColorMap','sheenRoughnessMap',
  'specularColorMap','specularIntensityMap'
]);
const channels=traceMapChannels;

export function installTraceMapUsage(shader){
  // Keep the per-material test in both beauty and shadow rays. Leave any
  // unrecognised upstream paths intact. The bit order is stable across scenes.
  shader.fragmentShader=shader.fragmentShader.replace(
    /material\.(map|\w+Map) != - 1/g,(guard,channel)=>{
      const index=channels.indexOf(channel);
      return index<0?guard:'((ARACHNE_MAPS & '+(1<<index)+') != 0 && '+guard+')';
    });
  shader.defines.ARACHNE_MAPS=(1<<channels.length)-1;
  const table=shader.materials,update=table.updateFrom;
  table.updateFrom=function(materials,textures){
    const changed=update.call(this,materials,textures);
    let bits=0;
    for(const material of materials){
      for(let i=0;i<channels.length;i++)if(material[channels[i]])bits|=1<<i;
    }
    // setDefine only recompiles when the set changes, never on a brush
    // stroke, a reordered slot or a same-channel texture replacement.
    shader.setDefine('ARACHNE_MAPS',bits);
    return changed;
  };
}
