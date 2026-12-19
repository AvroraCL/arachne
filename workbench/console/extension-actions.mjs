// Only consume plans normalized by the Rust AEP policy, never raw plugin payloads.
import {readPluginMesh} from './extension-mesh.mjs';
import {randomUUID} from 'node:crypto';
import {getJob,submit} from './jobs.mjs';
import {pathTraceOptions,resolvePaintRenderSettings} from './render-options.mjs';
import {renderLimits} from './public/render-limits.mjs';
import {previewLayerChanges,runPaintCommands} from './paint.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {defaultBrushGraph,evaluateBrushGraph,isBrushImage} from './public/paint-library.mjs';
import {blankClip} from './public/animation-keys.mjs';
import {layerLockOwner} from './public/paint-layer-tree.mjs';
import {editProjectMesh} from './mesh-edit.mjs';

async function modelObjects(doc){
  const {objectSlots}=await renderSceneObjects(doc);
  return objectSlots.map(({nodeIndex,name})=>({node:nodeIndex,name}));
}

// Resolve picker values at the same revision as the form. No RPC is launched.
export async function parameterChoices(doc,manifest){
  const selectors=new Set(manifest.commands.flatMap(c=>Object.values(c.parameters??{}).map(v=>v.selector)));
  const choices={};
  if(selectors.has('object'))choices.object=(await modelObjects(doc)).map(o=>[o.node,o.name]);
  if(selectors.has('bone'))choices.bone=(doc.paint.animation?.bones??[]).map(b=>[b.id,b.name]);
  if(selectors.has('slot'))choices.slot=[doc.source.material,...Object.keys(doc.paint.textureSets??{})].map(k=>[k,k]);
  if(selectors.has('document'))choices.document=Object.entries(doc.paint.imageDocuments??{}).map(([id,d])=>[id,d.name]);
  if(selectors.has('brush'))choices.brush=Object.entries(doc.paint.brushes??{}).map(([id,b])=>[id,b.name]);
  if(selectors.has('image'))choices.image=brushInventory(doc).images.map(i=>[i.id,i.id+'  '+i.width+' × '+i.height]);
  return choices;
}

function paintTargets(doc){
  const p=doc.paint;
  const layers=stack=>stack.layers.map(({id,name,kind,locked})=>({id,name,kind,locked:!!locked}));
  const slots=[{name:doc.source.material,layers:layers(p)},...Object.entries(p.textureSets??{}).map(([name,s])=>({name,layers:layers(s)}))];
  const images=Object.entries(p.imageDocuments??{}).map(([id,s])=>({id,name:s.name,layers:layers(s)}));
  return {slots,images};
}

async function edit({doc,preview,current,notify,signal},operation,describe){
  const operations=[operation],next=await previewLayerChanges(doc,operations);
  current();
  const changes=[describe(next)];
  if(preview)return {changes};
  const request={revision:doc.revision,operations};
  const result=await runPaintCommands(doc,request,{receipt:true,signal});
  notify(doc.id,request,result,doc.source.material);
  const created=result.createdLayers.map(({name,id})=>({name,id}));
  return {result,changes,data:{created}};
}

function animationInfo(doc){
  const {start,end,fps,tracks,clips=[],bones=[],shapes=[]}=doc.paint.animation??blankClip();
  const joints=bones.map(({id,name,object,parent,armature,head,tail})=>({id,name,object,parent,armature,head,tail}));
  return {start,end,fps,clips,bones:joints,shapes:shapes.map(({id,name,object})=>({id,name,object})),tracks:tracks.map(({kind,target,locked,keys})=>({
    kind,target,locked:!!locked,keys:keys.map(({frame,values,interpolation,channels})=>({frame,values,interpolation,channels}))
  }))};
}

