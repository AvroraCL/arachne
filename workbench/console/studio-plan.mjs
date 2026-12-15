// The Rust CLI translates the recipe. The workbench validates against the actual
// revision and scene, before opening the single undoable layer transaction.
import {applyStudio} from './paint.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {applyProjectRender} from './public/paint-delivery-options.mjs';
import {changeObjectShading} from './public/object-shading.mjs';
import {resolvePaintRenderSettings,pathTraceOptions} from './render-options.mjs';

export async function studioInfo(doc){
  const {objectSlots}=await renderSceneObjects(doc),p=doc.paint;
  return {studio:true,project:doc.id,revision:doc.revision,primary:doc.source.material,
    camera:p.renderCamera??null,lighting:p.renderLighting??null,appearance:p.renderAppearance??null,
    objects:objectSlots.map(({nodeIndex:node,name,slots})=>({node,name,slots,shading:p.objectShading?.[node]}))};
}

export async function studioPlan(doc,{revision,operations,preview,render}){
  if(revision!==doc.revision)throw Object.assign(Error('修订已变化，请重新运行 studio inspect'),{status:409,currentRevision:doc.revision});
  if(typeof preview!=='boolean'||!Array.isArray(operations)||operations.length>128||(!operations.length&&!render))
    throw Error('请输入有效的棚拍清单，每批最多 128 条操作');
  const layers=[],scene=[],paint={...doc.paint};
  let shadingIndex=0;
  const nodes=operations.some(o=>o?.op==='shadeObjects')?
    new Set((await renderSceneObjects(doc)).objectSlots.map(o=>o.nodeIndex)):null;
  for(const op of operations){
    if(['textureSet','fittedText'].includes(op?.op)){
      if(scene.length)throw Error('请将图层放在场景设置之前');
      layers.push(op);
      continue;
    }
    try{
      if(op?.op==='shadeObjects'){
        if(!Array.isArray(op.objects)||op.objects.some(id=>!nodes.has(id)))throw Error('物体编号不存在，请用 studio inspect 查询 node');
        changeObjectShading(paint,op);
        shadingIndex++;
      }else if(['renderCamera','renderLighting','renderAppearance'].includes(op?.op)){
        applyProjectRender(paint,op);
      }else throw Error('不支持的场景操作');
    }catch(e){
      const key=({renderCamera:'camera',renderLighting:'lighting',renderAppearance:'appearance',
        shadeObjects:'shading['+shadingIndex+']'})[op?.op]??'scene';
      throw Error(key+' '+e.message);
    }
    scene.push(op);
  }
  let settings;
  if(render!=null){
    try{
      if(typeof render!=='object'||Array.isArray(render))throw Error('需要 JSON 对象');
      settings=pathTraceOptions(resolvePaintRenderSettings(paint,{settings:render,useProjectCamera:!!paint.renderCamera&&!render.camera}));
    }catch(e){throw Error('render '+e.message);}
  }
  const saved=await applyStudio(doc,{revision,layers,scene,preview});
  return {studio:true,project:doc.id,revision:saved.revision,preview,committed:!preview&&operations.length>0,
    layers:layers.length,scene:scene.map(o=>o.op),createdLayers:saved.createdLayers,settings};
}
