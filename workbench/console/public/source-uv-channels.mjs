// The compositor publishes RGB/metal/rough even for an empty stack. These
// are UV0 defaults, not proof that a registered UV1 texture was repainted.
// Decide from this revision's visible stack, never from stale baked pixels.
import {initialSlotBase} from './material-focus.mjs';

// A name or a layer count alone cannot establish that these are the maps
// from this GLB. Older registrations have no seed, so bake them normally.
export function matchesOriginalPaint(doc,metadata,sha,equal){
  const {paint,source}=doc;
  if(!sha||metadata?.source_sha256!==sha||!metadata.importedLayer||
      source.format!=='glb'||metadata.material!==source.material||
      !paint||paint.layers?.length!==1||paint.materialGraph||paint.baseChannels||
      paint.surfaceBindings||paint.textureLayout||doc.modeling||
      (paint.workingColorSpace&&paint.workingColorSpace!=='srgb'))return false;
  return equal(paint.base,metadata.base)&&equal(paint.layers[0],metadata.importedLayer);
}

// Request the native channel catalogue only for registered surfaces
// that cannot be represented by the standard UV0 paint outputs.
export function needsSourceChannels(doc,materials){
  if(doc.source.format!=='glb')return false;
  for(const list of materials.values()){
    const m=list.values().next().value,e=m.emissive;
    if(m.map?.channel>0||m.metalnessMap?.channel>0||m.normalMap?.channel>0||
      m.aoMap?.channel>0||m.emissiveMap?.channel>0||
      e&&Math.max(e.r,e.g,e.b)*m.emissiveIntensity>1)return true;
  }
  return false;
}

const pairs=[['color','alpha'],['metallic','roughness']];
export function retainedSourceChannels(doc,name,slot,stack){
  const uv=slot?.secondaryUv;
  if(!uv||!stack||doc.paint.textureLayout?.[name]?.tiles?.length)return null;
  const original=initialSlotBase(doc,name,slot),retained=new Set();
  for(const [index,pair] of pairs.entries()){
    // An existing UV0 map was seeded as a layer. Removing, muting or masking
    // it intentionally reveals the base, so never reinstate it here.
    if((index===0?uv.color:uv.packed)===0)continue;
    for(const key of pair){
      const value=stack.base[key],expected=original[key];
      if(stack.baseChannels?.[key]!==undefined)continue;
      if(value===expected||(typeof value==='number'&&typeof expected==='number'&&Math.fround(value)===Math.fround(expected)))
        retained.add(key);
    }
  }
  // Emissive HDR factors and secondary UV lighting have no editable seed.
  // Retain them until a visible layer or an explicit base override takes over.
  for(const key of uv.retained??[]){
    if(stack.baseChannels?.[key]===undefined&&stack.base[key]===original[key])retained.add(key);
  }
  if(stack.materialGraph)return null;
  const hidden=new Set();
  for(const layer of stack.layers){
    if(layer.visible===false||layer.opacity===0||hidden.has(layer.parentId)){
      if(layer.kind==='group')hidden.add(layer.id);
      continue;
    }
    if(layer.kind==='group'||layer.kind==='paint'&&!layer.strokes?.length)continue;
    for(const key of retained)if(layer.channels?.[key])retained.delete(key);
    if(!retained.size)break;
  }
  return retained.size?retained:null;
}

// Keep existing stacks editable, but never silently flatten a newly targeted
// UV1 input into its constant factor. Other UV0 channels remain available.
export function overriddenSourceMaps(doc,name,slot,stack){
  if(!slot?.secondaryUv||!stack)return 0;
  const keep=retainedSourceChannels(doc,name,slot,stack);
  const {color,packed}=slot.secondaryUv;
  return (color>0&&(!keep?.has('color')||!keep?.has('alpha'))?1:0) |
    (packed>0&&(!keep?.has('metallic')||!keep?.has('roughness'))?2:0);
}

export function checkSourceChannels(doc,name,slot,prior,stack){
  if(!slot?.secondaryUv)return;
  const changed=overriddenSourceMaps(doc,name,slot,stack)&~prior;
  if(!changed)return;
  const rgba=changed&1,uv=rgba?slot.secondaryUv.color:slot.secondaryUv.packed;
  const label=rgba?'底色与透明度':'金属度与粗糙度';
  throw Error('材质「'+name+'」的'+label+'贴图使用 TEXCOORD_'+uv+'。请关闭这些绘制通道，或先把贴图转到 TEXCOORD_0');
}
