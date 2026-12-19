// Adapter for three-gpu-pathtracer 0.0.24. Keep the texture lookup intact
// so the render atlas can still remap its coordinates after this step.
export function installGlassOptics(shader){
  const pixels=shader.defines.MATERIAL_PIXELS;
  if(pixels!==47)throw Error('路径追踪材质格式已变化');
  const table=shader.materials,update=table.updateFrom;
  table.updateFrom=function(materials,textures){
    const changed=update.call(this,materials,textures);
    // Sample 11.w is padding. A float stores two 11-bit values exactly.
    // Negative means use the RG index map. Zero leaves other shaders alone.
    let dirty=false;
    materials.forEach((material,i)=>{
      let code=0;
      if(material.userData?.arachneGlass){
        const angle=Math.round(material.anisotropyRotation/Math.PI*2048)%2048;
        code=1+angle*2048+Math.round(material.anisotropy*2047);
        if(material.metalnessMap)code=-code;
      }
      const offset=i*pixels*4+47;
      if(this.image.data[offset]!==code){this.image.data[offset]=code;dirty=true;}
    });
    if(dirty)this.needsUpdate=true;
    return changed||dirty;
  };
  let source=shader.fragmentShader;
  function replace(before,after){
    if(!source.includes(before))throw Error('路径追踪玻璃接口已变化 '+before);
    source=source.replace(before,after);
  }
  // Upstream computes the clearcoat Fresnel term at eta=1.5. GLSL pow
  // with a negative base is undefined even with exponent 2 on SwiftShader.
  replace('return pow( ( 1.0 - eta ) / ( 1.0 + eta ), 2.0 );',
    'float ratio = ( 1.0 - eta ) / ( 1.0 + eta ); return ratio * ratio;');
  replace('struct Material {','struct Material { float opticalCode;');
  replace('m.thinFilm = bool( s11.b );','m.thinFilm = bool( s11.b ); m.opticalCode = s11.w;');
  replace('struct SurfaceRecord {','struct SurfaceRecord { float stretch;');
  const sample='texture2D( textures, vec3( uvPrime.xy, material.metalnessMap ) )';
  // Only modify the surface record, not the separate shadow visibility routine.
  const start=source.indexOf('vec4 tangentSample = textureSampleBarycoord(');
  const offset=source.lastIndexOf('float metalness = material.metalness;',start);
  if(offset<0)throw Error('路径追踪表面采样接口已变化');
  const prefix=source.slice(0,offset);
  source=source.slice(offset);
  replace('float metalness = material.metalness;', 'float metalness = material.metalness; float localIor = material.ior;');
  replace('metalness *= '+sample+'.b;',`
    vec3 opticalSample = ${sample}.rgb;
    metalness *= opticalSample.b;
    if (material.opticalCode < 0.) {
      localIor = max(.0001, exp2(dot(opticalSample.rg, vec2(256., 1.)) * (log2(1001.) / 257.)) - 1.);
    }`);
  replace('surf.ior = material.ior;', 'surf.ior = localIor;');
  replace('1.0 / material.ior : material.ior;', '1.0 / localIor : localIor;');
  replace('surf.normalBasis = getBasisFromNormal( surf.normal );',`
    surf.normalBasis = getBasisFromNormal( surf.normal );
    float opt = max(0., abs(material.opticalCode) - 1.);
    surf.stretch = mod(opt, 2048.) / 2047.;
    if (surf.stretch > 0.) {
      float angle = floor(opt / 2048.) * (PI / 2048.);
      vec4 t = textureSampleBarycoord(attributesArray, ATTR_TANGENT, surfaceHit.barycoord, surfaceHit.faceIndices.xyz);
      vec3 x = t.xyz - surf.normal * dot(t.xyz, surf.normal);
      x = dot(x,x) > 1e-8 ? normalize(x) : surf.normalBasis[0];
      vec3 y = cross(surf.normal, x);
      x = cos(angle) * x + sin(angle) * y * (t.w < 0. ? -1. : 1.);
      surf.normalBasis = mat3(x, cross(surf.normal, x), surf.normal);
    }`);
  source=prefix+source;
  // Match the physical viewport's tangent roughness. Sample and evaluate
  // the same elliptical GGX distribution, including the Smith visibility.
  replace('float specularEval(',`
    vec2 glassAlpha(float a, float s) {
      return vec2(mix(a,1.,s*s),a);
    }
    float glassLambda(vec3 w, vec2 a) {
      vec2 p = w.xy * a;
      return .5 * (sqrt(1. + dot(p,p) / max(w.z*w.z,1e-10)) - 1.);
    }
    float specularEval(`);
  replace('float ggxPdf = D * G1',`
    if (surf.stretch > 0.) {
      vec2 a = max(glassAlpha(roughness, surf.stretch), vec2(1e-5));
      vec3 h = wh / vec3(a,1.);
      float hh = dot(h,h);
      D = 1. / (PI * a.x * a.y * hh * hh);
      float lambdaO = glassLambda(wo,a);
      G1 = 1. / (1. + lambdaO);
      G = 1. / (1. + lambdaO + glassLambda(wi,a));
    }
    float ggxPdf = D * G1`);
  const spec=source.indexOf('vec2( roughness )',source.indexOf('vec3 specularDirection('));
  if(spec<0)throw Error('路径追踪高光采样接口已变化');
  source=source.slice(0,spec)+'glassAlpha(roughness,surf.stretch)'+source.slice(spec+'vec2( roughness )'.length);
  replace('sampleSphere( rand2( 13 ) ) * roughness','sampleSphere( rand2( 13 ) ) * vec3(glassAlpha(roughness,surf.stretch),roughness)');
  shader.fragmentShader=source;
}
