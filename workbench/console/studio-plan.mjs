import {capacity} from './public/uv-selection-geometry.mjs';
// The Rust CLI translates the recipe. The workbench validates against the actual
// revision and scene, before opening the single undoable layer transaction.
import {applyStudio,studioBounds} from './paint.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {applyProjectRender} from './public/paint-delivery-options.mjs';
import {changeObjectShading} from './public/object-shading.mjs';
import {resolvePaintRenderSettings,pathTraceOptions} from './render-options.mjs';

export async function studioInfo(doc){
  // Basic inspection stays available even if the evaluated mesh cannot be measured.
  const [{objectSlots},geometry]=await Promise.all([renderSceneObjects(doc),
    studioBounds(doc).then(bounds=>({bounds}),err=>({bounds:null,boundsError:err.message}))]);
  const p=doc.paint;
  return {...geometry,studio:true,project:doc.id,revision:doc.revision,primary:doc.source.material,
    camera:p.renderCamera??null,lighting:p.renderLighting??null,appearance:p.renderAppearance??null,
    objects:objectSlots.map(({nodeIndex:node,name,slots})=>({node,name,slots,shading:p.objectShading?.[node]}))};
}

export async function studioPlan(doc,{revision,operations,preview,render}){
  if(revision!==doc.revision)throw Object.assign(Error('修订已变化，请重新运行 studio inspect'),{status:409,currentRevision:doc.revision});
  if(typeof preview!=='boolean'||!Array.isArray(operations)||operations.length>640||(!operations.length&&!render))
    throw Error('请输入有效的棚拍清单，每批最多 512 层和 128 条场景设置');
  const layers=[],scene=[],counts=new Map(),replaced=new Map(),paint={...doc.paint};
  const targets=new Set();
  let shadingIndex=0;
  const nodes=operations.some(o=>o?.op==='shadeObjects')?
    new Set((await renderSceneObjects(doc)).objectSlots.map(o=>o.nodeIndex)):null;
  for(const op of operations){
    if(['textureSet','fittedText'].includes(op?.op)){
      if(scene.length)throw Error('请将图层放在场景设置之前');
      const slot=op.op==='fittedText'?op.slot:op.name;
      const count=(counts.get(slot)??0)+1;
      counts.set(slot,count);
      if(counts.size>128||layers.length>=512)throw Error('最多 128 个材质槽，合计 512 层');
      if(Object.hasOwn(op,'replace')){
        const selector=op.replace;
        const key=Object.keys(selector??{})[0];
        if(!['id','name'].includes(key)||Object.keys(selector).length!==1||
           typeof selector[key]!=='string'||!selector[key].trim())throw Error('replace 需要 id 或唯一名称');
        const stack=slot===doc.source.material?doc.paint:doc.paint.textureSets?.[slot];
        const matches=(stack?.layers??[]).filter(layer=>layer[key]===selector[key]);
        if(matches.length!==1)throw Error(slot+' 图层不存在或同名，请用 material layers 查询 ID '+selector[key]);
        const {id}=matches[0];
        if(targets.has(id))throw Error('同一批不能重复替换图层 '+id);
        targets.add(id);
        replaced.set(slot,(replaced.get(slot)??0)+1);
        layers.push({...op,replace:{id}});
      }else layers.push(op);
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
    if(scene.length>=128)throw Error('每批最多 128 条场景设置');
    scene.push(op);
  }
  for(const [slot,count] of counts){
    const stack=slot===doc.source.material?doc.paint:doc.paint.textureSets?.[slot];
    const current=stack?.layers?.length??0;
    const added=count-(replaced.get(slot)??0);
    if(added>0&&current+added>capacity.materialLayers)throw Error('材质槽 '+slot+' 已有 '+current+' 层，再添加 '+added+' 层会超过本机 '+capacity.materialLayers+' 层预算');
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
    layers:layers.length,slotCounts:Object.fromEntries(counts),scene:scene.map(o=>o.op),createdLayers:saved.createdLayers,
    ...(targets.size?{updated:targets.size,updatedLayers:saved.updatedLayers}:{}),settings};
}