async function insertKeys(ctx,rows,batch=false){
  const {doc,current}=ctx;
  const clip=structuredClone(doc.paint.animation??blankClip());
  let objects;
  for(const {kind,target,keys} of rows){
    if(kind==='shape'&&!clip.shapes?.some(s=>s.id===target))throw Error('找不到目标形态键 ID');
    if(kind==='bone'&&!clip.bones?.some(b=>b.id===target))throw Error('找不到目标骨骼 ID');
    if(kind==='object'&&target!=='*'){
      objects??=await modelObjects(doc);
      const matches=objects.filter(o=>o.name===target);
      current();
      if(matches.length!==1)throw Error('物体不存在或重名');
    }
    if(kind==='opacity'){
      const {layers}=doc.paint,layer=layers.find(l=>l.id===target);
      if(!layer||layerLockOwner(layers,layer))throw Error('图层不存在或已锁定');
    }
    let track=clip.tracks.find(t=>t.kind===kind&&t.target===target);
    if(!track){track={kind,target,keys:[]};clip.tracks.push(track);}
    if(track.locked)throw Error('轨道已锁定');
    // AEP supplies complete keys, so any overlap is a conflict. Sort once per track.
    const frames=new Set(track.keys.map(k=>k.frame));
    for(const key of keys){
      if(key.frame<clip.start||key.frame>clip.end)throw Error('请在当前动画范围内插帧');
      if(frames.has(key.frame))throw Error('目标位置已有关键帧');
      frames.add(key.frame);
      track.keys.push(key);
    }
    track.keys.sort((a,b)=>a.frame-b.frame);
  }
  const {kind,target,keys}=rows[0];
  return edit(ctx,{op:'animation',clip},()=>batch?{kind:'animation.batch',tracks:rows}:{kind:'animation.insert',track:kind,target,keys});
}

function renderInfo(doc){
  return {limits:renderLimits,savedCamera:!!doc.paint.renderCamera,format:'PNG'};
}

function renderJob(job){
  if(job.type!=='paint-render')throw Error('请选择本工程中的渲染任务');
  const {id,status,revision,renderUrl}=job;
  return {id,status,revision,...job.extensionRenderer&&{renderer:job.extensionRenderer},...status==='completed'&&{renderUrl,sha256:job.render?.sha256}};
}

function renderAction(kind,details,{doc,preview,current,renderer}){
  if(kind==='render.info')return {data:renderInfo(doc)};
  if(kind==='render.status')return {data:renderJob(getJob(doc.id,details.job))};
  if(kind!=='render.submit'&&!(kind==='render.external'&&renderer))throw Error('渲染命令无效');
  const useProjectCamera=!!doc.paint.renderCamera;
  const settings=resolvePaintRenderSettings(doc.paint,{settings:pathTraceOptions(renderer?{...details.settings,samples:1,device:"auto"}:details.settings),useProjectCamera});
  const changes=[{kind,settings:details.settings,useProjectCamera}];
  if(preview)return {changes};
  current();
  const job=submit(doc.id,'paint-render',doc.revision,randomUUID(),null,null,{settings},renderer);
  // Queuing work never advances the project revision.
  return {data:renderJob(job),changes};
}

function brushInventory({paint}){
  const brushes=Object.entries(paint.brushes??{}).map(([id,{name,graph}])=>({id,name,settings:evaluateBrushGraph(graph)}));
  const images=Object.entries(paint.assets??{}).filter(([,a])=>isBrushImage(a)).map(([id,{width,height}])=>({id,width,height}));
  return {brushes,images};
}

function useBrush(ctx,{brush,document,layer,color,points,seed}){
  const presets=ctx.doc.paint.brushes;
  if(!Object.hasOwn(presets??{},brush))throw Error('找不到指定的工程笔刷');
  const b=evaluateBrushGraph(presets[brush].graph);
  const tip={angle:b.tipAngle,roundness:b.roundness/100,scatter:b.scatter/100,grain:b.grain/100,seed};
  if(b.tipAsset)tip.tipAsset=b.tipAsset;
  if(b.grain&&b.textureAsset)tip.textureAsset=b.textureAsset;
  // Store resolved samples, tip and seed. Replaying a stroke never calls a plugin.
  const stroke={uv:true,erase:false,color,hardness:b.hardness,opacity:b.opacity,radius:b.uvRadius/4096,
    flow:b.flow,spacing:b.spacing,breaks:[],tip,stamps:b.pressure||b.pressureSize?points:points.map(([x,y])=>[x,y])};
  if(b.pressureSize)stroke.pressureMode=b.pressure?'both':'size';
  return edit(ctx,{op:'image',action:'stroke',target:'pixels',documentId:document,layerId:layer,stroke},
    ()=>({kind:'brush.stroke',brush,layer,stroke}));
}

