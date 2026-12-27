// Editing a material is view state. Keep the file, its primary slot and undo
// cursor intact. All existing layer tools see the active stack at paint.layers.
const originals=new WeakMap();
let catalogue,slotRequest;
export const textureModelKey=doc=>JSON.stringify([doc.id,doc.source.material,doc.source.reviewSource,doc.source.files?.[doc.source.reviewSource]]);
// Share only concurrent reads. The base material can change between visits.
export function readTextureCatalogue(doc){
  const key=textureModelKey(doc);
  if(slotRequest?.key===key)return slotRequest.promise;
  const promise=fetch('/api/projects/'+doc.id+'/paint/render-objects').then(async response=>{
    const info=await response.json();
    if(!response.ok)throw Error(info.error);
    return {textureSlots:info.textureSlots,materials:info.materials,unusedTextureSlots:info.unusedTextureSlots};
  }).finally(()=>{if(slotRequest?.promise===promise)slotRequest=null;});
  slotRequest={key,promise};
  return promise;
}
export function registeredSlot(doc,name){
  return catalogue?.key===textureModelKey(doc)&&Object.hasOwn(catalogue.entries,name)?catalogue.entries[name]:null;
}
export function registerTextureSlots(doc,slots){
  catalogue={key:textureModelKey(doc),entries:slots,id:doc.id,source:doc.source.reviewSource,slots:Object.keys(slots)};
}
export function instancePeers(doc,layer){
  if(!layer?.instanceId)return [];
  return Object.entries(doc.paint.textureSets??{}).flatMap(([slot,stack])=>
    stack.layers.filter(item=>item.instanceId===layer.instanceId).map(item=>({slot,item})));
}
export function instanceTargets(doc,layer){
  const sets=doc.paint.textureSets??{};
  const names=catalogue&&catalogue.id===doc.id&&catalogue.source===doc.source.reviewSource?
    catalogue.slots:Object.keys(sets);
  const linked=new Set(layer.instanceId?[layer.instanceId]:[]);
  if(layer.kind==='group'){
    const branch=new Set([layer.id]);
    for(const item of doc.paint.layers)if(branch.has(item.parentId)){
      branch.add(item.id);
      if(item.instanceId)linked.add(item.instanceId);
    }
  }
  return names.filter(name=>name!==doc.source.material&&!sets[name]?.layers.some(l=>linked.has(l.instanceId)));
}
export const projectDocument=doc=>originals.get(doc)??doc;
// An untouched GLB surface is selectable, but still uses its original
// shader. Keep the primary live texture bound until the first real edit.
export const renderDocument=doc=>doc?.pendingTextureSet?projectDocument(doc):doc;
export function initialSlotBase(doc,name,slot){
  const initial={...slot?.base};
  const override=doc.paint.sourceMaterials?.[name];
  for(const key of ['color','metallic','roughness'])if(override?.[key]!=null)initial[key]=override[key];
  return initial;
}
export function materialView(input,name,slot){
  const doc=projectDocument(input);
  if(!doc||!name||name===doc.source.material)return doc;
  const {base,baseChannels,materialGraph,layers,textureSets,...shared}=doc.paint;
  const stack=Object.hasOwn(textureSets??{},name)?textureSets[name]:null;
  if(!stack&&!slot?.base)return doc;
  const inactive={...textureSets,[doc.source.material]:{base,layers,
    ...(baseChannels?{baseChannels}:{}),...(materialGraph?{materialGraph}:{})}};
  delete inactive[name];
  const view={...doc,textureSetName:name,primaryMaterial:doc.source.material,pendingTextureSet:!stack,
    source:{...doc.source,material:name},paint:{...shared,...(stack??{base:initialSlotBase(doc,name,slot),layers:[]}),textureSets:inactive}};
  originals.set(view,doc);
  return view;
}

const localOps=new Set(['detachInstance','add','addMasked','group','arrange','update','updateMark','duplicate','move','remove',
  'transferMask','removeMask','stroke','clearUV','transformUV','shader','base','baseChannels']);
export function targetMaterialEdit(url,body,doc){
  const name=doc?.textureSetName;
  if(!name||!body||!url.startsWith('/api/projects/'+doc.id+'/paint/'))return body;
  if(url.endsWith('/commands')&&Array.isArray(body.operations))return {...body,
    operations:body.operations.map(edit=>localOps.has(edit.op)||edit.op==='image'&&edit.action==='bind'
      ?{op:'textureSet',name,edit}:edit)};
  if(body.textureSet!==undefined||body.materialId!==undefined||body.documentId!==undefined||body.imageLayer)return body;
  if(url.endsWith('/text')||url.endsWith('/assets')&&(body.placement||body.maskLayerId||body.nodeId)||
     url.endsWith('/mesh-mask')||url.endsWith('/mesh-bake')||url.endsWith('/library-import'))
    return {...body,textureSet:name};
  return body;
}
