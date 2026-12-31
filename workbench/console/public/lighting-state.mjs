// Shared with headless project validation. These values do not need a renderer.
export const oceanOptics={swell:1,detail:1,wetness:0,waterColor:'#124459'};
export const oceanDefault={level:0,height:1,wind:10,direction:45,foam:.58};
export const worldDefaults={sky:'daylight',background:true,azimuth:225,elevation:20,
  backgroundEv:0,rotation:0,strength:3,haze:.25,fog:.12,mixed:false};

// A 4K RGBE sky occupies ~43 MiB in JSON. Compare immutable strings directly,
// then serialize only settings. Never rely on a file name, length or prefix.
export function lightingFields(lighting,keepPosition=false){
  if(typeof lighting?.world?.hdr!=='string')return lighting;
  // Preserve insertion order in the wire record. Fingerprints also cover
  // the JSON spelling, so reattaching a sky at the end would change a digest.
  if(keepPosition)return {...lighting,world:{...lighting.world,hdr:null}};
  const {hdr,...world}=lighting.world;
  return {...lighting,world};
}

export function sameLighting(a,b){
  return a===b||a?.world?.hdr===b?.world?.hdr&&
    JSON.stringify(lightingFields(a))===JSON.stringify(lightingFields(b));
}

export function sameTraceProject(a,b){
  if(a===b)return true;
  if(!a||!b||!sameLighting(a.lighting,b.lighting))return false;
  return JSON.stringify({...a,lighting:undefined})===JSON.stringify({...b,lighting:undefined});
}

// An immutable, checked string may stay in JS during a local settings edit.
// Keep a weak link to the previous value across store clones. The bytes are
// still validated on first use, replacement, full normalization and restore.
const checked=new WeakMap();
let last;
export function retainedSky(lighting){
  const world=lighting?.world,hdr=world?.hdr;
  if(!hdr||typeof hdr!=='string')return;
  if(checked.get(world)?.hdr===hdr||last?.deref()?.hdr===hdr)return hdr;
}

export function checkedLighting(lighting,retained){
  if(!lighting?.world)return lighting;
  if(retained)lighting.world.hdr=retained;
  const {hdr}=lighting.world;
  if(hdr&&typeof hdr==='string'){
    const stamp={hdr};
    checked.set(lighting.world,stamp);
    if(typeof WeakRef==='function')last=new WeakRef(stamp);
  }
  return lighting;
}

const record=o=>o&&typeof o==='object'&&!Array.isArray(o);
// Compare settings after Rust normalization. Null deletes a property in a
// merge patch. A newly assigned explicit null requires a full replacement.
function difference(a,b){
  if(a===b)return;
  if(!record(a)||!record(b))return JSON.stringify(a)===JSON.stringify(b)?undefined:b;
  const patch={};
  for(const key of Object.keys(a))if(!Object.hasOwn(b,key))patch[key]=null;
  for(const key of Object.keys(b)){
    const value=difference(a[key],b[key]);
    if(value!==undefined)patch[key]=value;
  }
  if(Object.keys(patch).length)return patch;
}

function hasNull(value){
  return value===null||record(value)&&Object.values(value).some(hasNull);
}

export function lightingCommand(current,lighting){
  const replace={op:'renderLighting',lighting};
  if(!current?.world?.hdr||!lighting||current.world.hdr!==lighting.world?.hdr)return replace;
  const fields=lightingFields(lighting);
  if(hasNull(fields))return replace;
  const patch=difference(lightingFields(current),fields);
  return patch?{op:'environmentPatch',patch}:replace;
}
