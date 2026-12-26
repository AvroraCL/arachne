import {collectionSubtreeIds} from './scene-collections.mjs';
import {presetRenderLights,renderLightingDefaults} from './render-lighting.mjs';

export function layerLights(rig=renderLightingDefaults){
  if(rig.preset==='custom')return rig.lights;
  if(rig.world||rig.preset==='source')return [];
  return presetRenderLights(rig.preset);
}

// Resolve against the job snapshot, never the open editor or the current project.
export function resolveViewLayer(doc,name){
  if(name===undefined)return null;
  const {paint}=doc,layer=paint.renderViewLayers?.find(l=>l.name===name);
  if(!layer)throw Error('找不到视图层，请重新选择');
  const {material,samples}=layer;
  if(material&&material!==doc.source.material&&!Object.hasOwn(paint.textureSets??{},material))
    throw Error('视图层覆盖材质已移除，请重新选择');
  if(material&&Object.values(paint.textureLayout??{}).some(layout=>layout.tiles?.length))
    throw Error('UDIM 合图暂不支持视图层材质覆盖，请使用原始材质');
  let objects=null,lighting=paint.renderLighting;
  if(layer.collections.length){
    const {collections=[],members={}}=paint.sceneCollections??{};
    const included=new Set();
    for(const id of layer.collections){
      if(!collections.some(c=>c.id===id))throw Error('视图层集合已移除，请重新选择');
      for(const child of collectionSubtreeIds(collections,id))included.add(child);
    }
    objects=Object.keys(members).filter(key=>included.has(members[key]));
    if(!objects.length)throw Error('视图层选择的集合为空');
  }
  if(layer.lights!==null){
    const lights=layerLights(lighting),group=new Set(layer.lights);
    if(layer.lights.some(id=>!lights.some(l=>l.id===id)))throw Error('视图层灯光已移除，请重新选择');
    lighting={...(lighting??renderLightingDefaults),preset:'custom',lights:lights.filter(l=>group.has(l.id))};
  }
  return {samples,objects,material,lighting,overrideLighting:layer.lights!==null};
}
