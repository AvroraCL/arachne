// three-gpu-pathtracer 0.0.24 ignores glTF occlusionTexture. Second-row
// transform padding is untouched by both upstream and our UV selector.
// Use nine floats of that padding, without a new sampler, texture or pass.
export function writeTraceOcclusion(data,start,map,index,strength,selector){
  const offset=start+16*4+3;
  if(!map){
    if(data[offset]===0)return false;
    data[offset]=0;
    return true;
  }
  if(index===undefined)throw Error('环境遮蔽贴图未载入渲染图集');
  if(map.matrixAutoUpdate)map.updateMatrix();
  const e=map.matrix.elements;
  const values=[index+1,strength,selector,e[0],e[3],e[6],e[1],e[4],e[7]];
  let dirty=false;
  for(let j=0;j<values.length;j++){
    const k=offset+8*j,v=Math.fround(values[j]);
    if(data[k]!==v){data[k]=v;dirty=true;}
  }
  return dirty;
}

// Install after the UV adapter and before optional sequence/atlas sampling.
// Keep direct lamp and emissive contributions untouched. Weight both the
// environment MIS sample and the complementary ray, including indirect light.
export function installTraceOcclusion(shader){
  let source=shader.fragmentShader;
  function patch(key,replacement){
    if(shader.defines.MATERIAL_PIXELS!==47||source.split(key).length!==2)
      throw Error('路径追踪环境遮蔽接口已变化，请核对渲染器版本');
    source=source.replace(key,replacement);
  }
  patch('struct Material {','struct Material { uint aoStart; int aoMap;');
  patch('struct SurfaceRecord {','struct SurfaceRecord { float occlusion;');
  patch('m.color = s0.rgb;',`m.color = s0.rgb;
    m.aoStart = i + 16u;
    m.aoMap = -1;`);
  patch('surf.color = albedo.rgb;',`surf.color = albedo.rgb;
    surf.occlusion = 1.;
    #if ARACHNE_AO
    uint base = material.aoStart;
    material.aoMap = int(texelFetch1D(materials,base).a) - 1;
    if(material.aoMap >= 0){
      float intensity=texelFetch1D(materials,base+2u).a;
      float selector=texelFetch1D(materials,base+4u).a;
      vec3 p=vec3((ARACHNE_SECONDARY_UV != 0 && mod(selector,2.) > .5) ? arachneUv.zw : uv,1.);
      vec3 u=vec3(texelFetch1D(materials,base+6u).a,texelFetch1D(materials,base+8u).a,texelFetch1D(materials,base+10u).a);
      vec3 v=vec3(texelFetch1D(materials,base+12u).a,texelFetch1D(materials,base+14u).a,texelFetch1D(materials,base+16u).a);
      vec3 uvPrime=vec3(dot(u,p),dot(v,p),floor(selector*.5));
      float ao=texture2D( textures, vec3( uvPrime.xy, material.aoMap ) ).r;
      surf.occlusion=clamp(mix(1.,ao,intensity),0.,1.);
    }
    #endif`);
  patch('fogSurface.volumeParticle = true;', 'fogSurface.volumeParticle = true; fogSurface.occlusion=1.;');
  patch('result = attenuatedColor * environmentIntensity','result = surf.occlusion * attenuatedColor * environmentIntensity');
  // Area lights can also be hit by the sampled BSDF. Apply AO only after
  // resolving those hits, just as in the direct-light branch above.
  patch('for ( int i = 0; i < bounces; i ++ ) {',`
    float indirectOcclusion=1.;
    for ( int i = 0; i < bounces; i ++ ) {`);
  patch('if ( hitType == NO_HIT ) {',`
    #if ARACHNE_AO
    if(indirectOcclusion<=0.)break;
    state.throughputColor*=indirectOcclusion;
    indirectOcclusion=1.;
    #endif
    if ( hitType == NO_HIT ) {`);
  patch('vec3 hitPoint = stepRayOrigin( ray.origin, ray.direction, isBelowSurface',`
    if(!isBelowSurface)indirectOcclusion=surf.occlusion;
    vec3 hitPoint = stepRayOrigin( ray.origin, ray.direction, isBelowSurface`);
  shader.fragmentShader=source;
  shader.defines.ARACHNE_AO=0;
}