export async function pluginContext(doc,permissions,args,signal){
  const context={};
  if(permissions.includes('brush.read'))context.brushes=brushInventory(doc);
  if(permissions.includes('mesh.read')&&args.node!==undefined&&args.primitive!==undefined)
    context.mesh=await readPluginMesh(doc,
      {node:args.node,primitive:args.primitive,...(args.offset!==undefined&&args.limit!==undefined?{offset:args.offset,limit:args.limit}:{})},signal);
  if(permissions.includes('design.read')){
    const {readDesign}=await import('./extension-design.mjs');
    context.design=await readDesign(doc,signal);
  }
  if(permissions.includes('model.read'))context.model=await modelObjects(doc);
  if(permissions.includes('paint.read'))context.paint=paintTargets(doc);
  if(permissions.includes('animation.read'))context.animation=animationInfo(doc);
  if(permissions.includes('render.read'))context.render=renderInfo(doc);
  return context;
}

export async function executeAction({kind,details},ctx){
  const {doc,preview,current,notify}=ctx;
  if(kind==='brush.list')return {data:brushInventory(doc)};
  if(kind==='brush.create'){
    const {id,name,settings}=details;
    if(Object.hasOwn(doc.paint.brushes??{},id))throw Error('笔刷编号已存在');
    const graph=defaultBrushGraph(settings);
    return edit(ctx,{op:'library',library:'brushes',action:'create',id,patch:{name,graph}},
      next=>({kind,id,name,settings:evaluateBrushGraph(next.paint.brushes[id].graph)}));
  }
  if(kind==='brush.stroke')return useBrush(ctx,details);
  if(kind.startsWith('render.'))return renderAction(kind,details,ctx);
  if(kind==='animation.list')return {data:animationInfo(doc)};
  if(kind==='animation.clips'){
    const source=doc.paint.animation??blankClip();
    const clip={...source,clips:details.clips};
    return edit(ctx,{op:'animation',clip},()=>({kind,before:source.clips??[],after:details.clips}));
  }
  if(kind==='animation.insert')return insertKeys(ctx,[details]);
  if(kind==='animation.batch')return insertKeys(ctx,details.tracks,true);
  if(kind==='paint.list')return {data:paintTargets(doc)};
  if(kind.startsWith('paint.')){
    const {operation}=details;
    if(operation.op==='textureSet'&&operation.name!==doc.source.material&&!Object.hasOwn(doc.paint.textureSets??{},operation.name))
      throw Error('请选择已有纹理集');
    return edit(ctx,operation,()=>({kind,operation}));
  }
  if(kind==='model.list'){
    const objects=await modelObjects(doc);
    current();
    return {data:{objects}};
  }
  if(kind==='mesh.get'||kind==='mesh.page'){
    const data=await readPluginMesh(doc,details,ctx.signal);
    current();
    return {data};
  }
  if(kind.startsWith('model.')||kind.startsWith('mesh.')){
    const {operation}=details;
    const request={revision:doc.revision,preview,operation};
    const mesh=await editProjectMesh(doc,request,current);
    if(preview){
      current();
      return {changes:[{operation,faceCount:mesh.faceCount,affected:mesh.parts.map(({node,primitive})=>({node,primitive}))}]};
    }
    const result={revision:mesh.revision,meshSelection:mesh.meshSelection};
    notify(doc.id,request,result,undefined,'mesh');
    return {result,changes:[{operation}]};
  }
  throw Error('插件操作未开放');
}
