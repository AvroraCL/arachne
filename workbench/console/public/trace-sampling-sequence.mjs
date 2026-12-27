// Preview, camera resets and resumed exports must start with the same
// scrambled Sobol block. Resetting only the default stratified texture
// leaves the first shuffle different and correlates low-sample results.
export function stableTraceSamples(engine){
  engine.stableNoise=true;
  const material=engine._pathTracer.material;
  material.defines.RANDOM_TYPE=1;
  // The renderer increments the seed before drawing.
  material.fragmentShader=material.fragmentShader.replace('sobolPathIndex = uint( seed );','sobolPathIndex = uint( seed - 1 );');
  material.needsUpdate=true;
}

// A band camera starts at the top, WebGL numbers pixels from the bottom.
// Neighbouring bands (including their denoise overlap) must address the
// same sequence as the corresponding pixels of a single full-size frame.
export function imageTraceSamples(engine,bands){
  stableTraceSamples(engine);
  if(bands[0].size===bands[0].height)return ()=>{};
  const m=engine._pathTracer.material;
  const offset={value:0};
  const start='rng_initialize( gl_FragCoord.xy, seed );';
  const line='uint( gl_FragCoord.y )';
  if(!m.fragmentShader.includes(start)||!m.fragmentShader.includes(line))throw Error('路径追踪分块采样接口不兼容');
  m.uniforms.arachneSampleRow=offset;
  m.fragmentShader='uniform float arachneSampleRow;\n'+m.fragmentShader
    .replace(start,'rng_initialize( gl_FragCoord.xy + vec2(0., arachneSampleRow), seed );')
    .replace(line,'uint( gl_FragCoord.y + arachneSampleRow )');
  return band=>{offset.value=band.height-band.offset-band.size;};
}

// three-gpu-pathtracer 0.0.24 borrows the full-size material for a
// quarter-size draft between tiles 1 and 2. Its generator only initializes
// these uniforms at the start of a sample, not before each remaining tile.
export function isolateTraceDraft(engine){
  const draft=engine._lowResPathTracer;
  draft.stableNoise=true;
  const update=draft.update;
  draft.update=function(){
    const m=this.material;
    const {seed,sobolTexture,opacity,blending}=m;
    const {x,y}=m.resolution;
    try{return update.call(this);}
    finally{
      m.resolution.set(x,y);
      m.seed=seed;
      m.sobolTexture=sobolTexture;
      m.opacity=opacity;
      m.blending=blending;
    }
  };
}

// Upstream getLights sorts a new list by random UUID. Rebuilding an identical
// rig can then direct the same Sobol sample to a different lamp. Three's
// numeric IDs follow construction order, including on cloned imported lights.
export function stableTraceLights(engine){
  const table=engine._pathTracer.material.lights;
  const update=table.updateFrom;
  table.updateFrom=function(lights,iesTextures){
    return update.call(this,lights.sort((a,b)=>a.id-b.id),iesTextures);
  };
}
