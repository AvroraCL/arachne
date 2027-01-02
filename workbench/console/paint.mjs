import {imageLayerLimit} from './public/image-layer-batch.mjs';
import {forkDrawing} from './public/drawing-links.mjs';
import {editSharedShader} from './shared-shader.mjs';
import {checkSourceChannels,overriddenSourceMaps} from './public/source-uv-channels.mjs';
import {sourceUvDelivery} from './source-uv-delivery.mjs';
import {initialSlotBase} from './public/material-focus.mjs';
import {previewCoversSets} from './public/paint-delivery-jobs.mjs';
import {replacementPlan} from './public/material-dependencies.mjs';
import {checkMaster} from './public/chromove-master.mjs';
import {imageOpacityPlan} from './public/image-opacity-plan.mjs';
import {clipboardWindow,documentFrame} from './public/image-document-size.mjs';
import {saveUVSelection} from './uv-drawing-coverage.mjs';
import {captureClippedMask,saveNativeSelection} from './drawing-clipped-mask.mjs';
import {canReplaceFrame,followsSingleFrame,drawingPasses,hasDrawingPasses,selectedPasses,renderTints,renderPickLimit,pickLabel,linkedPassPlan} from './public/render-drawing-targets.mjs';
import {libraryFill} from './public/smart-material-placement.mjs';
import {textDefaults,textFonts,checkedText,textLayerName,paragraphOrigin} from './public/image-text-style.mjs';
import {materialImageSources,embeddedDependencies,validateImageDocuments,imageDocumentOperation,imageLayerAssets,imageCoverageSources,hasImageLayerMask} from './public/image-documents.mjs';
import {checkedProjectColorSpace,imageCompositionSpace,imageCompositionDocuments,imageCompositionLayers,unifyProjectImageColors} from './public/image-color-spaces.mjs';
import {imagePlacement,warpPoint} from './public/image-warp.mjs';
import {prepareImageMoveTiles,prepareImagePreview,prepareImageSample,prepareImageSelection} from './public/image-layer-tree.mjs';
import {applyImageCombine,imageCombineLabels,planImageCombine} from './public/image-layer-combine.mjs';
import {imageStrokeQueueLimit,strokeHeader} from './public/image-stroke-queue.mjs';
import {validateObjectNames} from './public/scene-object-names.mjs';
import {validateObjectShading,changeObjectShading} from './public/object-shading.mjs';
import {validateSceneCollections,applySceneCollectionsCommand} from './public/scene-collections.mjs';
import {paintChannels,channelSpecs,activePaintChannels} from './public/paint-channels.mjs';
import {validateLibraries,libraryOperation} from './public/paint-library.mjs';
import {compileMaterialGraph,compilePaintMaterials,defaultPaintStackGraph,glassSurfaces} from './public/material-graph.mjs';
import {pinSurfaceInputs,validateSurfaceBindings} from './paint-surface-bindings.mjs';
import {modelFingerprint,validateModelState,prepareModelGeometry,preparePaintGeometry,surfaceWorkerFingerprint} from './project-model.mjs';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import fsp from 'node:fs/promises';
import {resolveViewLayer,renderScope,renderLayouts} from './public/render-view-layers.mjs';
import {sha256File,verifyFileBatch,paintBakeFiles,preparePathTraceInput,publishPathTraceOutput} from './file-fingerprint.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import {applySvgImport,prepareSvgImport} from './public/drawing-svg-batch.mjs';
import {layeredImagePlan} from './public/drawing-layered-plan.mjs';
import {constants as buffers} from 'node:buffer';
import {isDeepStrictEqual,promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {ROOT,DATA,read,commit,commitCurrent,currentProjectRevision,forkProject,projectDir,atomic} from './store.mjs';
import {checkNewSounds} from './animation-audio-storage.mjs';
import {workspacePathLayout} from './workspace-paths.mjs';
import {bindingFingerprint,demoProjectId,nativeDemoProjectId} from './demo-source.mjs';
import {legacyBlendNotice,usesLegacyBlend} from './public/model-compatibility.mjs';
import {seedGlbSlotMaps,publishWithRegistration,rememberUVMapSources} from './model-registration.mjs';
import {planMeshMapOperation,installProjectSlotAssets,checkProjectPngSnapshot,publishProjectPreparedAssets,
  validProjectFont,publishProjectFont,callProjectStorage} from './project-transaction.mjs';
import {primitiveRegistration} from './primitive-model.mjs';
import {modelTemplates} from './public/model-templates.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {renderPathTrace} from './path-trace-render.mjs';
import {projectTemplates} from './public/project-templates.mjs';
import {renderLightingDefaults,presetRenderLights,studioGroundDefaults} from './public/render-lighting.mjs';
import {captureRenderPreset,applyCheckedTrackPatch,applyProjectRender,isProjectRenderCommand,validateProjectRender,restoreArchivedPaint} from './public/paint-delivery-options.mjs';
import {commitTileEdits,tileUploads} from './tile-edits.mjs';
import {patchTiles,textureLayout,tileFiles,tileSize} from './public/texture-layout.mjs';
import {checkSourceMaterials,editSourceMaterial,checkProjector,processPreviewRequest,processStrokeQueue,validSelectionGeometry,
  validateSelectionTransform,validateSelectionSample,validatePaintStroke,planFileUpload,planDocumentExport,
  validateMaterialStackProperties,materialStackSchema,applyMaterialLayers,validateStrokeStorage,processTextureSets,processMaterialDelivery,
  drawingPanelPlan,processPaintFingerprint} from './public/uv-selection-geometry.mjs';
import {layerLockOwner,materialMaskFields} from './public/paint-layer-tree.mjs';
import {markingLayer} from './public/marking-layer.mjs';
import {applyMaterialLayerArrangement,editMaterialProperties,planMaterialLayers} from './public/material-layer-plan.mjs';
import {imageSelectionFields,uvShapePayload} from './public/uv-selection-region.mjs';
import {isStrokeBlock,strokeStorageEntry} from './public/stroke-blocks.mjs';
import {compactPaintStrokes,unpackStrokeBlock} from './stroke-compaction.mjs';
import {livePaint,tryCoveragePreview} from './paint-live.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

export const PAINT='pbr_paint';
const channels=paintChannels;
const extendedPaint=doc=>activePaintChannels(doc.paint).length>3;
const sha256=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
const asset=(doc,id)=>typeof id==='string'&&Object.hasOwn(doc.paint.assets,id)?doc.paint.assets[id]:null;
const assetPath=(doc,id)=>path.join(projectDir(doc.id),'assets',asset(doc,id).file);
const fields=(patch,keys)=>{
  if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!keys.includes(k)))throw Error('不支持的属性');
  return patch;
};
const {defaultValues}=materialStackSchema();
const patchKeys=patch=>patch&&typeof patch==='object'&&!Array.isArray(patch)?Object.keys(patch):null;
const revisionError=doc=>Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
const ranged=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const textFontRegistry=doc=>doc.paint.textFonts??{};
function checkedFontEntry(id,entry){
  if(!validProjectFont(id,entry))throw Error('工程字体登记无效');
  return entry;
}
export async function paintFontFile(doc,id){
  const entry=Object.hasOwn(textFontRegistry(doc),id)&&checkedFontEntry(id,textFontRegistry(doc)[id]);
  if(!entry)throw Object.assign(Error('工程中没有该字体'),{status:404});
  const file=path.join(projectDir(doc.id),'assets',entry.file);
  let digest;
  try{digest=await sha256File(file);}
  catch(error){if(error.code!=='ENOENT')throw error;}
  if(digest!==id)throw Object.assign(Error('缺少字体或文件已变化：'+entry.family+' · '+entry.style+'。请重新添加原字体文件'),{status:422});
  return file;
}
const registeredChecks=doc=>Object.entries(doc.source.files).map(([file,sha256])=>
  ({file,sha256,changed:'模型、UV缓存或登记输入已改变：'+path.basename(file)}));
async function checkRegisteredSource(doc,options){
  if(doc.source.bindingVersion!==2||(doc.source.format!=='glb'&&doc.source.material!=='f_16xl'))throw Error('请选择已登记的模型');
  await verifyFileBatch(registeredChecks(doc),options);
}
function paintTemplate(doc,paint){
  doc.workflowType=PAINT;doc.layers=[];doc.assets={};doc.fonts={};doc.guides={};
  delete doc.design;delete doc.imageWorkflow;delete doc.modeling;
  // An archive may reuse the GLB registration of another local project.
  // Only the incoming manifest can supply a sequence for that registration.
  delete doc.composition;delete doc.untitled;
  doc.paint=paint;
  return doc;
}
// Seed the initial snapshot before publishing it. Reuse the same native
// commands as the editors so creation does not consume an undo step.
export async function initializeTemplate(doc,key,canvas){
  if(!Object.hasOwn(projectTemplates,key))throw Error('不支持的工程模板');
  const operations=[];
  if(key==='general'||key==='product'){
    // The Rust GLB registrar measures the complete scene, including imported transforms.
    const file=path.join(path.dirname(doc.source.reviewSource),'registration.json');
    const {cameras:{center,views:{top:{span}}}}=JSON.parse(await fsp.readFile(file,'utf8'));
    const studio=key==='product',lights=presetRenderLights('studio').slice(0,studio?3:1);
    const eye=[.86,studio ? .47 : .72,1.12].map((v,i)=>center[i]+v*span);
    const camera={projection:'perspective',eye,target:center,up:[0,1,0],fov:38,orthoHeight:span};
    const lighting={...renderLightingDefaults,preset:'custom',lights,
      ...(studio?{ground:{...studioGroundDefaults,enabled:true}}:{})};
    operations.push({op:'renderCamera',camera},{op:'renderLighting',lighting});
    if(studio)operations.push({op:'renderPreset',preset:captureRenderPreset({size:'custom',width:2400,height:1800,framing:'saved'})});
  }
  if(key==='texture')operations.push({op:'add',kind:'paint',patch:{name:'绘制层'}});
  if(key==='drawing'){
    const {width=2048,height=2048}=canvas??{},documentId=crypto.randomUUID();
    operations.push({op:'image',action:'create',documentId,patch:{name:'画布',width,height}},
      {op:'image',action:'addLayer',documentId,layerId:crypto.randomUUID(),kind:'pixel'});
  }
  return operations.length?applyOperations(doc,operations):doc;
}
export async function createPaint({sourceProjectId,name,modelTemplate,workingColorSpace,projectTemplate,canvas}){
  const title=typeof name==='string'?name.trim().slice(0,100):'';
  const working=checkedProjectColorSpace(workingColorSpace);
  if(projectTemplate!==undefined){
    if(typeof projectTemplate!=='string'||!Object.hasOwn(projectTemplates,projectTemplate))throw Error('不支持的工程模板');
    if(sourceProjectId||modelTemplate!==undefined)throw Error('请选择一种模型来源');
    const {shape,label}=projectTemplates[projectTemplate];
    const next=structuredClone(await primitiveRegistration(shape??'empty'));
    if(working)next.paint.workingColorSpace=working;
    await initializeTemplate(next,projectTemplate,canvas);
    if(!title)next.untitled=true;
    return forkProject(next.id,next,title||'未命名 · '+label);
  }
  if(modelTemplate!==undefined){
    if(sourceProjectId)throw Error('请选择一种模型来源');
    if(typeof modelTemplate!=='string'||!Object.hasOwn(modelTemplates,modelTemplate))throw Error('不支持的模型模板');
    const document=await primitiveRegistration(modelTemplate);
    const next=working?{...document,paint:{...document.paint,workingColorSpace:working}}:document;
    return forkProject(document.id,next,title||modelTemplates[modelTemplate]+' · PBR 涂装');
  }
  let doc;
  for(const id of sourceProjectId?[sourceProjectId]:[nativeDemoProjectId]){
    try{doc=read(id);break;}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  if(!doc)throw Error(sourceProjectId?'找不到指定的模型工程':'示例模型尚未生成，请先运行 npm run seed:demo');
  if(usesLegacyBlend(doc))throw Object.assign(Error(legacyBlendNotice),{status:422});
  await checkRegisteredSource(doc);
  paintTemplate(doc,{base:{...defaultValues},layers:[],assets:{},...(working?{workingColorSpace:working}:{})});
  return forkProject(doc.id,doc,title||'示例模型 · PBR 涂装');
}
export async function savePaintCopy(doc,request){
  const {revision,name}=fields(request,['revision','name']);
  if(doc.revision!==revision)throw revisionError(doc);
  const title=typeof name==='string'?name.trim():'';
  if(!title||title.length>100||/[\u0000-\u001f\u007f]/.test(title))throw Error('请输入有效的工程名称');
  const {untitled,...snapshot}=doc;
  // The Rust fork already checks assets as it copies them. The GLB and its
  // projection history are shared, so verify those before publishing the copy.
  return forkProject(doc.id,snapshot,title,{copyPaintAssets:true,prepareAssets:async()=>{
    await verifyFileBatch(registeredChecks(doc));
    const current=currentProjectRevision(doc.id);
    if(current!==revision)throw revisionError({revision:current});
  }});
}
// The original stack stays in its on-disk location. A secondary stack shares
// project assets and runs through the same commands, compositor and history.
function scopedTextureSet(doc,name){
  const {textureSets,materialGraph,baseChannels,sourceMaterials,...shared}=doc.paint;
  return {...doc,textureSetName:name,source:{...doc.source,material:name},paint:{...shared,...textureSets[name]}};
}
export function textureSetDocument(doc,name){
  if(name===undefined)return doc;
  const primary=processTextureSets({action:'open',primary:doc.source.material,glb:doc.source.format==='glb',name,
    existing:Object.keys(doc.paint.textureSets??{})});
  return primary?doc:scopedTextureSet(doc,name);
}
// Decode an existing material only on the first authored edit, before committing
// any project state. The files become ordinary project assets in the same revision.
export async function prepareTextureSetMaps(doc,request,registered){
  if(doc.source.format!=='glb'||doc.revision!==request.revision||!Array.isArray(request.operations)||request.operations.length>128)return null;
  const candidates=processTextureSets({action:'seedCandidates',primary:doc.source.material,
    existing:Object.keys(doc.paint.textureSets??{}),commands:request.operations.map(o=>({op:o?.op,name:o?.name,editOp:o?.edit?.op}))});
  if(!candidates.length)return null;
  return extractSlotMaps(doc,registered,candidates);
}
async function extractSlotMaps(doc,registered,candidates){
  const slots=registered.textureSlots;
  const overrides=doc.paint.sourceMaterials??{};
  const textured=processTextureSets({action:'seedSlots',candidates,
    slots:Object.fromEntries(candidates.map(name=>[name,slots[name]])),
    marks:candidates.filter(name=>overrides[name]?.mark)});
  if(!textured.length)return null;
  const folder=await fsp.mkdtemp(path.join(projectDir(doc.id),'slot-maps-'));
  try{
    const result=await seedGlbSlotMaps(doc.source.reviewSource,folder,textured.map(name=>({
      name,overrides:overrides[name],layerId:crypto.randomUUID()
    })));
    return {folder,slots:new Map(Object.entries(result))};
  }catch(error){
    await fsp.rm(folder,{recursive:true,force:true});
    throw error;
  }
}
function installSlotSeeds(doc,seeds){
  if(!seeds)return;
  const files=Array.from(seeds.slots.values()).filter(s=>!s.sourceOnly)
    .map(({directory,paint})=>[directory,Object.keys(paint.assets)]);
  if(files.length&&!installProjectSlotAssets(projectDir(doc.id),path.basename(seeds.folder),files))
    throw Error('无法安装原材质贴图');
}
function openSlotEdit(doc,name,registered,seeds,addingLayer){
  const glb=doc.source.format==='glb',slot=registered?.textureSlots[name];
  const source=seeds?.slots.get(name),seed=source?.paint;
  // Only the native extractor can confirm that a textured slot has no
  // editable UV0 bitmap. Missing or failed extractions must still block.
  const editable=slot&&source?.sourceOnly===true?{...slot,textured:false}:slot;
  const existingAssets=Object.fromEntries(Object.values(seed?.assets??{}).map(({id})=>[id,asset(doc,id)]));
  const setup=processTextureSets({action:'initialize',glb,slot:editable,addingLayer,
    existing:Object.hasOwn(doc.paint.textureSets??{},name),overrides:doc.paint.sourceMaterials?.[name],seed,existingAssets});
  if(setup){
    Object.assign(doc.paint.assets,setup.assets);
    doc.paint.textureSets={...doc.paint.textureSets,[name]:{base:setup.base,layers:setup.layers}};
  }
  return scopedTextureSet(doc,name);
}
// For a first UDIM stroke on an untouched GLB material, read its source
// maps without creating a layer, publishing assets or taking an undo step.
export async function tileBasePreview(doc,{textureSet:name,revision}){
  if(typeof name!=='string'||name===doc.source.material||Object.hasOwn(doc.paint.textureSets??{},name))return null;
  if(doc.revision!==revision)throw revisionError(doc);
  const registered=await renderSceneObjects(doc);
  if(!Object.hasOwn(registered.textureSlots,name))throw Error('请选择可绘制的纹理集');
  const operations=[{op:'textureSet',name,edit:{op:'add'}}];
  const seeds=await prepareTextureSetMaps(doc,{revision,operations},registered);
  const cleanup=async()=>{if(seeds)await fsp.rm(seeds.folder,{recursive:true,force:true});};
  try{
    const view=openSlotEdit({...doc,paint:{...doc.paint,assets:{...doc.paint.assets}}},name,registered,seeds,true);
    const seed=seeds?.slots.get(name),assets={};
    for(const entry of Object.values(seed?.paint?.assets??{}))
      assets[entry.id]=path.join(seeds.folder,String(seed.directory),entry.file);
    return {view,assets,[Symbol.asyncDispose]:cleanup};
  }catch(error){await cleanup();throw error;}
}
function writeSlot(doc,scoped,{revertBase}={}){
  if(doc===scoped)return;
  const name=scoped.textureSetName,{base,baseChannels,layers,materialGraph,surfaceBindings}=scoped.paint;
  // pinSurfaceInputs on a scoped document sees only this stack. Merge new
  // projection bindings before pruning against all stacks at commit time.
  for(const key of ['materials','imageDocuments'])if(scoped.paint[key]!==undefined)doc.paint[key]=scoped.paint[key];
  if(surfaceBindings)doc.paint.surfaceBindings={...doc.paint.surfaceBindings,...surfaceBindings};
  // An empty layer stack may still carry authored base values and channel
  // switches. Only drop the slot when returning to its original GLB base.
  if(!revertBase||layers.length||materialGraph||baseChannels||!isDeepStrictEqual(base,revertBase)){
    doc.paint.textureSets[name]={base,layers,...(baseChannels?{baseChannels}:{}),...(materialGraph?{materialGraph}:{})};
  }else{
    delete doc.paint.textureSets[name];
    if(!Object.keys(doc.paint.textureSets).length)delete doc.paint.textureSets;
  }
}
// File-backed edits (text, images and masks) must seed and publish the slot
// in the same undo record as their asset, even on a previously untouched GLB.
export async function withSlotAssets(doc,request,action){
  const {textureSet:name,revision}=request;
  if(name===undefined||name===doc.source.material)return action(doc,(next,edit)=>edit(next));
  if(doc.revision!==revision)throw revisionError(doc);
  const add={op:'textureSet',name,edit:{op:'add'}};
  processTextureSets({action:'edit',primary:doc.source.material,command:{keys:Object.keys(add),name,editOp:'add'}});
  const registered=await renderSceneObjects(doc);
  const seeds=await prepareTextureSetMaps(doc,{revision,operations:[add]},registered);
  try{
    const view=openSlotEdit({...doc,paint:{...doc.paint,assets:{...doc.paint.assets}}},name,registered,seeds,true);
    return await action(view,(next,edit)=>{
      const scoped=openSlotEdit(next,name,registered,seeds,true);
      const slot=registered?.textureSlots[name],prior=overriddenSourceMaps(next,name,slot,scoped.paint);
      edit(scoped);
      checkSourceChannels(next,name,slot,prior,scoped.paint);
      writeSlot(next,scoped);
      pinSurfaceInputs(next);
      validate(next);
      installSlotSeeds(next,seeds);
    });
  }finally{if(seeds)await fsp.rm(seeds.folder,{recursive:true,force:true});}
}
function primaryTextureEdit(doc,operation){
  const {name,edit}=operation;
  return processTextureSets({action:'edit',primary:doc.source.material,command:{keys:patchKeys(operation),name,
    editOp:edit?.op,imageAction:edit?.action}});
}
function applyTextureSet(doc,operation,compact,seeds,registered,created){
  const {name,edit}=operation;
  const primary=primaryTextureEdit(doc,operation);
  function applySlotEdit(target){
    if(edit.op==='instance'){
      fields(edit,['op','id','sourceSet']);
      const stack=edit.sourceSet===doc.source.material?doc.paint:
        Object.hasOwn(doc.paint.textureSets??{},edit.sourceSet)?doc.paint.textureSets[edit.sourceSet]:null;
      const source=stack?.layers.find(l=>l.id===edit.id);
      if(!source||edit.sourceSet===name)throw Error('请选择另一个纹理集');
      requireUnlocked(stack.layers,source);
      if(source.instanceId&&target.paint.layers.some(l=>l.instanceId===source.instanceId))
        throw Error('目标纹理集已有此实例');
      if(source.kind==='group'){
        instanceFolder(stack.layers,source,target.paint.layers,created);
        return;
      }
      if(source.kind!=='fill')throw Error('请选择填充层或文件夹进行实例化');
      const patch=instancePatch(source);
      const added=[];
      applyOperations(target,[{op:'add',kind:'fill',patch:{...patch,name:source.name}}],undefined,{compact,created:added});
      added[0].instanceId=source.instanceId??=crypto.randomUUID();
      created?.push(added[0]);
      return;
    }
    let operation=edit;
    if(edit.op==='update'&&patchKeys(edit.patch?.values)?.length){
      const layer=target.paint.layers.find(layer=>layer.id===edit.id);
      operation={...edit,patch:{...edit.patch,values:{...layer?.values,...edit.patch.values}}};
    }
    applyOperations(target,[operation],undefined,{compact,created,root:doc});
  }
  if(primary){applySlotEdit(doc);return;}
  const scoped=openSlotEdit(doc,name,registered,seeds,['instance','add','addMasked','base','baseChannels','shader','image'].includes(edit.op));
  const slot=registered?.textureSlots[name],prior=overriddenSourceMaps(doc,name,slot,scoped.paint);
  applySlotEdit(scoped);
  checkSourceChannels(doc,name,slot,prior,scoped.paint);
  const reset=edit.op==='remove'||edit.op==='shader'&&!edit.graph;
  writeSlot(doc,scoped,{revertBase:reset?initialSlotBase(doc,name,registered.textureSlots[name]):undefined});
}

function checkedTextureSetNames(sets,primary){
  return processTextureSets({action:'stored',primary,sets:patchKeys(sets)?.map(name=>({
    name,keys:patchKeys(sets[name]),layersArray:Array.isArray(sets[name]?.layers)
  }))??null});
}
function validate(doc,{unpackBlocks=false,checkPending=true,checkRender=true,checkedPatch}={}){
  if(doc.paint.textureSets!==undefined){
    const sets=doc.paint.textureSets;
    for(const name of checkedTextureSetNames(sets,doc.source?.material)){
      const {textureSets,materialGraph,baseChannels,...shared}=doc.paint;
      const stack={...shared,...sets[name]};
      validateMaterialStack({...doc,paint:stack},{checkPending});
      compileMaterialGraph(stack.materialGraph,stack.assets);
    }
  }
  validateObjectNames(doc.paint.objectNames);
  validateObjectShading(doc.paint.objectShading);
  validateSceneCollections(doc.paint.sceneCollections);
  for(const {mark} of Object.values(doc.paint.sourceMaterials||{}))if(mark&&(!asset(doc,mark.image)||!asset(doc,mark.coverage)))throw Error('缺少投影标记素材');
  if(doc.paint.sourceMaterials!==undefined)checkSourceMaterials(doc.paint.sourceMaterials,doc.source?.material);
  if(checkRender)validateProjectRender(doc.paint,checkedPatch);
  for(const [id,entry] of Object.entries(textFontRegistry(doc)))checkedFontEntry(id,entry);
  validateSurfaceBindings(doc.paint);
  validateLibraries(doc.paint);
  if(doc.paint.drawingPalette!==undefined)drawingPanelPlan({action:'palette',colors:doc.paint.drawingPalette});
  validateImageDocuments(doc.paint,{checkStroke:validatePaintStroke,checkedUVTransform:validateSelectionTransform,
    unpackStrokeBlock:unpackBlocks?unpackStrokeBlock:undefined,checkPending});
  compileMaterialGraph(doc.paint.materialGraph,doc.paint.assets);
  return validateMaterialStack(doc,{checkPending});
}
function validateMaterialStack(doc,{checkPending}){
  const {base,baseChannels,layers,assets,materials}=doc.paint;
  const order=validateMaterialStackProperties({base,baseChannels,
    assets:Object.keys(assets).filter(id=>assets[id]),materials:Object.keys(materials??{}),
    layers:layers.map(({strokes,maskStrokes,surfaceBinding,text,name,...properties})=>({
      ...properties,name:typeof name==='string'&&name.length<=100?
        Array.from({length:name.length},(_,index)=>name.charCodeAt(index)):null
    }))
  });
  const groups=[];
  for(const layer of layers){
    for(const [key,mask] of [['strokes',false],['maskStrokes',true]]){
      const strokes=layer[key]??[];
      const stored=checkPending?strokes:strokes.filter(isStrokeBlock);
      if(stored.length)groups.push([mask,stored.map(strokeStorageEntry)]);
    }
    if(layer.kind!=='group'&&layer.text!==undefined&&
       (layer.space!=='uv'||!isDeepStrictEqual(checkedText(layer.text,textFontRegistry(doc)),layer.text)))
      throw Error('文字层属性无效');
  }
  if(groups.length)validateStrokeStorage({groups,spatial:true,checkPending});
  return order;
}
export {validate as validateProjectPaint};
const lockedError=owner=>Object.assign(Error('「'+owner.name+'」已锁定'),{status:423});
function requireUnlocked(layers,...items){
  for(const item of items){
    const owner=layerLockOwner(layers,item);
    if(owner)throw lockedError(owner);
  }
}
// Project asset records, including those in older projects, omit PNG depth.
// Resolve it only when opening that immutable original as a drawing copy.
function drawingCopyOperation(doc,{sourceAsset,...operation}){
  const entry=sha256(sourceAsset)&&asset(doc,sourceAsset);
  const {width,height}=fields(operation.patch,['name','width','height','colorSpace']);
  if(!entry||entry.file!=='paint-'+sourceAsset+'.png'||entry.width!==width||entry.height!==height)
    throw Error('绘制副本的原图或尺寸无效');
  const header=Buffer.alloc(25);
  const fd=fs.openSync(assetPath(doc,sourceAsset),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    if(fs.readSync(fd,header,0,header.length,0)!==header.length||
      header.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452'||
      header.readUInt32BE(16)!==width||header.readUInt32BE(20)!==height||![1,2,4,8,16].includes(header[24]))
      throw Error('绘制副本的原图格式或尺寸无效');
    if(header[24]===16)operation.patch={...operation.patch,bitDepth:16};
  }finally{fs.closeSync(fd);}
  return operation;
}
function applyImageOperation(doc,operation){
  if(operation.action==='create'&&operation.sourceAsset!==undefined)operation=drawingCopyOperation(doc,operation);
  const clone=operation.action==='stroke'?operation.stroke?.clone:undefined;
  if(clone?.asset!==undefined)registerImageSnapshot(doc,clone.asset,'像素取样');
  if(clone?.backdrop!==undefined)registerImageSnapshot(doc,clone.backdrop,'修复画笔目标取样');
  for(const coverage of imageCoverageSources(operation))registerImageSnapshot(doc,coverage,'选区覆盖图',true);
  imageDocumentOperation(doc.paint,operation);
}
// Keep the original UV space of a copied layer or mask. A mask may be
// moved to a layer created after the unwrap, with its own, newer artwork.
function editLayoutBindings(doc,edit){
  for(const change of doc.paint.uvTransfers??[]){
    if(change.material===doc.source.material)edit(change.layers);
  }
}
// Rust builds the subtree and remaps parent IDs and internal anchor references.
// Keep masks local, including on nested folders. Geometry IDs belong to the source slot.
function instanceFolder(layers,folder,destination,created){
  const {copies,name}=planMaterialLayers('materialCopy',layers,{targetId:folder.id});
  const originals=copies.map(c=>layers[c.source]);
  requireUnlocked(layers,...originals);
  const existing=new Set(destination.map(l=>l.instanceId).filter(Boolean));
  if(originals.some(l=>existing.has(l.instanceId)))throw Error('目标纹理集已有此文件夹中的实例');
  const added=applyMaterialLayers({duplicate:{name,copies:copies.map(({source,parent,anchors})=>({
    layer:layers[source],id:crypto.randomUUID(),parent,anchors
  }))}});
  added[0].name=folder.name;
  added[0].parentId=null;
  for(const [index,item] of added.entries()){
    delete item.geometryMask;
    item.instanceId=originals[index].instanceId??=crypto.randomUUID();
  }
  destination.push(...added);
  created?.push(...added);
}
function detachInstance(root,layers,current){
  const items=[current];
  if(current.kind==='group'){
    const peers=new Set();
    for(const stack of [root.paint,...Object.values(root.paint.textureSets??{})]){
      const other=stack.layers.find(l=>l!==current&&l.instanceId===current.instanceId);
      if(!other)continue;
      const {copies}=planMaterialLayers('materialCopy',stack.layers,{targetId:other.id});
      for(const {source} of copies)peers.add(stack.layers[source].instanceId);
    }
    const {copies}=planMaterialLayers('materialCopy',layers,{targetId:current.id});
    for(const {source} of copies.slice(1)){
      const child=layers[source];
      if(child.instanceId&&peers.has(child.instanceId))items.push(child);
    }
  }
  requireUnlocked(layers,...items);
  for(const item of items)delete item.instanceId;
  unlinkSingletons(root.paint);
}
function instancePatch(layer,keys){
  const {name,maskStrokes,maskEffects,strokes,text,...source}=layer;
  return processTextureSets({action:'instance',source,keys});
}
function syncInstances(root,source,keys){
  if(!source.instanceId)return;
  const patch=instancePatch(source,keys);
  if(!Object.keys(patch).length)return;
  for(const [name,stack] of [[root.source?.material,root.paint],...Object.entries(root.paint.textureSets??{})]){
    for(const item of stack.layers){
      if(item===source||item.instanceId!==source.instanceId)continue;
      requireUnlocked(stack.layers,item);
      if('maps' in patch||'documentMaps' in patch)rememberUVMapSources(root,item,name);
      Object.assign(item,structuredClone(patch));
    }
  }
}
function unlinkSingletons(paint){
  const groups=new Map();
  for(const stack of [paint,...Object.values(paint.textureSets??{})]){
    for(const item of stack.layers)if(item.instanceId)
      groups.set(item.instanceId,groups.has(item.instanceId)?null:item);
  }
  for(const item of groups.values())if(item)delete item.instanceId;
}
export function applyMaskPreset(view,id,preset){
  const layer=view.paint.layers.find(l=>l.id===id);
  if(!layer)throw Error('请先选中要应用智能蒙版的图层');
  requireUnlocked(view.paint.layers,layer);
  const effects=preset.layers[0].maskEffects.map(e=>({...e,id:crypto.randomUUID()}));
  applyOperations(view,[{op:'update',id,patch:{maskEnabled:true,maskEffects:[...(layer.maskEffects||[]),...effects]}}]);
}

function addUvMask(fields,operation){
  if(operation.kind!=='fill'||operation.stroke?.uv!==true||!operation.stroke.rect)throw Error('请指定填充层 UV 蒙版');
  validatePaintStroke(operation.stroke,true);
  fields.maskStrokes=[operation.stroke];
}

// CLI drawing appends independent fills. Keep wrapper and per-layer checks,
// but enter the target stack once instead of validating it after every shape.
// Placement, nested layers and UV1 overrides need their intermediate state.
function appendOnlyFills(operations,registered){
  const name=operations[0]?.name;
  return typeof name==='string'&&operations[0].op==='textureSet'&&
    !registered?.textureSlots[name]?.secondaryUv&&operations.every(o=>
      o?.op==='textureSet'&&o.name===name&&o.edit?.kind==='fill'&&
      (o.edit.op==='add'||o.edit.op==='addMasked')&&o.edit.parentId==null&&o.edit.placement==null);
}

function applyOperations(next,operations,registered,{compact=false,textureSeeds,created,root=next}={}){
  if(!Array.isArray(operations)||!operations.length||operations.length>128)throw Error('需要 1–128 条制作命令');
  if(appendOnlyFills(operations,registered)){
    const primary=primaryTextureEdit(next,operations[0]);
    for(let i=1;i<operations.length;i++)primaryTextureEdit(next,operations[i]);
    const edits=operations.map(o=>o.edit);
    if(primary)operations=edits;
    else{
      const scoped=openSlotEdit(next,operations[0].name,registered,textureSeeds,true);
      applyOperations(scoped,edits,undefined,{compact,created,root:next});
      writeSlot(next,scoped);
      // The scoped pass ordered and compacted the slot. Check shared bindings
      // and the complete document once, as for a single texture-set edit.
      return finishOperations(next,compact,[]);
    }
  }
  const p=next.paint,reproject=[];
  for(const o of operations){
    const {op,id,patch}=o;
    if(op==='textureSet'){applyTextureSet(next,o,compact,textureSeeds,registered,created);continue;}
    if(op==='detachInstance'){
      fields(o,['op','id']);
      const current=p.layers.find(l=>l.id===id);
      if(!current?.instanceId)throw Error('图层未关联其他纹理集');
      detachInstance(root,p.layers,current);
      continue;
    }
    if(op==='sourceMaterial'){
      if(Object.hasOwn(p.textureSets??{},o.name)&&(!patch||['color','metallic','roughness','mark'].some(k=>Object.hasOwn(patch,k))))
        throw Error('此材质已使用纹理集，请在材质图层的纹理集中编辑');
      fields(o,['op','name','patch']);
      if(next.source.format!=='glb')throw Error('无法编辑该模型材质');
      const records=editSourceMaterial(p.sourceMaterials,next.source.material,registered,o);
      if(Object.keys(records).length)p.sourceMaterials=records;else delete p.sourceMaterials;
      continue;
    }
    if(op==='shadeObjects'){changeObjectShading(p,o);continue;}
    if(op==='renameObjects'){validateObjectNames(o.names);if(!o.names||!Object.keys(o.names).length)throw Error('请选择物体');p.objectNames={...p.objectNames,...o.names};continue;}
    if(op==='sceneCollections'){const updated=applySceneCollectionsCommand(p.sceneCollections,o);if(updated)p.sceneCollections=updated;else delete p.sceneCollections;continue;}
    if(isProjectRenderCommand(op)){
      applyProjectRender(p,o,registered?.visibility);
      if(op==='textureLayout')for(const layout of Object.values(p.textureLayout||{})){
        for(const t of layout.tiles)for(const map of [t,...Object.values(t.maps??{}),...(t.layers??[]).flatMap(l=>[l,{asset:l.source},{asset:l.mask}])]){
          if(map.asset&&!asset(next,map.asset))throw Error('UDIM 贴图不存在 · '+t.number);
        }
      }
      continue;
    }
    if(op==='image'){
      if(o.action==='importSvg'){
        if(operations.length!==1||root!==next)throw Error('SVG 只能作为单独的画板导入事务');
        fields(o,['op','action','documentId','steps']);
        applySvgImport(p,o);
        continue;
      }
      if(o.action==='unlinkRender'){
        fields(o,['op','action','documentId','layerId']);
        const {layers}=imageSourceDocument(next,o.documentId);
        const layer=layers.find(item=>item.id===o.layerId);
        if(!layer?.renderLink)throw Error('图层没有关联渲染结果');
        requireUnlocked(layers,layer);
        delete layer.renderLink;
        continue;
      }
      if(o.action==='forkBinding'){
        fields(o,['op','action','documentId','slot','materialLayerId','channel','newDocumentId']);
        forkDrawing(next,o,crypto.randomUUID);
        continue;
      }
      const binding=o.action==='bind'&&o.materialLayerId?p.layers.find(item=>item.id===o.materialLayerId):null;
      if(binding)rememberUVMapSources(next,binding);
      applyImageOperation(next,o);
      if(binding?.instanceId)syncInstances(root,binding,['documentMaps','channels','maps']);
      continue;
    }
    if(op==='drawingPalette'){
      fields(o,['op','colors']);
      const {colors}=drawingPanelPlan({action:'palette',colors:o.colors});
      if(colors.length)p.drawingPalette=colors;else delete p.drawingPalette;
      continue;
    }
    if(op==='library'){libraryOperation(p,o);continue;}
    if(op==='shader'){
      editSharedShader(next,root,o);
      continue;
    }
    if(op==='baseChannels'||op==='base'){
      p[op]=applyMaterialLayers({base:{previous:p[op],patch}});
      continue;
    }
    if(op==='add'||op==='addMasked'||op==='group'){
      const grouping=op==='group',newId=crypto.randomUUID();
      const placement=o.placement===null?{}:o.placement;
      const edit=editMaterialProperties(grouping?'materialGroup':'materialAdd',p.layers,{
        ids:grouping?(o.ids===undefined?[id]:o.ids):undefined,newId,
        targetId:o.parentId,kind:o.kind,materialEdit:{placement}
      },patch);
      // Create the fill and its UV mask in one undoable edit. Never expose an
      // unmasked intermediate layer or require callers to predict layer IDs.
      if(op==='addMasked')addUvMask(edit.fields,o);
      for(const index of edit.plan.selected??[])p.layers[index].parentId=newId;
      p.layers.splice(edit.plan.index,0,edit.fields);
      created?.push(edit.fields);
      continue;
    }
    if(op==='arrange'){
      const plan=planMaterialLayers('materialArrange',p.layers,{ids:o.ids===undefined?[id]:o.ids,
        targetId:o.parentId,anchorId:o.anchorId,placement:o.placement});
      p.layers=applyMaterialLayerArrangement(p.layers,plan);
      continue;
    }
    if(op==='updateMark'){
      fields(o,['op','id','stroke','convert','patch']);
      const item=p.layers.find(layer=>layer.id===id);
      const target=markingLayer(item,p,next.source.material);
      if(!target)throw Error('请选择参数化图形或仅含一个实心 UV 选区的填充层');
      requireUnlocked(p.layers,item);
      if(target.blocked)throw Error(target.blocked);
      if(target.convert!==(o.convert===true))throw Error('替换原有 UV 选区需要明确选择「转换为参数化图形」');
      if(!o.stroke?.marking)throw Error('缺少参数化图形参数');
      validatePaintStroke(o.stroke,true);
      if(patch!==undefined){
        fields(patch,['name','values']);
        const changes={...patch};
        if(patch.values!==undefined)changes.values={...item.values,...fields(patch.values,['color','metallic','roughness'])};
        const edit=editMaterialProperties('materialUpdate',p.layers,{targetId:id},changes,item);
        Object.assign(item,edit.fields);
        syncInstances(root,item,Object.keys(edit.fields));
      }
      item.maskStrokes[0]=o.stroke;
      created?.push(item);
      continue;
    }
    if(op==='remove'){
      if(o.ids!==undefined){
        fields(o,['op','ids']);
        if(!Array.isArray(o.ids))throw Error('图层选择无效');
      }
      const plan=planMaterialLayers('materialRemove',p.layers,{targetId:id,ids:o.ids});
      p.layers=applyMaterialLayerArrangement(p.layers,plan);
      editLayoutBindings(next,records=>{
        const kept=new Set(p.layers.map(layer=>layer.id));
        for(let i=records.length-1;i>=0;i--)if(!kept.has(records[i].id))records.splice(i,1);
      });
      continue;
    }
    if(op==='duplicate'){
      if(o.ids!==undefined&&(!Array.isArray(o.ids)||id!==undefined||Object.hasOwn(o,'copyProjector')))throw Error('图层选择无效');
      const {copies,name}=planMaterialLayers('materialCopy',p.layers,{targetId:id,ids:o.ids});
      const layers=applyMaterialLayers({duplicate:{name,copies:copies.map(({source,parent,anchors,name})=>({
        layer:p.layers[source],id:crypto.randomUUID(),parent,anchors,name
      }))}});
      editLayoutBindings(next,records=>{
        for(const [i,copy] of copies.entries()){
          const original=records.find(item=>item.id===p.layers[copy.source].id);
          if(original)records.push({...original,id:layers[i].id});
        }
      });
      // Keep each tree directly above its source, as with an individual copy.
      // Insert from the top so earlier source indices remain valid.
      for(let end=copies.length;end>0;){
        let root=end-1;
        while(copies[root].parent!==null)root--;
        p.layers.splice(copies[root].source+1,0,...layers.slice(root,end));
        end=root;
      }
      if(Object.hasOwn(o,'copyProjector')){
        const copy=layers[0];
        if(layers.length!==1||copy.kind!=='decal'||!copy.projector||copy.instanceId||!o.copyProjector)
          throw Error('只能拖动复制单个独立投射贴花');
        const update=editMaterialProperties('materialUpdate',p.layers,{targetId:copy.id},{projector:o.copyProjector},copy);
        Object.assign(copy,update.fields);
        reproject.push(copy.id);
      }
      continue;
    }
    if(op==='move'){
      const order=planMaterialLayers('materialMove',p.layers,{targetId:id,index:o.index});
      p.layers=order.map(index=>p.layers[index]);
      continue;
    }
    if(op==='update'&&o.ids!==undefined){
      // Visibility, including on locked layers, is local to this stack.
      fields(o,['op','ids','patch']);
      if(typeof fields(patch,['visible']).visible!=='boolean')throw Error('图层可见性无效');
      const selected=planMaterialLayers('materialVisibility',p.layers,{ids:o.ids});
      for(const index of selected)p.layers[index].visible=patch.visible;
      continue;
    }
    if(op==='update'){
      const current=p.layers.find(layer=>layer.id===id);
      const {plan,fields:values}=editMaterialProperties('materialUpdate',p.layers,{targetId:id},patch,current);
      const item=p.layers[plan.index];
      if(plan.clearText)delete item.text;
      if(plan.reproject)reproject.push(item.id);
      if('maps' in values||'documentMaps' in values)rememberUVMapSources(next,item);
      Object.assign(item,values);
      syncInstances(root,item,Object.keys(values));
      continue;
    }
    if(op==='transferMask'||op==='removeMask'){
      const operation=op==='transferMask'?'materialTransferMask':'materialRemoveMask';
      const {edits}=planMaterialLayers(operation,p.layers,{targetId:id,
        materialEdit:{keys:Object.keys(o),sourceId:o.sourceId,copy:typeof o.copy==='boolean'?o.copy:undefined}});
      const sources=edits.map(([,origin])=>origin===null?null:
        Object.fromEntries(materialMaskFields.map(key=>[key,p.layers[origin][key]])));
      const changes=applyMaterialLayers({masks:{sources}});
      editLayoutBindings(next,records=>{
        const snapshot=new Map(records.map(({id,mask,strokes})=>[id,{mask,strokes}]));
        for(const [target,origin] of edits){
          const id=p.layers[target].id;
          const source=origin===null?null:snapshot.get(p.layers[origin].id);
          const entry=records.find(item=>item.id===id);
          if(entry)Object.assign(entry,source??{mask:null,strokes:0});
          else if(source)records.push({id,paint:0,mask_only:true,...source});
        }
      });
      for(const [index,[target]] of edits.entries()){
        const item=p.layers[target],{remove,patch}=changes[index];
        for(const key of remove)delete item[key];
        Object.assign(item,patch);
      }
      continue;
    }
    if(op==='transformUV'||op==='clearUV'){
      const transform=op==='transformUV';
      const {index,stroke}=planMaterialLayers(transform?'materialTransformUv':'materialClearUv',p.layers,
        {targetId:id,selection:transform?o.transform:o});
      p.layers[index].strokes.push(stroke);
      continue;
    }
    if(op==='stroke'){
      if(o.stroke?.marking)throw Error('参数化图形需要独立填充层');
      const {index,field,mask}=planMaterialLayers('materialStroke',p.layers,{targetId:id,selection:o.target});
      validatePaintStroke(o.stroke,mask);
      (p.layers[index][field]??=[]).push(o.stroke);
      continue;
    }
    throw Error('制作命令无效');
  }
  if(next===root&&operations.some(o=>o.op==='remove'||o.edit?.op==='remove'))unlinkSingletons(root.paint);
  return finishOperations(next,compact,reproject);
}
function finishOperations(next,compact,reproject){
  const p=next.paint;
  pinSurfaceInputs(next,{reproject});
  const stackOrder=validate(next,{checkPending:!compact});
  if(compact)compactPaintStrokes(p);
  p.layers=stackOrder.map(index=>p.layers[index]);
  return next;
}
export function applyPlacedMaterial(doc,materialId,placement){
  const existing=new Set(doc.paint.layers.map(layer=>layer.id));
  const atTop=placement?.zone==='top'&&Object.keys(placement).length===1;
  applyOperations(doc,[libraryFill(doc.paint,materialId,atTop?{}:{placement})]);
  return doc.paint.layers.find(layer=>!existing.has(layer.id)).id;
}
// Only new UV text and explicit re-fits adopt the current surface metric.
// Content edits keep the saved transform, including on older projects.
export async function measurePanels(doc,{revision,slot=doc.source.material,regions=[],limit=0,mirror}){
  if(revision!==doc.revision)throw revisionError(doc);
  if(doc.source.format!=='glb')throw Error('测量印刷面需要 GLB 模型');
  if(typeof slot!=='string'||!slot||!Array.isArray(regions)||regions.length>128||
    !Number.isInteger(limit)||!ranged(limit,0,512)||regions.some(r=>!Array.isArray(r)||r.length!==4||!r.every(unit)))
    throw Error('请指定有效的图形区域与材质槽');
  if(mirror!==undefined&&(regions.length!==1||!['x','y','z'].includes(mirror)))throw Error('请选择一块平面和镜像轴');
  const output=await runPaintToolJson(['uv-panels'],'无法测量模型表面',{
    input:{source:doc.source,modeling:doc.modeling,slot,regions,limit,mirror}
  });
  return JSON.parse(output);
}

export async function studioBounds(doc){
  return JSON.parse(await runPaintToolJson(['studio-bounds'],'无法读取场景包围盒',{
    input:{source:doc.source,modeling:doc.modeling},maxBuffer:4*1024**2
  }));
}

async function textAxes(doc,places){
  if(!places.length||doc.source?.format!=='glb')return [];
  const points=places.map(place=>{
    if(!place||!unit(place.x)||!unit(place.y))throw Error('文字放置位置无效');
    return [place.x,place.y];
  });
  const output=await runPaintToolJson(['text-uv-axes'],'无法读取文字所在的模型表面',{
    input:{source:doc.source,modeling:doc.modeling,points}
  });
  return JSON.parse(output);
}
function fitTextScale(place,{width,height},[sx,sy]=[1,1]){
  if(!place?.fit)return undefined;
  const edge=Math.max(width,height);
  const scale=Math.min(4,place.fit[0]*edge/(width*sx),place.fit[1]*edge/(height*sy));
  if(scale<.01)throw Error('文字框太小，无法保持比例，请扩大适配区域');
  return scale;
}

// Replace only the authored content. Preserve identity, order, parent, visibility
// and blend settings. Never discard painted masks, linked assets or instances.
function replaceStudioLayer(doc,{name,edit},id){
  const stack=name===doc.source.material?doc.paint:doc.paint.textureSets?.[name];
  const layer=stack?.layers.find(l=>l.id===id);
  if(!layer)throw Error('找不到待替换图层');
  requireUnlocked(stack.layers,layer);
  const strokes=layer.maskStrokes??[];
  if(layer.instanceId||layer.materialId||layer.surfaceBinding||layer.kind!==edit.kind||
     layer.maps||layer.documentMaps||layer.mask||
     layer.maskEffects?.length||strokes.length>1||strokes.some(s=>!s.uv||!s.rect||s.marking)||
     (layer.kind==='decal'&&(!layer.text||layer.space!=='uv'))||
     !['fill','decal'].includes(layer.kind))
    throw Error('仅支持同类型的独立纯色层、单个 UV 图形或 UV 文字层');
  const {fields:content}=editMaterialProperties('materialAdd',[],{
    newId:id,kind:edit.kind,materialEdit:{}
  },edit.patch);
  if(edit.op==='addMasked')addUvMask(content,edit);
  const keys=layer.kind==='fill'?['channels','values','maskBase','maskEnabled','maskStrokes','maskEffects']:
    ['image','x','y','uvScale','scale'];
  for(const key of keys){
    if(Object.hasOwn(content,key))layer[key]=content[key];
    else delete layer[key];
  }
  layer.name=content.name;
  return layer;
}

// Stage the rendered PNGs before committing. Only the ordinary layer operations
// enter the project transaction, so all shapes and labels share one undo step.
async function drawWithLabels(doc,{revision,operations,textureSet},preview,studio){
  if(doc.revision!==revision)throw revisionError(doc);
  if(!Array.isArray(operations)||!operations.length||operations.length>(studio?512:128))throw Error('绘制操作数量无效');
  const slotOf=o=>o?.op==='fittedText'?o.slot:o?.name;
  const first=slotOf(operations[0]),bySlot=new Map(),axes=new Map();
  const allowed=studio?['addMasked','add']:['addMasked','updateMark'];
  for(const item of operations){
    const slot=slotOf(item);
    if(typeof slot!=='string'||!slot.trim()||(!studio&&(slot!==first||preview&&textureSet!==slot))||
      !(item.op==='fittedText'||item.op==='textureSet'&&allowed.includes(item.edit?.op)))
      throw Error(studio?'棚拍图层操作或材质槽无效':'请在同一材质槽内绘制图形与文字');
    if(!bySlot.has(slot))bySlot.set(slot,[]);
    if(item.op==='fittedText')bySlot.get(slot).push(item);
  }
  const primary=doc.source.material;
  const registered=bySlot.size>1||first!==primary?await renderSceneObjects(doc):undefined;
  for(const [slot,items] of bySlot){
    if(slot!==primary&&!Object.hasOwn(registered.textureSlots,slot))throw Error('请选择可绘制的纹理集 '+slot);
    const surface=slot===primary?doc:{...doc,source:{...doc.source,material:slot}};
    const scales=await textAxes(surface,items.map(o=>o.placement));
    items.forEach((item,i)=>axes.set(item,scales[i]));
  }
  const edits=[],labels=new Map(),images=new Map(),fonts=textFontRegistry(doc);
  const replaceIds=operations.map(item=>studio?item.replace?.id:undefined);
  async function prepare(index){
    for(;index<operations.length;index++){
      const item=operations[index];
      if(item.op==='textureSet'){
        const {replace,...add}=item;
        edits.push(add);
        continue;
      }
      const {x,y,fit}=item.placement??{};
      if(!unit(x)||!unit(y)||!Array.isArray(fit)||fit.length!==2||!fit.every(n=>unit(n)&&n>0))
        throw Error('文字适配区域无效');
      const style=checkedText({...textDefaults,...item.text},fonts);
      return withRenderedText(doc,style,(png,file)=>{
        const {entry}=png;
        images.set(entry.id,{...png,file});
        const slot=item.slot,uvScale=axes.get(item);
        labels.set(index,{style,entry});
        const scale=fitTextScale(item.placement,entry,uvScale);
        // Historically an omitted alignment centered the image in its fit box.
        const align=item.text?.align??'center';
        const inkWidth=entry.width*scale*(uvScale?.[0]??1)/Math.max(entry.width,entry.height);
        const offset=(fit[0]-inkWidth)*.5*(align==='left'?-1:align==='right'?1:0);
        edits.push({op:'textureSet',name:slot,edit:{op:'add',kind:'decal',patch:{
          image:entry.id,name:item.name??textLayerName(style),space:'uv',x:x+offset,y,uvScale,scale}}});
        return prepare(index+1);
      });
    }
    const created=[];
    // One add per new slot is enough to seed the original maps.
    const seeds=registered?await prepareTextureSetMaps(doc,{revision,operations:studio?
      [...new Map(edits.map(edit=>[edit.name,edit])).values()]:edits},registered):null;
    function apply(next){
      for(const {entry} of images.values())next.paint.assets[entry.id]=entry;
      // Keep the command validator's batch bound inside a single unpublished revision.
      for(let i=0;i<edits.length;){
        if(replaceIds[i]){
          created.push(replaceStudioLayer(next,edits[i],replaceIds[i]));
          i++;
          continue;
        }
        const start=i++;
        while(i<edits.length&&!replaceIds[i]&&i-start<128)i++;
        applyOperations(next,edits.slice(start,i),registered,{created,textureSeeds:seeds});
      }
      if(studio?.length)applyOperations(next,studio,registered);
      for(const [i,{style}] of labels)created[i].text=style;
      validate(next);
      return next;
    }
    // The staged assets live until this callback finishes. No asset is published
    // and no project transaction is opened when preparing a proof.
    let saved;
    try{
      if(preview){
        const next=apply(structuredClone(doc));
        if(studio)return {revision};
        const view=textureSetDocument(next,first);
        for(const {directory,paint} of seeds?.slots.values()??[]){
          for(const entry of Object.values(paint.assets))
            images.set(entry.id,{file:path.join(seeds.folder,String(directory),entry.file)});
        }
        return await preview(view,images);
      }
      saved=commit(doc.id,revision,next=>{
        apply(next);
        installSlotSeeds(next,seeds);
        for(const png of images.values())ensurePaintAsset(doc,png);
        return next;
      },studio?'棚拍场景与图层':'批量绘制图形与文字');
    }finally{if(seeds)await fsp.rm(seeds.folder,{recursive:true,force:true});}
    const receipts=created.map(({id,name,x,y,scale,uvScale=[1,1]},i)=>{
      if(!labels.has(i))return {id,name};
      const {width,height}=labels.get(i).entry,unit=scale/Math.max(width,height)/2;
      const dx=width*unit*uvScale[0],dy=height*unit*uvScale[1];
      return {id,name,bounds:[x-dx,y-dy,x+dx,y+dy]};
    });
    if(!replaceIds.some(Boolean))return {revision:saved.revision,createdLayers:receipts};
    return {revision:saved.revision,createdLayers:receipts.filter((_,i)=>!replaceIds[i]),
      updatedLayers:receipts.filter((_,i)=>replaceIds[i])};
  }
  return prepare(0);
}

export async function previewDrawing(doc,body){
  return drawWithLabels(doc,body,async(next,images)=>{
    const input=livePaintInput(next,{revision:body.revision,resolution:512,format:'pbr8'});
    for(const [id,{file}] of images)input.assets[id]=file;
    const direct=await tryCoveragePreview(next,input);
    if(direct!==null)return direct;
    const {source,surfaceSources}=await preparePaintGeometry(next);
    return livePaint({...input,source,surfaceSources});
  });
}

// CLI receipts identify the actual inserted layers, including duplicate names and seeded slots.
// Older GLB imports left these channels out of secondary source layers.
// Repair only an explicitly selected source layer, never an edited channel.
async function restoreSlotMaps(doc,revision,operation){
  if(doc.revision!==revision)throw revisionError(doc);
  const {name,id}=fields(operation,['op','name','id']);
  if(doc.source.format!=='glb'||typeof name!=='string'||name===doc.source.material||
    !Object.hasOwn(doc.paint.textureSets??{},name))throw Error('请选择已编辑的 GLB 副材质槽');
  const {layers}=doc.paint.textureSets[name];
  const target=layers.find(l=>l.id===id);
  if(target?.kind!=='fill'||!target.maps||target.instanceId)throw Error('请选择独立的源材质贴图层');
  requireUnlocked(layers,target);
  const seeds=await extractSlotMaps(doc,await renderSceneObjects(doc),[name]);
  try{
    const source=seeds?.slots.get(name)?.paint;
    const maps=source?.layer.maps;
    if(!maps||!['color','metallic','roughness','alpha'].some(k=>maps[k]&&maps[k]===target.maps[k]))
      throw Error('无法确认该图层与原始 GLB 贴图匹配');
    const restoredChannels=['normal','ao','emission'].filter(k=>maps[k]&&!target.maps[k]&&
      !target.documentMaps?.[k]&&target.channels?.[k]===undefined);
    if(!restoredChannels.length)return {revision,restoredChannels};
    const saved=commit(doc.id,revision,next=>{
      const layer=next.paint.textureSets[name].layers.find(l=>l.id===id);
      for(const channel of restoredChannels){
        const hash=maps[channel];
        next.paint.assets[hash]??=source.assets[hash];
        layer.maps[channel]=hash;
        layer.channels[channel]=true;
      }
      pinSurfaceInputs(next);
      validate(next);
      installSlotSeeds(next,seeds);
      return next;
    },'补回原始材质贴图');
    return {revision:saved.revision,restoredChannels};
  }finally{if(seeds)await fsp.rm(seeds.folder,{recursive:true,force:true});}
}

// Use the same asset staging and transaction as draw, including fitted labels.
export async function applyStudio(doc,{revision,layers,scene,preview}){
  if(layers.length){
    return drawWithLabels(doc,{revision,operations:layers},preview,scene);
  }
  if(preview||!scene.length)return {revision};
  return runPaintCommands(doc,{revision,operations:scene},{receipt:true});
}

// AEP previews use the same command validators without committing changes.
export async function previewLayerChanges(doc,operations){
  const secondary=operations.some(o=>o.op==='textureSet'&&o.name!==doc.source.material);
  const registered=secondary&&doc.source.format==='glb'?await renderSceneObjects(doc):undefined;
  return applyOperations(structuredClone(doc),operations,registered,{compact:true});
}
export async function runPaintCommands(doc,body,{receipt=false,deferred=false,signal,readOnlyScene=false}={}){
  if(receipt&&Array.isArray(body.operations)&&body.operations.length===1&&body.operations[0]?.op==='restoreSlotMaps')
    return restoreSlotMaps(doc,body.revision,body.operations[0]);
  if(receipt&&Array.isArray(body.operations)&&body.operations.some(o=>o?.op==='fittedText'))
    return drawWithLabels(doc,body);
  const capture=Array.isArray(body.operations)&&body.operations.length<=3&&
    body.operations.find(o=>o?.op==='image'&&o.action==='captureClippedMask');
  if(capture){
    if(body.revision!==doc.revision)throw revisionError(doc);
    const saved=await captureClippedMask(doc,body,capture,signal,{
      fields,applyImageDrafts,imageExportInput,withBakedImageAsset,writePaintAsset,applyOperations,selectionStackInput});
    return receipt?{revision:saved.revision,createdLayers:[]}:saved;
  }
  if(Array.isArray(body.operations)&&body.operations.at(-1)?.action==='saveUVSelection'){
    if(body.revision!==doc.revision)throw revisionError(doc);
    const saved=await saveUVSelection(doc,body,signal,{
      fields,sampleImageSelection,editPaint,imageExportInput,withBakedImageAsset,writePaintAsset,applyOperations});
    return receipt?{revision:saved.revision,createdLayers:[]}:saved;
  }
  const single=Array.isArray(body.operations)&&body.operations.length===1&&body.operations[0];
  if(single?.op==='image'&&single.action==='saveSelection'&&single.nativeStack!==undefined){
    if(body.revision!==doc.revision)throw revisionError(doc);
    if(body.strokeRequestId!==undefined)throw Error('保存选区不支持笔触保存编号');
    const saved=await saveNativeSelection(doc,single,signal,{
      fields,applyImageDrafts,withBakedImageAsset,writePaintAsset,applyOperations,selectionStackInput});
    return receipt?{revision:saved.revision,createdLayers:[]}:saved;
  }
  if(single?.op==='image'&&single.action==='importSvg'&&Array.isArray(single.steps)&&single.steps.some(s=>s?.kind==='text'||s?.kind==='image')){
    if(body.strokeRequestId!==undefined)throw Error('SVG 导入不支持笔触保存编号');
    fields(single,['op','action','documentId','steps','images']);
    const saved=await importSvgAssets(doc,body.revision,single,signal);
    return receipt?{revision:saved.revision,createdLayers:[]}:saved;
  }
  const glb=doc.source.format==='glb';
  const usesScene=body.revision===doc.revision&&Array.isArray(body.operations)&&body.operations.length<=128&&body.operations.some(command=>
    command?.op==='renderVisibility'||glb&&(command?.op==='sourceMaterial'||
      command?.op==='textureSet'&&command.name!==doc.source.material));
  const registered=usesScene?await renderSceneObjects(doc):undefined;
  const seeds=usesScene?await prepareTextureSetMaps(doc,body,registered):undefined;
  const created=receipt?[]:undefined;
  try{
    signal?.throwIfAborted();
    const saved=editPaint(usesScene?read(doc.id):doc,body,registered,seeds,{
      deferred:deferred&&!receipt,created,readOnlyScene:receipt||readOnlyScene
    });
    return receipt?{revision:saved.revision,createdLayers:created}:saved;
  }finally{
    if(seeds)await fsp.rm(seeds.folder,{recursive:true,force:true});
  }
}

export function editPaint(doc,{revision,operations,strokeRequestId},registered,textureSeeds,options={}){
  let receipt;
  if(strokeRequestId!==undefined){
    // A CLI batch uses one receipt for the entire atomic edit. Preserve
    // single-stroke semantics for both existing UI queues.
    if(!Array.isArray(operations)||!operations.length||operations.length>128||
      (operations.length>1&&!operations.every(op=>op?.op==='image'&&op.action==='stroke'&&
        op.documentId===operations[0].documentId&&op.layerId===operations[0].layerId&&op.target===operations[0].target)))
      throw Error('笔触保存编号无效');
    const plan=processStrokeQueue({check:'planReceipt',request:strokeRequestId,operation:strokeHeader(operations[0]?.op==='textureSet'?operations[0].edit:operations[0]),
      expected:revision??null,current:doc.revision,receipts:doc.strokeSaveReceipts??[]},Buffer.from(JSON.stringify(operations)));
    if(plan.action==='replay')return doc;
    if(plan.action==='conflict')throw Object.assign(Error('笔触保存编号已被使用'),{status:409,currentRevision:doc.revision});
    if(plan.action==='stale')throw revisionError(doc);
    receipt=plan.receipt;
  }
  if(doc.revision!==revision)throw revisionError(doc);
  // These Rust commands replace one validated scene field. They never
  // compact paint strokes, repin masks or reorder unrelated layers. This
  // makes a narrow lighting reply safe even with a secondary slot active.
  const scenePatch=!receipt&&Array.isArray(operations)&&operations.length===1&&
    ['environmentPatch','animationPatch'].includes(operations[0]?.op);
  return commitCurrent(doc,revision,(next,checked)=>{
    if(scenePatch){
      if(!checked||!applyCheckedTrackPatch(next.paint,operations[0]))applyProjectRender(next.paint,operations[0]);
      if(operations[0].op==='animationPatch')checkNewSounds(doc.id,doc.paint.animation,next.paint.animation);
      if(!checked)validate(next,{checkPending:false,checkedPatch:operations[0].op});
      return next;
    }
    const edited=applyOperations(next,operations,registered,{compact:true,textureSeeds,created:options.created});
    if(operations.some(o=>o.op==='animation'||o.op==='animationPatch'))
      checkNewSounds(doc.id,doc.paint.animation,edited.paint.animation);
    installSlotSeeds(doc,textureSeeds);
    if(receipt)edited.strokeSaveReceipts=processStrokeQueue({check:'appendReceipt',receipt,receipts:next.strokeSaveReceipts??[]});
    return edited;
  },Array.isArray(operations)?operations.map(o=>({
    op:o?.op,id:o?.id,...(Array.isArray(o?.ids)?{ids:o.ids}:{})
  })):[],undefined,{deferred:Boolean(options.deferred&&!textureSeeds),scenePatch,readOnlyScene:options.readOnlyScene});
}
function paintBinding(doc){
  const model=modelFingerprint(doc),base=bindingFingerprint(doc);
  return model?processPaintFingerprint({kind:'binding',base,model}):base;
}
export function paintBakeFingerprint(doc,binding=paintBinding(doc)){
  // The executable includes the bake implementation and its ICC profiles.
  // The report separately records the compiled material plan and source binding.
  return processPaintFingerprint({kind:'bake',worker:surfaceWorkerFingerprint(),binding,paint:doc.paint});
}
export function materialFingerprint(doc){
  const compiled=compilePaintMaterials(doc.paint);
  return compiledMaterialFingerprint(compiled,materialImageSources(doc.paint.imageDocuments,compiled.bindings));
}
function compiledMaterialFingerprint({materialPlan:output,fillMaterialPlans:fills,bindings},imageDocuments){
  return processPaintFingerprint({kind:'material',output,fills,bindings,imageDocuments:bindings.length?imageDocuments:undefined});
}
const materialAssetPaths=doc=>Object.fromEntries(Object.keys(doc.paint.assets).map(id=>[id,assetPath(doc,id)]));
export function paintInput(doc,binding=paintBinding(doc),glassIndexPass=false){
  const {textureSets,imageDocuments,uvTransfers,...paint}=doc.paint;
  if(uvTransfers)paint.uvTransfers=uvTransfers.filter(item=>item.material===doc.source.material);
  const compiled=compilePaintMaterials(paint),model=modelFingerprint(doc);
  // Substitute only in the bake request. The stored GLB fill remains reversible.
  if(compiled.sourceLayer)paint.layers=paint.layers.map(layer=>layer.id===compiled.sourceLayer.id?
    {...layer,materialId:compiled.sourceLayer.materialId}:layer);
  if(glassIndexPass){
    if(!compiled.materialPlan?.glassIorMap)throw Error('当前材质没有折射率贴图');
    compiled.materialPlan.glassIndexPass=true;
  }
  const sources=materialImageSources(imageDocuments,compiled.bindings);
  return {activeChannels:compiled.activeChannels,fillMaterialPlans:compiled.fillMaterialPlans,materialPlan:compiled.materialPlan,
    materialFingerprint:compiledMaterialFingerprint(compiled,sources),source:doc.source,
    paint:{...paint,...(imageDocuments?{imageDocuments:imageCompositionDocuments(sources)}:{})},
    revision:doc.revision,bindingFingerprint:binding,
    ...(model?{modelFingerprint:model}:{}),assets:materialAssetPaths(doc)};
}
export async function bakeMaterialStack(compose,input,run,{signal,onRasterize,onBake}={}){
  signal?.throwIfAborted();
  atomic(input,compose);
  await run(paintToolsExecutable(),['bake-material-fills',input],{onLine:line=>{
    if(signal?.aborted)return;
    if(line==='material-documents')onRasterize?.();
    if(line==='material-bake')onBake?.();
  }});
}
function liveDraftOperations(doc,operation,operations,imageDocumentId){
  const hasBatch=operations!==undefined;
  if(!operation&&!hasBatch)return [];
  const item=operation?.op==='update'?doc.paint.layers.find(layer=>layer.id===operation.id):null;
  const header=o=>({...strokeHeader(o),kind:o?.kind,hasMarking:!!o?.stroke?.marking});
  processPreviewRequest({check:'drafts',documentId:imageDocumentId,inDocument:imageDocumentId!==undefined,hasBatch,
    operation:operation?{...header(operation),library:operation.library,
      keys:Object.keys(operation.patch||{})}:undefined,
    batch:Array.isArray(operations)&&operations.length<=imageStrokeQueueLimit?operations.map(header):null,
    layer:item?{kind:item.kind,projected:!!item.projector,uv:item.space==='uv'}:null,
    registeredMaterial:operation?.op==='library'&&Object.hasOwn(doc.paint.materials??{},operation.id),
    channels:operation?.op==='base'||operation?.op==='baseChannels'?channels:undefined});
  return hasBatch?operations:[operation];
}
// Keep only the two linear optical bytes from the dedicated native pass.
export function glassIndexPixels(frame,size){
  const stride=frame.length/(size*size);
  if(![6,15].includes(stride))throw Error('折射率贴图尺寸无效');
  const rg=Buffer.allocUnsafe(size*size*2);
  for(let i=3,j=0;i<frame.length;i+=stride){rg[j++]=frame[i];rg[j++]=frame[i+1];}
  return rg;
}
export function livePaintInput(doc,{revision,operation,operations,glassIndexPass=false,animationOpacity,inspectMask,isolatedLayer,pickUv,uvGuide,rawLayer=false,resolution=256,format='legacy'}){
  if(doc.revision!==revision)throw revisionError(doc);
  let animationEdits;
  if(animationOpacity!==undefined){
    if(operation||operations||!Array.isArray(animationOpacity)||!animationOpacity.length||animationOpacity.length>128)
      throw Error('动画图层预览参数无效');
    // Each opacity sample is validated as an ordinary single-layer draft.
    // Stroke batches still require a common layer and target.
    animationEdits=animationOpacity.map(sample=>{
      if(typeof sample?.id!=='string'||!Number.isFinite(sample.opacity)||sample.opacity<0||sample.opacity>1)
        throw Error('动画不透明度无效');
      return liveDraftOperations(doc,{op:'update',id:sample.id,patch:{opacity:sample.opacity}})[0];
    });
  }
  processPreviewRequest({check:'material',format,resolution,rawLayer,hasDrafts:!!(operation||operations||animationEdits),
    inspect:!!inspectMask,isolated:isolatedLayer!==undefined,picking:pickUv!==undefined,pickUv});
  if(pickUv!==undefined){
    return {source:doc.source,bindingFingerprint:paintBinding(doc),pickUv};
  }
  // Keep the stroke queue policy intact. Each projected edit is checked
  // against the saved stack, then applied to one transient document.
  let placement;
  if(!operation&&Array.isArray(operations)&&operations.length>0&&operations.length<=128&&
      operations.every(o=>o?.op==='update'&&o.patch?.projector&&Object.keys(o.patch).length===1)){
    if(new Set(operations.map(o=>o.id)).size!==operations.length)throw Error('贴花图层重复');
    placement=operations.map(o=>liveDraftOperations(doc,o)[0]);
  }else if(operation?.op==='duplicate'&&operation.copyProjector&&!operations){
    liveDraftOperations(doc,{op:'update',id:operation.id,patch:{projector:operation.copyProjector}});
    placement=[{op:'duplicate',id:operation.id,copyProjector:operation.copyProjector}];
  }
  const edits=animationEdits??placement??liveDraftOperations(doc,operation,operations);
  if(resolution===4096&&edits.length)throw Error('4K 实时预览仅接受已保存的工程修订');
  const next=edits.length?applyOperations(structuredClone(doc),edits):doc;
  if(inspectMask&&!next.paint.layers.some(l=>l.id===inspectMask))throw Error('蒙版图层不存在');
  if(isolatedLayer!==undefined&&(inspectMask||!next.paint.layers.some(l=>l.id===isolatedLayer)))throw Error('独显图层无效');
  if(glassIndexPass&&(rawLayer||pickUv||inspectMask||isolatedLayer||resolution>2048))throw Error('折射率贴图请求无效');
  const input=paintInput(next,undefined,glassIndexPass);
  // Opacity samples are already applied to the layers. The material worker does not read the timeline.
  delete input.paint.animation;
  if(rawLayer){
    input.paint.thumbnailBase={color:'#383838',metallic:0,roughness:.5};
    delete input.paint.materialGraph;
    input.materialPlan=null;
    delete input.materialFingerprint;
  }
  return {...input,inspectMask,isolatedLayer,uvGuide:uvGuide===true,liveResolution:resolution,liveFormat:format};
}
function imageSourceDocument(doc,documentId){
  if(!Object.hasOwn(doc.paint.imageDocuments??{},documentId))throw Error('图像文档不存在');
  return doc.paint.imageDocuments[documentId];
}
function applyImageDrafts(doc,documentId,edits){
  const {paint}=doc;
  // The preview request policy restricts edits to the displayed document.
  // Commands may also register temporary sampling and selection assets.
  const image=structuredClone(imageSourceDocument(doc,documentId));
  const draft={...doc,paint:{...paint,assets:{...paint.assets},imageDocuments:{...paint.imageDocuments,[documentId]:image}}};
  for(const edit of edits)applyImageOperation(draft,edit);
  validate(draft);
  return draft;
}
function assembleImageInput(doc,documentId,image,{layers,assets,resolution,editingGrid=false},embeddedLayers=layers){
  const embedded=embeddedDependencies(doc.paint.imageDocuments,embeddedLayers);
  const embeddedAssets=Object.fromEntries(Object.values(embedded).flatMap(source=>source.layers.flatMap(imageLayerAssets)).map(id=>[id,assetPath(doc,id)]));
  const {width,height,frame}=image;
  const dimensions=editingGrid?{}:{width,height,...(frame?{frame}:{})};
  return {
    ...(Object.keys(embedded).length?{embeddedDocuments:imageCompositionDocuments(embedded),embeddedAssets}:{}),
    paint:{imageDocuments:{[documentId]:{...dimensions,colorSpace:imageCompositionSpace(image),layers:imageCompositionLayers(layers)}}},
    assets:Object.fromEntries(assets.map(id=>[id,assetPath(doc,id)])),
    revision:doc.revision,imageDocumentId:documentId,liveResolution:resolution,liveFormat:'rgba'
  };
}
// Only saved documents may request an output-pixel crop. Keep drafts,
// layout tiles and global preview cache keys independent of magnification.
function sampleInput(doc,documentId,image,scope,layerId){
  if(!['merged','below','visibleRaw','belowRaw'].includes(scope))throw Error('取样范围无效');
  const plan=prepareImageSample(image.layers,{kind:'eyedropper',target:layerId,
    below:scope.startsWith('below'),ignoreAdjustments:scope.endsWith('Raw')});
  return assembleImageInput(doc,documentId,image,plan,image.layers);
}

export function imageNativeRegionInput(doc,{revision,documentId,nativeRegion,exactSample,inspectMask,isolatedImageLayer,sampleScope,sampleLayer}){
  const image=imageSourceDocument(doc,documentId);
  if(!Array.isArray(nativeRegion)||nativeRegion.length!==4||!nativeRegion.every(Number.isSafeInteger))
    throw Error('原生预览范围无效');
  const [x,y,w,h]=nativeRegion;
  if(x<0||y<0||w<1||h<1||w>1536||h>1536||x+w>image.width||y+h>image.height)
    throw Error('原生预览范围无效');
  const sample=exactSample===true&&w<=101&&h<=101&&!inspectMask?{imageExactSample:true}:{};
  if(sampleScope){
    if(doc.revision!==revision)throw revisionError(doc);
    return {...sampleInput(doc,documentId,image,sampleScope,sampleLayer),...sample,imageNativeRegion:nativeRegion};
  }
  return {...imageDocumentInput(doc,{revision,documentId,resolution:256,inspectMask,isolatedImageLayer}),...sample,imageNativeRegion:nativeRegion};
}

export function imageDocumentInput(doc,{revision,documentId,sampleScope,sampleLayer,operation,operations,inspectMask,isolatedImageLayer,beforeImageLayer,window,windowOnly=false,movePlane,brushTile,opacityLayer,documentView=false,resolution=256,histogram=false,levelInputs=false,hueSample}){
  if(doc.revision!==revision)throw revisionError(doc);
  if(sampleScope){
    if(!Array.isArray(window)||window.length!==4||!window.every(Number.isSafeInteger)||
      !windowOnly||window.some(n=>n<0)||window.slice(2).some((n,i)=>n<1||n>101||window[i]+n>4096))throw Error('取样区域无效');
    return {...sampleInput(doc,documentId,imageSourceDocument(doc,documentId),sampleScope,sampleLayer),imageWindow:window,imageWindowOnly:true};
  }
  const edits=liveDraftOperations(doc,operation,operations,documentId);
  processPreviewRequest({check:'image',resolution,window,hasWindow:window!==undefined,windowOnly,
    brushTile:brushTile===undefined?undefined:{layerId:brushTile?.layerId,window:brushTile?.window},hasBrushTile:brushTile!==undefined,
    inspect:!!inspectMask,isolated:!!isolatedImageLayer,beforeAdjustment:beforeImageLayer!==undefined,opacity:opacityLayer!==undefined,
    moving:movePlane!==undefined,documentView:!!documentView,histogram,hueSample,hasHueSample:hueSample!==undefined,
    hasEdits:!!edits.length,imageEdits:edits.every(edit=>edit?.op==='image')});
  const next=edits.length?applyImageDrafts(doc,documentId,edits):doc;
  const image=imageSourceDocument(next,documentId);
  const opacityPlan=opacityLayer===undefined?null:imageOpacityPlan(image,opacityLayer,next.paint.assets??{});
  if(opacityLayer!==undefined&&!opacityPlan)throw Error('不透明度交互预览参数无效');
  const {layers,assets,thumbnail,size}=prepareImagePreview(image.layers,{
    inspect:inspectMask||undefined,isolated:isolatedImageLayer||undefined,beforeAdjustment:beforeImageLayer,
    hasBefore:beforeImageLayer!==undefined,movePlane,moving:movePlane!==undefined,resolution,
    // Curves and levels describe the visible board. Do not count stored
    // pixels outside a crop when setting its input endpoints.
    view:documentView||histogram?[image.width,image.height,...documentFrame(image).slice(2)]:undefined
  });
  return {
    ...assembleImageInput(next,documentId,image,{layers,assets,resolution},image.layers),
    ...(thumbnail?{imageThumbnail:true}:{}),...(size?{imageViewSize:size}:{}),
    imageInspectMask:inspectMask,...(histogram?{imageHistogram:true}:{}),
    ...(histogram&&levelInputs===true?{imageLevelInputs:true}:{}),...(hueSample!==undefined?{imageHueSample:hueSample}:{}),
    ...(brushTile?{imageBrushTile:brushTile}:{}),...(window?{imageWindow:window}:{}),...(windowOnly?{imageWindowOnly:true}:{}),
    ...(opacityPlan?{imageOpacityPlanes:opacityPlan.planes}:{})
  };
}
export function imageMoveTilesInput(doc,{revision,documentId,moveTiles}){
  if(doc.revision!==revision)throw revisionError(doc);
  const documents=doc.paint.imageDocuments??{};
  if(!Object.hasOwn(documents,documentId))throw Error('图像文档不存在');
  const image=documents[documentId],{jobs,assets}=prepareImageMoveTiles(image.layers,moveTiles);
  const paths=Object.fromEntries(assets.map(id=>[id,assetPath(doc,id)]));
  const {width,height,frame}=image;
  const document={width,height,...(frame?{frame}:{}),colorSpace:imageCompositionSpace(image)};
  const imageMoveTiles=jobs.map(({window,planes})=>planes.map(({layers,assets})=>({
    revision,imageDocumentId:documentId,liveResolution:256,liveFormat:'rgba',imageWindow:window,imageWindowOnly:true,
    paint:{imageDocuments:{[documentId]:{...document,layers:imageCompositionLayers(layers)}}},
    assets:Object.fromEntries(assets.map(id=>[id,paths[id]]))
  })));
  return {imageDocumentId:documentId,imageMoveTiles,assets:paths,liveResolution:256};
}

export function imageClipboardInput(doc,request){
  const {revision,documentId,layerId,rect,merged=false,cut=false,coverage}=fields(request,['revision','documentId','layerId','rect','merged','cut',...imageSelectionFields]);
  if(!validSelectionGeometry(request,rect,true))throw Error('图像复制选区无效');
  if(doc.revision!==revision)throw revisionError(doc);
  const image=imageSourceDocument(doc,documentId);
  const plan=prepareImageSample(image.layers,{kind:'clipboard',target:layerId,targetSpecified:layerId!==undefined,merged,cut});
  const window=clipboardWindow(image,rect,request.feather);
  const input=assembleImageInput(doc,documentId,image,window?{...plan,editingGrid:false}:plan);
  if(coverage!==undefined)input.assets[coverage]=imageSnapshotPath(doc,coverage,'选区覆盖图',true);
  return {...input,clipboardRegion:{rect,...uvShapePayload(request),...(window?{boardCrop:window.crop}:{}),
    native:Math.max(image.width,image.height)>4096,wide:image.bitDepth===16}};
}
export async function imageExportInput(doc,request,{scratch,signal}={}){
  const {revision,documentId,imageChannel,maskLayerId,pngDepth,comp,...settings}=fields(request,['revision','documentId','outputSpace','outputProfile','proof','exr','imageChannel','maskLayerId','pngDepth','comp']);
  if(maskLayerId!==undefined){
    if(doc.revision!==revision)throw revisionError(doc);
    if([imageChannel,pngDepth,comp].some(value=>value!==undefined)||Object.keys(settings).length)throw Error('蒙版单独导出为灰度 PNG');
    const image=imageSourceDocument(doc,documentId),layer=image.layers.find(item=>item.id===maskLayerId);
    if(!hasImageLayerMask(layer))throw Error('请选择带蒙版的图层');
    const input=assembleImageInput(doc,documentId,image,{layers:[layer],assets:imageLayerAssets(layer),resolution:4096},[]);
    input.paint.imageDocuments[documentId].bitDepth=image.bitDepth??8;
    return {...input,exportDocument:true,imagePng:true,maskLayerId};
  }
  if(pngDepth!==undefined&&(![8,16].includes(pngDepth)||imageChannel!==undefined||Object.keys(settings).length))throw Error('请选择原工作空间 8 或 16 位 PNG');
  const input=imageDocumentInput(doc,{revision,documentId,resolution:4096,
    operation:comp===undefined?undefined:{op:'image',documentId,action:'applyComp',patch:{name:comp}}});
  if(imageChannel!==undefined){
    const index=['r','g','b','a'].indexOf(imageChannel);
    if(index<0||Object.keys(settings).length)throw Error('单通道输出仅支持 R、G、B 或 A 原始灰度值');
    return {...input,exportDocument:true,imagePng:true,imageChannel:index};
  }
  const image=doc.paint.imageDocuments[documentId],{width,height}=image;
  const source=imageCompositionSpace(image);
  if(!Object.keys(settings).length&&(pngDepth??image.bitDepth)===16)
    return {...input,exportDocument:true,imagePng:true,pngDepth:16,
      ...(source!==image.colorSpace&&{exportColorSpace:image.colorSpace})};
  if(settings.outputSpace===undefined&&!settings.exr&&!settings.outputProfile&&source!==image.colorSpace)
    settings.outputSpace=image.colorSpace;
  const profile=settings.outputProfile;
  if(profile&&typeof profile==='object'&&!Array.isArray(profile)){
    settings.outputProfile={...profile,data:typeof profile.data==='string'?profile.data.length:null};
  }
  const options={source,width,height,settings};
  const plan=planDocumentExport(options);
  if(plan.exportExr&&image.bitDepth===16)input.paint.imageDocuments[documentId].bitDepth=16;
  if(!plan.profilePending)return {...input,...plan};
  const file=path.join(scratch,'profile.icc');
  const header=await runAssetIntake(['prepare-icc-upload',file],[profile.data],{signal});
  const resolved=planDocumentExport(options,header);
  resolved.exportProfile.file=file;
  resolved.exportProfile.length=header.length;
  return {...input,...resolved};
}
export function imageLayoutProbeInput(doc,request){
  const {revision,documentId,layerIds,point,resolution=256,allHits,nativePixel,textMasks}=fields(request,['revision','documentId','layerIds','point','resolution','allHits','nativePixel','textMasks']);
  if(doc.revision!==revision)throw revisionError(doc);
  const image=imageSourceDocument(doc,documentId);
  const plan=prepareImageSample(image.layers,{kind:'layout',layerIds,point,hasPoint:point!==undefined,resolution});
  if(textMasks!==undefined){
    if(textMasks!==true||!point||!layerIds?.length)throw Error('文字蒙版取样参数无效');
    // Text boxes already passed the warped geometry hit test in the canvas.
    // Sample masks, including group masks, without testing glyph alpha. A
    // space between letters must still accept a caret. Skip unrelated stacks.
    const byId=new Map(plan.layers.map(layer=>[layer.id,layer])),wanted=new Set();
    for(const id of layerIds){
      const text=byId.get(id);
      if(!text?.text)throw Error('文字图层已变化，请重新选择');
      for(let layer=text;layer&&!wanted.has(layer.id);layer=byId.get(layer.parentId))wanted.add(layer.id);
    }
    const gradient={kind:'linear',start:[0,0],end:[1,0],colors:['#ffffff','#ffffff'],alpha:[1,1]};
    plan.layers=plan.layers.filter(layer=>wanted.has(layer.id)).map(layer=>{
      const {asset,text,styles,blendIf,clipped,...entry}=layer;
      return text?{...entry,kind:'gradient',gradient}:entry;
    });
    plan.assets=plan.layers.flatMap(imageLayerAssets);
  }
  if(allHits===true&&point)plan.probe.allHits=true;
  if(nativePixel===true&&point)plan.probe.nativePixel=true;
  return {...assembleImageInput(doc,documentId,image,plan),imageLayoutProbe:plan.probe};
}
function describePaintAsset(doc,{id,width,height},name){
  const file='paint-'+id+'.png',existing=asset(doc,id),label=String(name||'PNG').trim().slice(0,100)||'PNG';
  const entry={...(existing||{id,file,sha256:id,name:label}),width,height};
  return {entry,existing,label};
}
function ensurePaintAsset(doc,{entry,existing,staging}){
  const installed=publishProjectPreparedAssets(projectDir(doc.id),staging,[[entry.id,entry.file,!!existing]]);
  if(!installed)throw Error('涂装素材路径无效');
}
async function withPaintAssetStage(doc,consume){
  const stage=await fsp.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
  try{return await consume(stage);}
  finally{await fsp.rm(stage,{recursive:true,force:true});}
}

function stagedPaintAsset(doc,stage,asset,name){
  return {...describePaintAsset(doc,asset,name),staging:path.basename(stage)};
}

function withBakedImageAsset(doc,input,name,signal,consume){
  return withPaintAssetStage(doc,async stage=>{
    const bytes=await livePaint({...input,imagePng:true},{signal,assetStage:stage});
    signal?.throwIfAborted();
    const png=stagedPaintAsset(doc,stage,JSON.parse(bytes),name);
    if(input.pngDepth===16){
      // Older native builds ignore the precision flag. Do not commit an
      // accidental 8-bit reduction or mismatched asset to the project.
      const file=await fsp.open(path.join(stage,'prepared',png.entry.file),'r');
      try{
        const {buffer,bytesRead}=await file.read(Buffer.alloc(26),0,26,0);
        if(bytesRead!==26||buffer[24]!==16)throw Error('当前原生组件未保留 16 位精度，请更新后重试');
        if(input.maskLayerId&&buffer[25]!==0)throw Error('当前原生组件未输出灰度蒙版，请更新后重试');
      }finally{await file.close();}
    }
    return consume(png);
  });
}

export function imageSnapshotPath(doc,id,label,grayscale=false){
  const folder=projectDir(doc.id),status=checkProjectPngSnapshot(folder,id,grayscale);
  if(!status||status==='invalidId')throw Error(label+'无效');
  if(status==='missing')throw Error(label+'已失效，请重新取样');
  if(status!=='ready')throw Error(label+'格式无效，请重新取样');
  return path.join(folder,'assets','paint-'+id+'.png');
}
function registerImageSnapshot(doc,id,label,grayscale=false){
  if(asset(doc,id)&&!grayscale)return;
  imageSnapshotPath(doc,id,label,grayscale);
  doc.paint.assets[id]??={id,file:'paint-'+id+'.png',sha256:id,name:label,width:4096,height:4096,
    ...(grayscale?{purpose:'selection'}:{})};
}
function writePaintAsset(doc,revision,png,summary,update){
  const {entry}=png;
  const document=commit(doc.id,revision,p=>{
    p.paint.assets[entry.id]=entry;
    update(p);
    ensurePaintAsset(doc,png);
    return p;
  },summary);
  return {document,asset:entry};
}
export async function captureImageCloneSource(doc,request,{signal}={}){
  const {revision,documentId,layerId,mode}=fields(request,['revision','documentId','layerId','mode']);
  if(doc.revision!==revision)throw revisionError(doc);
  const image=imageSourceDocument(doc,documentId);
  const plan=prepareImageSample(image.layers,{kind:'clone',target:layerId,mode});
  const input=assembleImageInput(doc,documentId,image,plan);
  return withBakedImageAsset(doc,input,'像素取样',signal,png=>{
    const latest=read(doc.id);
    if(latest.revision!==revision)throw revisionError(latest);
    ensurePaintAsset(doc,png);
    return {asset:png.entry.id};
  });
}
export function imageEdgeViewInput(doc,request){
  const {revision,documentId,layerId,view,selection}=fields(request,['revision','documentId','layerId','view','selection']);
  if(doc.revision!==revision)throw revisionError(doc);
  const image=imageSourceDocument(doc,documentId);
  const plan=prepareImageSelection(image.layers,'edgeView',layerId,view);
  const selectionAssets={};
  if(selection){
    fields(selection,['rect',...imageSelectionFields]);
    if(!validSelectionGeometry(selection,selection.rect,true))throw Error('当前选区无效');
    if(selection.coverage)selectionAssets[selection.coverage]=imageSnapshotPath(doc,selection.coverage,'选区覆盖图',true);
  }
  if(plan.direct){
    return {imageDocumentId:documentId,assets:selectionAssets,
      selectionPreview:{view,selection,frame:documentFrame(image),width:image.width,height:image.height}};
  }
  const input=assembleImageInput(doc,documentId,image,plan);
  Object.assign(input.assets,selectionAssets);
  return {...input,imageEdgeView:{view,selection}};
}
// A translated selection is a frozen bitmap, not a reference to the
// currently active layer. Validate it as a single disposable layer using
// the same Rust commands as a real document, without copying the board.
function selectionSampleLayers(doc,image,request){
  if(request.nativeMask===undefined)return image.layers;
  const {documentId,layerId,source,operation,nativeMask}=request;
  fields(nativeMask,['maskRaster','maskTransform']);
  const id=nativeMask.maskRaster?.asset;
  if(source!=='mask'||operation!=='replace'||layerId!=='nativeSelection'||request.previous!==undefined||
    (Math.max(image.width,image.height)<=4096&&image.bitDepth!==16)||typeof id!=='string'||!Object.hasOwn(doc.paint.assets,id))
    throw Error('高精度选区来源无效');
  const draft={layers:[],imageDocuments:{},assets:{[id]:doc.paint.assets[id]}};
  imageDocumentOperation(draft,{op:'image',documentId,action:'create',patch:{name:'选区',width:image.width,height:image.height}});
  imageDocumentOperation(draft,{op:'image',documentId,action:'addLayer',layerId,kind:'pixel',
    patch:{name:'选区',maskEnabled:true,maskBase:0,...nativeMask}});
  validateImageDocuments(draft,{checkStroke:validatePaintStroke,checkedUVTransform:validateSelectionTransform});
  return draft.imageDocuments[documentId].layers;
}
// Synthetic mask layers exist only for this request. Validate placement,
// channel and asset membership exactly like a real, editable mask.
function selectionStackInput(doc,documentId,nativeStack,{snapshot=false}={}){
  const image=imageSourceDocument(doc,documentId);
  const single=Math.max(image.width,image.height)<=4096;
  if(!Array.isArray(nativeStack)||nativeStack.length<1||nativeStack.length>imageLayerLimit||
    single&&(!snapshot||image.bitDepth!==16||nativeStack.length!==1||nativeStack[0]?.invert!==false||
      nativeStack[0].offset!==undefined))throw Error('高精度选区组合无效');
  const draft={layers:[],imageDocuments:{},assets:{}};
  imageDocumentOperation(draft,{op:'image',documentId,action:'create',patch:{name:'选区',width:image.width,height:image.height}});
  const operations=nativeStack.map((item,index)=>{
    const {operation,invert,mask,offset}=fields(item,['operation','invert','mask','offset']);
    if(offset!==undefined&&(!Array.isArray(offset)||offset.length!==2||
      offset.some(v=>!Number.isInteger(v)||Math.abs(v)>8192)))throw Error('原像素偏移量无效');
    fields(mask,['maskEnabled','maskBase','maskRaster','maskTransform']);
    if(!(index===0?operation==='replace':['add','subtract','intersect'].includes(operation))||
      typeof invert!=='boolean'||mask.maskEnabled!==true||!asset(doc,mask.maskRaster?.asset))throw Error('高精度选区来源无效');
    const id=mask.maskRaster.asset;
    draft.assets[id]=doc.paint.assets[id];
    imageDocumentOperation(draft,{op:'image',documentId,action:'addLayer',layerId:'source'+index,kind:'pixel',
      patch:{name:'选区',...mask}});
    return {operation,invert,offset};
  });
  validateImageDocuments(draft,{checkStroke:validatePaintStroke,checkedUVTransform:validateSelectionTransform});
  const lookup=new Map(draft.imageDocuments[documentId].layers.map(l=>[l.id,l]));
  const layers=operations.map((_,i)=>lookup.get('source'+i));
  const input=assembleImageInput(doc,documentId,image,{layers,assets:Object.keys(draft.assets),resolution:4096},[]);
  // A 16-bit board on the regular editing grid only needs the original
  // single mask. The 8K combiner samples a different grid.
  return single?{input}:{input,stack:{nativeMaskOps:operations}};
}
export async function sampleImageSelection(doc,request,{signal}={}){
  if(request?.nativeMask===undefined&&request?.nativeStack===undefined)validateSelectionSample(request);
  else{
    const {nativeMask,nativeStack,...sample}=request;
    validateSelectionSample(sample);
  }
  const {revision,documentId,layerId,source,point,tolerance,contiguous,operation,previous,pixels,candidate,transform,path:curve,feather,edge}=request;
  const pen=source==='path';
  if(doc.revision!==revision)throw revisionError(doc);
  const image=imageSourceDocument(doc,documentId);
  const sources=selectionSampleLayers(doc,image,request);
  const moving=request.nativeStack!==undefined&&source==='mask'&&layerId==='nativeSelection'&&operation==='replace';
  const sampling=moving?{layers:[]}:edge?.layerId===undefined?prepareImageSelection(sources,source,layerId):
    prepareImageSelection(sources,'edge',edge.layerId);
  const {layers,base,ancestors,maskId}=sampling;
  let combined;
  if(request.nativeStack!==undefined){
    if(request.nativeMask!==undefined||!['alpha','mask'].includes(source)||!previous?.coverage||
      !Array.isArray(request.nativeStack)||(moving?!request.nativeStack.at(-1)?.offset:
        request.nativeStack.length<2||request.nativeStack.at(-1)?.operation!==operation))
      throw Error('高精度选区组合无效');
    combined=selectionStackInput(doc,documentId,request.nativeStack);
  }
  const input=combined?.input??assembleImageInput(doc,documentId,image,sampling,[...layers,...(base??[]),...(ancestors??[])]);
  for(const shape of [previous,candidate])if(shape!==undefined){
    if(shape.coverage)input.assets[shape.coverage]=imageSnapshotPath(doc,shape.coverage,'选区覆盖图',true);
  }
  const imageSelectionSample=combined?.stack??{strokes:request.strokes,source,point,tolerance,contiguous,operation,previous,pixels,candidate,transform,edge,
    ...(pen?{path:curve,feather}:{}),...(maskId?{maskId}:{}),
    ...(ancestors?{alphaInput:{base:base&&imageCompositionLayers(base),ancestors:imageCompositionLayers(ancestors)}}:{})};
  return withPaintAssetStage(doc,async stage=>{
    const result=await livePaint({...input,imageSelectionSample},{signal,assetStage:stage});
    signal?.throwIfAborted();
    const latest=read(doc.id);
    if(latest.revision!==revision)throw revisionError(latest);
    const selection=JSON.parse(result);
    if(!selection)return null;
    const {asset,...outline}=selection;
    const png=stagedPaintAsset(latest,stage,asset,'选区覆盖图');
    ensurePaintAsset(latest,png);
    return {...outline,coverage:png.entry.id};
  });
}
export async function bakeImageLayers(doc,request,{signal}={}){
  const {revision,documentId,action,layerIds,newLayerId}=fields(request,['revision','documentId','action','layerIds','newLayerId']);
  if(doc.revision!==revision)throw revisionError(doc);
  const image=imageSourceDocument(doc,documentId);
  const plan=planImageCombine(image.layers,action,layerIds,{persist:true,bakeInputs:true,newId:newLayerId,image,sourceAssets:doc.paint.assets});
  // Use the complete editing grid, including any content beyond the crop.
  const board=plan.maskGrid?{...image,width:plan.maskGrid,height:plan.maskGrid,frame:[0,0,4096,4096]}:image;
  const input=assembleImageInput(doc,documentId,board,{layers:plan.render,assets:plan.assets,resolution:4096,editingGrid:!plan.maskGrid});
  if(plan.maskGrid)input.pngDepth=16;
  return withBakedImageAsset(doc,input,plan.name+' · 像素',signal,png=>
    writePaintAsset(doc,revision,png,imageCombineLabels[action],next=>{
      const target=next.paint.imageDocuments[documentId];
      target.layers=applyImageCombine(target.layers,plan,png.entry.id);
      validate(next);
    }).document);
}
export async function meshMapOperation(doc,request,operation,signal,highModel,projection){
  const {textureSet,...options}=request;
  return withSlotAssets(doc,request,(view,write)=>runMeshMap(view,options,operation,signal,highModel,write,projection));
}
async function runMeshMap(doc,request,operation,signal,highModel,write,projection){
  const {replaceImage,...params}=request;
  const plan=planMeshMapOperation(operation,params),{revision}=request;
  if(replaceImage!==undefined&&(operation!=='mesh-bake'||!plan.only||plan.only==='all'||!asset(doc,replaceImage)))
    throw Error('请指定一张重烘焙的贴图和有效的替换来源');
  const config={plan};
  let target;
  if(plan.kind==='mesh-mask'){
    if(!asset(doc,plan.image))throw Error('请选择有效的网格贴图与取样方式');
    target=doc.paint.layers.find(layer=>layer.id===plan.layerId);
    if(!target)throw Error('请选择材质图层或文件夹');
    requireUnlocked(doc.paint.layers,target);
    config.imageFile=assetPath(doc,plan.image);
  }else{
    if(doc.revision!==revision)throw revisionError(doc);
    const {source}=await prepareModelGeometry(doc,{signal});
    config.source=source;
    if(plan.kind==='mesh-normal')Object.assign(config,{...projection,highModel,steps:doc.modeling?.steps??[]});
  }
  const folder=projectDir(doc.id),scratch=await fsp.mkdtemp(path.join(folder,'.mesh-bake-'));
  try{
    await fsp.writeFile(path.join(scratch,'input.json'),JSON.stringify(config));
    let prepared;
    try{
      const {stdout}=await renderTextFile(paintToolsExecutable(),['prepare-mesh-operation',scratch,'--owned'],{windowsHide:true,signal});
      prepared=JSON.parse(stdout);
    }catch(error){
      if(signal?.aborted)throw error;
      throw Error(error.stderr?.trim().split(/\r?\n/).at(-1)||error.message);
    }
    const {assets,coverage}=prepared;
    const projectionMap=coverage&&projection?.corrections
      ?'data:image/png;base64,'+(await fsp.readFile(path.join(scratch,'projection.png'))).toString('base64'):null;
    const pictures=Object.fromEntries(Object.entries(assets).map(([key,map])=>[key,describePaintAsset(doc,map,map.name)]));
    const unique=[...new Map(Object.values(pictures).map(png=>[png.entry.id,png])).values()];
    signal?.throwIfAborted();
    const updated=commit(doc.id,revision,next=>{
      for(const {entry} of unique)next.paint.assets[entry.id]=entry;
      if(plan.kind==='mesh-normal'&&plan.createLayer)write(next,view=>{
        applyOperations(view,[{op:'add',kind:'fill',patch:{name:'高模法线',channels:Object.fromEntries(channels.map(k=>[k,k==='normal'])),maps:{normal:pictures.normal.entry.id}}}]);
        validate(view);
      });
      if(replaceImage)write(next,view=>{
        const replacement=pictures[plan.only].entry.id;
        for(const layer of view.paint.layers){
          const patch={};
          if(layer.mask===replaceImage)patch.mask=replacement;
          if(Object.values(layer.maps||{}).includes(replaceImage))
            patch.maps=Object.fromEntries(Object.entries(layer.maps).map(([k,id])=>[k,id===replaceImage?replacement:id]));
          if(layer.maskEffects?.some(e=>e.asset===replaceImage))
            patch.maskEffects=layer.maskEffects.map(e=>e.asset===replaceImage?{...e,asset:replacement}:e);
          if(Object.keys(patch).length){
            requireUnlocked(view.paint.layers,layer);
            applyOperations(view,[{op:'update',id:layer.id,patch}],undefined,{root:next});
          }
        }
        validate(view);
      });
      if(target)write(next,view=>Object.assign(view.paint.layers.find(layer=>layer.id===target.id),{mask:pictures.mask.entry.id,maskEnabled:true}));
      if(!publishProjectPreparedAssets(folder,path.basename(scratch),unique.map(({entry,existing})=>[entry.id,entry.file,!!existing])))
        throw Error('无法安装网格贴图');
      return next;
    },plan.kind==='mesh-normal'?'烘焙高模切线法线':target?'从网格贴图提取蒙版':'烘焙网格贴图');
    return {revision:updated.revision,...(coverage?{coverage}:{}),...(projectionMap?{projectionMap}:{}),maps:Object.fromEntries(Object.entries(pictures).map(([key,png])=>[key,png.entry.id]))};
  }finally{await fsp.rm(scratch,{recursive:true,force:true});}
}

const layeredTypes=new Map([['psd','image/vnd.adobe.photoshop'],['ora','image/openraster']]);
function layeredType(format){
  const type=layeredTypes.get(format);
  if(!type)throw Error('请选择 PSD 或 OpenRaster 格式');
  return type;
}
export async function importLayeredImage(id,{revision,name,format,composite=false},scratch,{signal}={}){
  layeredType(format);
  if(typeof composite!=='boolean')throw Error('请指定是否打开合成副本');
  const before=read(id);
  if(before.revision!==revision)throw revisionError(before);
  const working=before.paint.workingColorSpace||'srgb';
  const {compositeOption}=await runAssetIntake([composite?'layers-composite':'layers-read',scratch,format,working],undefined,{signal});
  if(compositeOption)return {compositeOption};
  const {stack,assets,warnings}=JSON.parse(await fsp.readFile(path.join(scratch,'result.json'),'utf8'));
  const documentId=crypto.randomUUID();
  const label=typeof name==='string'?name.split(/[\\/]/).at(-1).replace(/\.(?:psd|ora)$/i,'').trim():'';
  const title=composite?(label||'图像')+'（合成副本）':(label||'分层图像');
  const plan=layeredImagePlan({stack,assets,documentId,name:title,working,makeId:crypto.randomUUID});
  // Distinct layers can reference identical pixels. Publish their PNG once,
  // after every operation has passed validation in one undoable transaction.
  const files=new Map();
  const register=layer=>{
    if(layer.mask){
      const meta=assets[layer.mask.file];
      if(!files.has(meta.id)){
        const info=describePaintAsset(before,meta,layer.name+' 蒙版');
        if(!info.existing)info.entry.purpose='selection';
        files.set(meta.id,info);
      }
    }
    if(layer.children)return layer.children.forEach(register);
    const meta=assets[layer.file];
    if(!files.has(meta.id))files.set(meta.id,describePaintAsset(before,meta,layer.name));
  };
  stack.layers.forEach(register);
  signal?.throwIfAborted();
  const document=commit(id,revision,next=>{
    const install=[];
    for(const {entry,existing} of files.values()){
      next.paint.assets[entry.id]=entry;
      install.push([entry.id,entry.file,!!existing]);
    }
    for(let i=0;i<plan.ops.length;i+=128)applyOperations(next,plan.ops.slice(i,i+128));
    validate(next);
    if(install.length&&!publishProjectPreparedAssets(projectDir(id),path.basename(scratch),install))
      throw Error('无法安装分层图像');
    return next;
  },composite?'打开合成副本':'导入分层图像');
  return {document,documentId,layerId:plan.layerId,composite,warnings:[...new Set([...warnings,...plan.warnings])]};
}

export async function exportLayeredImage(doc,{documentId,format,colorSpace='srgb',keepPlaced=false},{scratch,signal}){
  const type=layeredType(format),image=imageSourceDocument(doc,documentId);
  if(image.colorSpace==='linear')throw Error('数据贴图请使用 PNG 或 OpenEXR 导出');
  if(!['srgb','document'].includes(colorSpace))throw Error('请选择 sRGB 或保留画板颜色空间');
  if(typeof keepPlaced!=='boolean')throw Error('请指定是否保留画板外的图层像素');
  const target=colorSpace==='document'?(image.colorSpace??'srgb'):'srgb';
  const layers=image.layers;
  // Unlike a preview, layered copies must also retain invisible source layers.
  const input=assembleImageInput(doc,documentId,image,{layers,assets:layers.flatMap(imageLayerAssets),resolution:4096});
  input.paint.imageDocuments[documentId].bitDepth=image.bitDepth??8;
  Object.assign(input.assets,input.embeddedAssets);
  delete input.embeddedAssets;
  const args=['layers-write',scratch,format];
  if(target!=='srgb'||keepPlaced)args.push(target);
  if(keepPlaced)args.push('--keep-placed');
  const {keptPlaced}=await runAssetIntake(args,[JSON.stringify(input)],{signal});
  if(keepPlaced&&(!Number.isSafeInteger(keptPlaced)||keptPlaced<1||keptPlaced>layers.length))
    throw Error('无法核对保留的原尺寸图层，请更新工作台后重试');
  return {type,liveResolution:Math.max(image.width,image.height),layeredSpace:target,keptPlaced};
}

async function runAssetIntake(args,input,{signal,maxBuffer=64*1024}={}){
  signal?.throwIfAborted();
  const task=renderTextFile(paintToolsExecutable(),args,{windowsHide:true,timeout:90000,maxBuffer,signal});
  // On abort execFile can reject before the child has closed its output.
  // Wait for close so the staging directory is removable on Windows too.
  const closed=new Promise(resolve=>task.child.once('close',resolve));
  const writing=input===undefined?Promise.resolve():pipeline(Readable.from(input),task.child.stdin);
  const [result,sent]=await Promise.allSettled([task,writing,closed]);
  signal?.throwIfAborted();
  if(result.status==='rejected'){
    const error=result.reason,reason=error.stderr?.trim().split(/\r?\n/).at(-1)||error.message;
    throw Error(reason&&/^(?:ICC |[\u4e00-\u9fff])/.test(reason)?reason:'素材处理失败',{cause:error});
  }
  if(sent.status==='rejected')throw Error('无法提交素材',{cause:sent.reason});
  return JSON.parse(result.value.stdout);
}

function relinkPaintMaps(doc,ids,uploaded){
  const {updates,direct}=replacementPlan(doc,ids,uploaded);
  for(const {owner,field,next} of direct)owner[field]=next;
  for(const [name,edits] of updates){
    const view=name===doc.source.material?doc:scopedTextureSet(doc,name);
    const operations=[...edits.values()];
    for(let i=0;i<operations.length;i+=128)
      applyOperations(view,operations.slice(i,i+128),undefined,{root:doc});
    writeSlot(doc,view);
  }
  validate(doc);
}

export async function importPaintMaps(id,revision,files,scratch,stroke=null){
  const before=read(id);
  if(before.revision!==revision)throw revisionError(before);
  const manifest=path.join(scratch,'maps.json');
  // Resolve user-confirmed filenames before decoding any image. Do not
  // allow a duplicate, an out-of-order sequence or a hidden 101st tile.
  if(stroke?.tiles!=null){
    const layout=textureLayout(before,stroke.slot);
    const numbers=tileFiles(files);
    if(stroke.tiles!==numbers.join(','))throw Error('瓦片导入编号不匹配');
    if(new Set([...layout.tiles.map(t=>t.number),...numbers]).size>100)throw Error('最多 100 个瓦片');
  }
  if(stroke?.edits)files=tileUploads(textureLayout(before,stroke.slot),stroke.edits,files);
  await fsp.writeFile(manifest,JSON.stringify({files,existing:before.paint.assets}),{flag:'wx'});
  const {uploaded,entries,install,changed}=await runAssetIntake(['prepare-material-maps',manifest,'--owned']);
  const current=read(id);
  if(current.revision!==revision)throw revisionError(current);
  const publish=()=>{
    if(!publishProjectPreparedAssets(projectDir(id),path.basename(scratch),install))
      throw Error('无法安装材质贴图');
  };
  if(!changed&&!stroke){
    publish();
    return {document:current,uploaded};
  }
  const saved=commit(id,revision,next=>{
    for(const entry of entries)next.paint.assets[entry.id]=entry;
    // Install every affected tile in one revision, including reused asset IDs.
    if(stroke?.relinks){
      relinkPaintMaps(next,stroke.relinks,uploaded);
    }else if(stroke){
      const {slot,channel}=stroke;
      if(!slot||!paintChannels.includes(channel))
        throw Error('无效的 UDIM 绘制目标');
      const layout=textureLayout(next,slot);
      if(stroke.edits){
        const updated=commitTileEdits(layout,stroke.edits,uploaded,id=>asset(next,id));
        applyProjectRender(next.paint,{op:'textureLayout',layout:{...next.paint.textureLayout,[slot]:updated}});
      }else{
        // Imported source images retain their own dimensions. Direct brush
        // outputs still have to match the size of the destination exactly.
        const numbers=tileFiles(uploaded);
        if(stroke.tiles!=null&&stroke.tiles!==numbers.join(','))throw Error('瓦片导入编号不匹配');
        const patches=uploaded.map(({id},i)=>{
          const map=asset(next,id);
          const size=tileSize(layout,numbers[i]);
          if(!map||stroke.tiles==null&&(map.width!==size||map.height!==size))throw Error('瓦片与纹理集尺寸不符');
          return {number:numbers[i],asset:id};
        });
        applyProjectRender(next.paint,{op:'textureLayout',layout:{
          ...next.paint.textureLayout,[slot]:patchTiles(layout,channel,patches)
        }});
      }
    }
    publish();
    return next;
  },stroke?.relinks?'批量替换材质贴图':stroke?.tiles?'导入 UDIM 贴图':stroke?'三维绘制 UDIM':'导入材质贴图');
  return {document:saved,uploaded};
}
function withUploadedPhoto(doc,options,data,profileData,consume){
  return withPaintAssetStage(doc,async stage=>{
    const entry={...options,source:path.join(stage,'source'),destination:path.join(stage,'picture.png')};
    const upload=[data];
    if(profileData!==undefined){
      entry.profileFile=path.join(stage,'source.icc');
      upload.push(profileData);
    }
    const manifest=path.join(stage,'maps.json');
    await fsp.writeFile(manifest,JSON.stringify([entry]),{flag:'wx'});
    const photos=await runAssetIntake(['prepare-document-photo',manifest,String(Buffer.byteLength(data))],upload);
    if(!Array.isArray(photos)||photos.length!==1)throw Error('图片转换结果不完整');
    return consume(photos[0],stage);
  });
}
export async function openDocumentPhoto(doc,request,binary){
  const {revision,name,data,inputFormat,openWorkingSpace,sourceSpace,sourceProfile:profileData}=fields(request,['revision','name','data','inputFormat','openWorkingSpace','sourceSpace','sourceProfile']);
  if(doc.revision!==revision)throw revisionError(doc);
  const working=doc.paint.workingColorSpace;
  if(working&&openWorkingSpace!==undefined&&!['auto','linear',working].includes(openWorkingSpace))
    throw Error('请将图片导入工程工作色彩空间');
  const target=working&&openWorkingSpace!=='linear'?working:openWorkingSpace;
  const options=planFileUpload({operation:'photoOptions',open:true,inputFormat:inputFormat??null,
    hasName:typeof name==='string',hasData:!!binary||typeof data==='string',
    source:{working:target,space:sourceSpace,
      profileLength:binary?.profileBytes?Math.ceil(binary.profileBytes/3)*4:
        profileData===undefined?undefined:typeof profileData==='string'?profileData.length:null}});
  const entry={name:options.fileName,openWorkingSpace:target,sourceSpace};
  if(binary){
    const {stage,chunks,signal,imageBytes,profileBytes}=binary;
    const manifest=path.join(stage,'maps.json');
    const config={...entry,source:path.join(stage,'source.png'),destination:path.join(stage,'picture.png'),
      profileFile:profileBytes?path.join(stage,'source.icc'):undefined};
    await fsp.writeFile(manifest,JSON.stringify([config]),{flag:'wx'});
    const [photo]=await runAssetIntake(['prepare-binary-photo',manifest,String(imageBytes)],chunks,{signal});
    signal?.throwIfAborted();
    return createPhotoDocument(read(doc.id),revision,name,photo,stage);
  }
  return withUploadedPhoto(doc,entry,data,profileData,
    (photo,stage)=>createPhotoDocument(doc,revision,name,photo,stage));
}

async function withRenderPhoto(doc,job,folder,target,{previous,place,passes=[],picks=[],signal},consume){
  signal?.throwIfAborted();
  const jobId=job.id;
  // Only use the registered PNG of this project's completed job, never a client path.
  const relative=['path-tracing/render.png','external-render/render.png','delivery/frame/render.png']
    .find(file=>job.renderUrl==='/api/projects/'+doc.id+'/jobs/'+jobId+'/files/'+file);
  if(!relative)throw Error('当前任务没有可用的渲染图');
  const source=path.join(folder,relative),name='渲染 r'+job.revision+'.png';
  if(path.relative(await fsp.realpath(projectDir(doc.id)),await fsp.realpath(source))!==path.join('jobs',jobId,relative))
    throw Error('渲染图路径无效');
  return withPaintAssetStage(doc,async stage=>{
    const renderLayoutOnly=!passes.includes('beauty');
    const entry={name,source,destination:path.join(stage,'picture.png'),renderLayoutOnly,
      openWorkingSpace:target?imageCompositionSpace(target):doc.paint.workingColorSpace||'auto',
      renderAspect:previous?[previous.width,previous.height]:undefined,
      renderFrame:target&&place?[...documentFrame(target),target.width,target.height]:undefined};
    const manifest=path.join(stage,'maps.json');
    await fsp.writeFile(manifest,JSON.stringify([entry]),{flag:'wx'});
    const [photo]=await runAssetIntake(['prepare-render-photo',manifest],undefined,{signal});
    const channels=new Map(renderLayoutOnly?[]:[['beauty',photo]]);
    const extras=passes.filter(pass=>pass!=='beauty'&&!pass.startsWith('pick-'));
    if(extras.length||picks.length){
      const exr=path.join(folder,'path-tracing','render.exr');
      if(!hasDrawingPasses(job)||job.outputUrl!=='/api/projects/'+doc.id+'/jobs/'+jobId+'/files/path-tracing/render.exr'||
        path.relative(await fsp.realpath(projectDir(doc.id)),await fsp.realpath(exr))!==path.join('jobs',jobId,'path-tracing','render.exr'))
        throw Error('多层 EXR 来源无效');
      for(let at=0;at<Math.max(1,picks.length);at+=renderPickLimit){
        signal?.throwIfAborted();
        const config=path.join(stage,'passes-'+at+'.json');
        await fsp.writeFile(config,JSON.stringify({source:exr,sha256:job.outputSha256,bits:job.paintSettings.bitDepth,
          size:[photo.width,photo.height],passes:at===0?extras:[],picks:picks.slice(at,at+renderPickLimit)}),{flag:'wx'});
        // A full batch can contain 64 long UTF-8 names with JSON escaping.
        const assets=await runAssetIntake(['prepare-render-passes',config],undefined,{signal,maxBuffer:512*1024});
        for(const asset of assets){
          const pass=asset.selection?'pick-'+(at+Number(asset.pass.slice(5))):asset.pass;
          channels.set(pass,asset);
        }
      }
    }
    signal?.throwIfAborted();
    return consume(photo,stage,name,channels);
  });
}

function markLinked(doc,documentId,layerId,job,pass,pick){
  const layer=imageSourceDocument(doc,documentId).layers.find(item=>item.id===layerId);
  layer.renderLink={jobId:job.id,revision:job.revision,...(pick?{pick:{kind:pick.kind,name:pick.name}}:pass&&pass!=='beauty'?{pass}:{})};
}

// A single completed frame is one undo step, even if copied across boards.
// Decode once per working space. Keep all staged files until the revision check.
export async function refreshLinkedDrawings(doc,job,folder,signal){
  if(!followsSingleFrame(doc,job))return;
  const groups=new Map(),auxiliary=[];
  let skipped=0,missing=0;
  for(const [documentId,image] of Object.entries(doc.paint.imageDocuments??{})){
    // Never move the camera underneath an old tint when a matte cannot follow.
    const linked=image.layers.filter(layer=>layer.renderLink);
    if(linked.some(l=>l.renderLink.pick)){
      if(!hasDrawingPasses(job)){missing+=linked.length;continue;}
      if(linked.some(l=>!canReplaceFrame(l)||layerLockOwner(image.layers,l))){skipped+=linked.length;continue;}
    }
    for(const layer of linked){
      if(layer.renderLink.jobId===job.id)continue;
      if(!canReplaceFrame(layer)||layerLockOwner(image.layers,layer)){skipped++;continue;}
      if(layer.renderLink.pass&&!hasDrawingPasses(job)){missing++;continue;}
      if(layer.renderLink.pass||layer.renderLink.pick){auxiliary.push({documentId,layer});continue;}
      const space=imageCompositionSpace(image);
      if(!groups.has(space))groups.set(space,{image,targets:[]});
      groups.get(space).targets.push({documentId,layer});
    }
  }
  // Geometry planes are the same in every working space. Piggyback on a
  // beauty intake rather than processing render.png for each data layer.
  if(auxiliary.length){
    const group=groups.values().next().value;
    if(group)group.targets.push(...auxiliary);
    else groups.set('data',{image:doc.paint.imageDocuments[auxiliary[0].documentId],targets:auxiliary});
  }
  if(!groups.size)return missing?'本次没有多层 EXR，保留原通道':skipped?'关联底图已锁定':undefined;
  if(read(doc.id).revision!==job.revision)return '工程已修改，保留原底图';
  const pending=groups.values(),operations=[],prepared=new Map();
  function next(){
    signal.throwIfAborted();
    const group=pending.next().value;
    if(group){
      const plan=linkedPassPlan(group.targets);
      return withRenderPhoto(doc,job,folder,group.image,{...plan,signal},(photo,stage,name,channels)=>{
        for(const {documentId,layer,pass} of group.targets){
          const png=stagedPaintAsset(doc,stage,channels.get(pass),layer.renderLink.pick?layer.name:pass==='beauty'?name:drawingPasses[pass]);
          const old=doc.paint.assets[layer.asset];
          if(old.width*photo.height!==old.height*photo.width){skipped++;continue;}
          if(layer.asset===png.entry.id)continue;
          prepared.set(png.entry.id,png);
          operations.push({op:'image',action:'updateLayer',documentId,layerId:layer.id,patch:{asset:png.entry.id}});
        }
        return next();
      });
    }
    if(operations.length)commit(doc.id,job.revision,current=>{
      for(const {entry} of prepared.values())current.paint.assets[entry.id]=entry;
      for(let i=0;i<operations.length;i+=128)applyOperations(current,operations.slice(i,i+128));
      for(const op of operations){
        const old=imageSourceDocument(doc,op.documentId).layers.find(l=>l.id===op.layerId);
        markLinked(current,op.documentId,op.layerId,job,old.renderLink.pass,old.renderLink.pick);
      }
      for(const png of prepared.values())ensurePaintAsset(doc,png);
      return current;
    },'更新关联渲染底图');
    return (operations.length?'已更新 '+operations.length+' 张底图':'底图未变')+
      (skipped?'，跳过 '+skipped+' 张锁定或比例不符的底图':'')+(missing?'，保留 '+missing+' 张缺失通道':'');
  }
  return next();
}

export async function openRenderedFrame(doc,request,job,folder,signal){
  const {revision,jobId,documentId,layerId,link}=fields(request,['revision','jobId','documentId','layerId','link','passes','pick','color','picks','colors']);
  if(doc.revision!==revision)throw revisionError(doc);
  const target=documentId===undefined?null:imageSourceDocument(doc,documentId);
  const replacing=layerId!==undefined;
  const layer=replacing&&target?.layers.find(item=>item.id===layerId);
  if(layer?.renderLink?.pick)throw Error('请先取消着色层与渲染结果的关联');
  if(replacing&&!canReplaceFrame(layer))throw Error('请选择普通图像层，不能替换文字、通道或内嵌源稿');
  if(layer&&layerLockOwner(target.layers,layer))throw Object.assign(Error('图层或上级组已锁定'),{status:423});
  if(job.status!=='completed'||job.id!==jobId)throw Error('当前任务没有可用的渲染图');
  if(link!==undefined&&typeof link!=='boolean')throw Error('渲染关联选项无效');
  const linked=link??!!layer?.renderLink;
  const tints=renderTints(job,request,target,imageLayerLimit);
  const picks=tints.map(item=>item.pick);
  const passes=picks.length?picks.map((_,i)=>'pick-'+i):selectedPasses(job,request.passes);
  if(picks.length&&!target)passes.unshift('beauty');
  if(layer&&passes.length!==1)throw Error('替换一个图层时只能指定一个通道');
  const previous=layer&&doc.paint.assets[layer.asset];
  return withRenderPhoto(doc,job,folder,target,{signal,previous,place:!layer,passes,picks},(photo,stage,name,channels)=>{
    if(!target&&passes.length===1&&passes[0]==='beauty')
      return createPhotoDocument(doc,revision,name,photo,stage,linked?job:null);
    const board=documentId??crypto.randomUUID(),operations=[],files=new Map(),outputs=[];
    const title='渲染 r'+job.revision;
    const primary=passes.includes('beauty')?'beauty':passes[0];
    const shades=new Map();
    for(const [i,tint] of tints.entries()){
      const pass='pick-'+i,mask=channels.get(pass).selection;
      if(!mask.pixels)throw Error(pickLabel(mask)+' 在本帧没有可见像素，可能已被遮挡或移出画面');
      if(linked&&(!mask.unique||mask.kind==='object'&&mask.name==='Node '+(mask.id-1)))
        throw Error(pickLabel(mask)+' 无法按唯一名称关联，请取消关联或先改名');
      shades.set(pass,tint.color);
    }
    const boardName=picks.length>1?'批量着色 r'+job.revision:picks.length?pickLabel(channels.get('pick-0').selection)+' r'+job.revision:title;
    if(!target)operations.push({op:'image',action:'create',documentId:board,patch:{name:boardName,
      colorSpace:primary==='beauty'?photo.document.colorSpace:'linear',width:photo.width,height:photo.height,bitDepth:16}});
    for(const pass of passes){
      const asset=channels.get(pass),mask=asset.selection;
      const label=mask?pickLabel(mask):pass==='beauty'?title:drawingPasses[pass]+' r'+job.revision;
      const png=stagedPaintAsset(doc,stage,asset,label);
      if(layer&&layer.asset===png.entry.id&&linked===!!layer.renderLink&&(!linked||(layer.renderLink.pass??'beauty')===pass))
        throw Error('图层已使用这张渲染图');
      files.set(png.entry.id,png);
      const id=layerId??crypto.randomUUID();
      operations.push({op:'image',documentId:board,layerId:id,
        ...(layer?{action:'updateLayer',patch:{asset:png.entry.id}}:
          {action:'addLayer',kind:'image',patch:{asset:png.entry.id,name:label,x:photo.x,y:photo.y,
            scale:photo.scale,stretch:photo.stretch,visible:!!mask||pass===primary,
            ...(mask?{styles:{overlay:{enabled:true,color:shades.get(pass)}}}:{})}})});
      outputs.push({pass:mask?'selection':pass,layer:id,asset:png.entry.id,depthRange:asset.depthRange,selection:mask});
    }
    const first=outputs.find(o=>picks.length?o.selection:o.pass===primary);
    const active=target||picks.length?first.layer:crypto.randomUUID();
    if(!target&&!picks.length)operations.push({op:'image',action:'addLayer',documentId:board,layerId:active,kind:'pixel'});
    const document=commit(doc.id,revision,current=>{
      for(const {entry} of files.values())current.paint.assets[entry.id]=entry;
      applyOperations(current,operations);
      if(linked)for(const item of outputs)markLinked(current,board,item.layer,job,item.pass,item.selection);
      else if(layer?.renderLink)delete imageSourceDocument(current,board).layers.find(item=>item.id===layerId).renderLink;
      for(const file of files.values())ensurePaintAsset(doc,file);
      return current;
    },picks.length?'按渲染 ID 着色':layer?'替换渲染底图':passes.length>1?'置入渲染通道':'置入渲染图');
    return {document,documentId:board,layerId:active,baseLayerId:first.layer,asset:files.get(first.asset).entry,
      ...(request.passes||picks.length?{passes:outputs}:{})};
  });
}

function createPhotoDocument(doc,revision,name,photo,stage,job){
  const {colorSpace,sourceProfile}=photo.document;
  const title=(path.basename(name).replace(/\.[^.]*$/,'').trim()||'打开的图像').slice(0,100);
  const png=stagedPaintAsset(doc,stage,photo,title);
  const patch={name:title,colorSpace,width:photo.width,height:photo.height,...(photo.document.bitDepth===16?{bitDepth:16}:{})};
  const documentId=crypto.randomUUID(),layerId=crypto.randomUUID();
  const base=crypto.randomUUID();
  const result=writePaintAsset(doc,revision,png,'打开图像 · '+title,current=>{
    applyOperations(current,[
      {op:'image',action:'create',documentId,patch},
      {op:'image',action:'addLayer',documentId,layerId:base,kind:'image',
       patch:{asset:png.entry.id,name:title,x:photo.x,y:photo.y,scale:photo.scale}},
      {op:'image',action:'addLayer',documentId,layerId,kind:'pixel'}
    ]);
    if(job)markLinked(current,documentId,base,job);
  });
  return {...result,documentId,layerId,baseLayerId:base,sourceProfile,colorSpace};
}
export async function importDocumentPhoto(doc,request){
  const {revision,imageLayer,inputFormat,name,data,pixelSize=false}=request;
  if(doc.revision!==revision)throw revisionError(doc);
  const documents=doc.paint.imageDocuments??{};
  const options=planFileUpload({operation:'photoOptions',open:false,inputFormat:inputFormat??null,
    hasName:typeof name==='string',hasData:typeof data==='string',targetExists:Object.hasOwn(documents,imageLayer?.documentId),pixelSize});
  return withUploadedPhoto(doc,{name:options.fileName,workingSpace:imageCompositionSpace(documents[imageLayer.documentId]),pixelSize},data,undefined,(photo,stage)=>{
    const label=(name.replace(/\.[^.]*$/,'')||'导入图片')+'.png';
    const current=read(doc.id);
    const target={...request,imageLayer:{...imageLayer,scale:imageLayer.scale??photo.scale}};
    return importPreparedPaint(current,{...target,name:label},stage,photo);
  });
}
function pngIntakeArgs(doc,{imageLayer},stage,command){
  const target=imageLayer&&doc.paint?.imageDocuments?.[imageLayer.documentId];
  const drawing=target&&imageLayer.writeChannel===undefined&&imageCompositionSpace(target)!=='linear';
  return drawing?[command,stage,'--drawing']:[command,stage];
}
export async function importPaint(doc,request){
  const {revision,data}=request;
  if(doc.revision!==revision)throw revisionError(doc);
  return withPaintAssetStage(doc,async stage=>{
    const asset=await runAssetIntake(pngIntakeArgs(doc,request,stage,'prepare-png-upload'),[typeof data==='string'?data:'']);
    return importPreparedPaint(read(doc.id),request,stage,asset);
  });
}
export async function importBinaryPaint(id,request,stage,chunks,{signal}={}){
  if(request.openWorkingSpace!==undefined){
    const {imageBytes,profileBytes,...options}=request;
    if(options.inputFormat!=='png'||options.data!==undefined||options.sourceProfile!==undefined)
      throw Error('PNG 文件请求无效');
    return openDocumentPhoto(read(id),options,{stage,chunks,signal,imageBytes,profileBytes});
  }
  const asset=await runAssetIntake(pngIntakeArgs(request.imageLayer?read(id):{},request,stage,'prepare-binary-png'),chunks,{signal});
  signal?.throwIfAborted();
  // A streamed upload may overlap a paint edit. Re-read before committing.
  return importPreparedPaint(read(id),request,stage,asset);
}
export function importPreparedPaint(doc,request,stage,asset){
  if(doc.workflowType!==PAINT)throw Error('请选择涂装工程');
  const png=stagedPaintAsset(doc,stage,asset,request.name);
  if(request.textureSlots!==undefined)return importSlotDecals(doc,request,png);
  return withSlotAssets(doc,request,(view,write)=>applyImportedPaint(doc,request,png,view,write));
}
function importedPlacement(placement,png){
  if(placement?.uvAtlas===true){
    fields(placement,['uvAtlas']);
    const {width,height,id}=png.entry,edge=Math.max(width,height);
    // Decals normalize both axes to the longer edge. Stay within the layer scale limits.
    const scale=Math.max(1,edge/Math.min(width,height)/8);
    if(scale>4)throw Error('UV 贴花长宽比不能超过 32:1');
    return {op:'add',kind:'decal',patch:{name:png.label,image:id,space:'uv',
      x:.5,y:.5,scale,uvScale:[edge/width/scale,edge/height/scale]}};
  }
  if(placement?.maskColor!==undefined){
    const {maskColor}=fields(placement,['maskColor']);
    if(typeof maskColor!=='string'||!/^#[a-f0-9]{6}$/i.test(maskColor))throw Error('蒙版填充颜色无效');
    return {op:'add',kind:'fill',patch:{name:png.label.replace(/\.png$/i,'')||'蒙版填充',mask:png.entry.id,maskEnabled:true,
      channels:{color:true,metallic:false,roughness:false},values:{color:maskColor,metallic:0,roughness:.5}}};
  }
  return importedDecal(placement,png);
}
function importedDecal(placement,png){
  const {x,y,scale=.25,parentId}=fields(placement,['x','y','parentId','scale']);
  if(!ranged(scale,.01,4))throw Error('贴花缩放需在 0.01 到 4 之间');
  if(!unit(x)||!unit(y))throw Error('画布图片放置参数无效');
  return {op:'add',kind:'decal',parentId,patch:{image:png.entry.id,name:png.label,space:'uv',x,y,scale}};
}
async function importSlotDecals(doc,request,png){
  const {revision,textureSlots:names,placement}=request;
  if(doc.revision!==revision)throw revisionError(doc);
  if(!Array.isArray(names)||names.length<2||names.length>128||new Set(names).size!==names.length||
    names.some(name=>typeof name!=='string'||!name.trim()))throw Error('请指定 2–128 个不同的材质槽');
  if(!placement||['textureSet','maskLayerId','nodeId','materialId','imageLayer','decalTarget'].some(k=>request[k]!==undefined)||
    placement.parentId!==undefined)throw Error('多槽导入只支持不指定父级的贴花');
  const operations=names.map(name=>({op:'textureSet',name,edit:importedDecal(placement,png)}));
  const registered=await renderSceneObjects(doc);
  const seeds=await prepareTextureSetMaps(doc,{revision,operations},registered);
  try{
    return writePaintAsset(doc,revision,png,'批量导入贴花',next=>{
      applyOperations(next,operations,registered,{textureSeeds:seeds});
      installSlotSeeds(next,seeds);
    });
  }finally{if(seeds)await fsp.rm(seeds.folder,{recursive:true,force:true});}
}
function applyImportedPaint(doc,{revision,maskLayerId,placement,nodeId,materialId,textureSet,imageLayer,decalTarget},png,view,write){
  if(doc.revision!==revision)throw revisionError(doc);
  if(placement?.componentMask!==undefined){
    const {componentMask:id}=fields(placement,['componentMask']);
    if([maskLayerId,nodeId,materialId,imageLayer,decalTarget].some(v=>v!==undefined))throw Error('只能指定一个素材用途');
    const layer=view.paint.layers.find(l=>l.id===id);
    if(!layer)throw Error('蒙版图层不存在');
    requireUnlocked(view.paint.layers,layer);
    if(layer.maskStrokeOrder==='after'||layer.maskEnabled===false&&
       (layer.mask||layer.maskStrokes?.length||layer.maskEffects?.length||layer.maskBase!=null))
      throw Error('请检查已有蒙版及手绘修正的顺序');
    const effect={kind:'texture',enabled:true,opacity:1,blend:'multiply',
      pattern:'image',asset:png.entry.id,projection:'uv',scale:1,rotation:0,offsetX:0,offsetY:0};
    const last=layer.maskEffects?.at(-1);
    if(last&&Object.entries(effect).every(([key,value])=>last[key]===value))return {document:doc,asset:png.entry};
    effect.id=crypto.randomUUID();
    return writePaintAsset(doc,revision,png,'添加连通块保护',next=>write(next,p=>{
      applyOperations(p,[{op:'update',id,patch:{maskEnabled:true,maskEffects:[...(layer.maskEffects||[]),effect]}}]);
    }));
  }
  if(decalTarget!==undefined){
    if([maskLayerId,placement,nodeId,materialId,imageLayer].some(v=>v!==undefined))throw Error('只能指定一个素材用途');
    const {id,image}=fields(decalTarget,['id','image']);
    const layer=view.paint.layers.find(item=>item.id===id);
    if(layer?.kind!=='decal'||layer.text||!image||layer.image!==image)throw Error('请重新选择图片贴花');
    requireUnlocked(view.paint.layers,layer);
    checkMaster(doc.paint.assets[image],png.entry);
    if(image===png.entry.id)return {document:doc,asset:png.entry};
    return writePaintAsset(doc,revision,png,'替换高清原稿',next=>write(next,p=>{
      applyOperations(p,[{op:'update',id,patch:{image:png.entry.id}}]);
      validate(p);
    }));
  }
  const image=imageLayer===undefined?null:fields(imageLayer,['documentId','layerId','x','y','scale','stretch','index','parentId','writeChannel']);
  if(image&&(image.x!==undefined||image.y!==undefined)&&(!unit(image.x)||!unit(image.y)))throw Error('图像图层放置参数无效');
  if(image?.scale!==undefined&&!ranged(image.scale,1/4096,4))throw Error('图像图层缩放无效');
  if(image?.stretch!==undefined&&(!Array.isArray(image.stretch)||image.stretch.length!==2||
    !image.stretch.every(value=>ranged(value,.05,8))))throw Error('图像图层拉伸无效');
  if(image&&(maskLayerId!==undefined||placement!==undefined||nodeId!==undefined||materialId!==undefined||textureSet!==undefined))throw Error('请选择单个图像导入目标');
  if(materialId!==undefined&&(typeof materialId!=='string'||!Object.hasOwn(doc.paint.materials??{},materialId)||nodeId===undefined))throw Error('节点材质不存在');
  if(textureSet!==undefined&&(materialId!==undefined||nodeId===undefined&&maskLayerId===undefined&&placement===undefined))throw Error('请选择单个材质槽的导入目标');
  const graphIn=project=>materialId===undefined?project.paint.materialGraph:project.paint.materials[materialId].graph;
  const targetGraph=graphIn(view)??(nodeId!==undefined&&materialId===undefined?defaultPaintStackGraph(view.paint):null);
  const imageNode=nodeId===undefined?null:targetGraph?.nodes.find(node=>node.id===nodeId&&node.type==='image');
  if(nodeId!==undefined&&(!imageNode||maskLayerId!==undefined||placement!==undefined))throw Error('请选择单个图像节点导入 PNG');
  const place=placement===undefined?null:importedPlacement(placement,png);
  if(place&&maskLayerId!==undefined)throw Error('画布图片放置参数无效');
  const target=maskLayerId===undefined?null:view.paint.layers.find(layer=>layer.id===maskLayerId);
  if(maskLayerId!==undefined&&!target)throw Error('蒙版图层不存在');
  requireUnlocked(view.paint.layers,target);
  const {entry,existing,label}=png;
  let channelPatch;
  if(image?.writeChannel!==undefined){
    const target=doc.paint.imageDocuments?.[image.documentId];
    if(!target||!['r','g','b','a'].includes(image.writeChannel))throw Error('请选择有效的图像通道');
    const [left,top,w,h]=documentFrame(target);
    const longest=Math.max(entry.width,entry.height),extent=Math.max(w,h);
    channelPatch={writeChannel:image.writeChannel,x:(left+w/2)/4096,y:(top+h/2)/4096,scale:extent/4096,
      stretch:[w*longest/(entry.width*extent),h*longest/(entry.height*extent)]};
    if(channelPatch.stretch.some(n=>n<.05||n>8))throw Error('通道图片宽高比相差过大，请调整到与画布相近的比例');
  }
  if(existing&&!image&&!place&&(!target||target.mask===entry.id)&&(!imageNode||imageNode.params.asset===entry.id)){
    ensurePaintAsset(doc,png);
    return {document:doc,asset:entry};
  }
  return writePaintAsset(doc,revision,png,image?'导入图像图层':place?.kind==='fill'?'添加蒙版填充层':place?'导入并放置画布图片':target?'保存图层蒙版':imageNode?'导入节点图像':'导入涂装素材',next=>write(next,p=>{
    if(imageNode){
      if(!graphIn(p))p.paint.materialGraph=structuredClone(targetGraph);
      graphIn(p).nodes.find(node=>node.id===nodeId).params.asset=entry.id;
      validate(p);
    }
    if(target)p.paint.layers.find(layer=>layer.id===target.id).mask=entry.id;
    if(image)applyOperations(p,[{op:'image',action:'addLayer',documentId:image.documentId,layerId:image.layerId,kind:'image',
      index:image.index,parentId:image.parentId,patch:{asset:entry.id,name:label,...(image.x===undefined?{}:{x:image.x,y:image.y}),
        ...(image.scale===undefined?{}:{scale:image.scale}),...(image.stretch?{stretch:image.stretch}:{}),...channelPatch}}]);
    if(place)applyOperations(p,[place]);
  }));
}
const renderTextFile=promisify(execFile);
export async function importPaintFont(doc,request){
  const {revision,name,data}=fields(request,['revision','name','data']);
  if(doc.revision!==revision)throw revisionError(doc);
  return withPaintAssetStage(doc,async stage=>{
    const args=['prepare-font-upload',stage,typeof name==='string'?name:''];
    const {id,...entry}=await runAssetIntake(args,[typeof data==='string'?data:'']);
    const current=read(doc.id);
    if(current.revision!==revision)throw revisionError(current);
    const registered=textFontRegistry(current)[id];
    if(!publishProjectFont(projectDir(doc.id),{
      staging:path.basename(stage),id,source:entry.file,destination:registered?.file??entry.file,existing:!!registered
    }))throw Error('工程字体登记无效');
    const document=registered?current:commit(doc.id,revision,next=>{
      next.paint.textFonts??={};
      next.paint.textFonts[id]=entry;
      return next;
    },'添加工程字体');
    return {document,id};
  });
}
function withRenderedText(doc,style,consume,{signal,previous,anchor,strictGlyphs}={}){
  return withPaintAssetStage(doc,async stage=>{
    const input=path.join(stage,'text.json');
    await fsp.writeFile(input,JSON.stringify(strictGlyphs?{...style,strictGlyphs:true}:style));
    const files=textFonts[style.font||'sourceHan']?.paths;
    const primary=files?path.join(ROOT,'public',files[style.weight===700&&files.length===2?1:0]):await paintFontFile(doc,style.font);
    let prepared;
    try{
      const reuse=sha256(previous?.id)
        ?[path.join(projectDir(doc.id),'assets','paint-'+previous.id+'.png'),previous.id]:[];
      if(anchor){
        const prior=path.join(stage,'prior.json');
        await fsp.writeFile(prior,JSON.stringify(anchor));
        reuse.push('--anchor',prior);
      }
      const {stdout}=await renderTextFile(paintToolsExecutable(),['prepare-text-asset',
        input,path.join(ROOT,'public',textFonts.sourceHan.paths[0]),primary,...reuse],
      {windowsHide:true,timeout:10_000,maxBuffer:256*1024,signal});
      prepared=JSON.parse(stdout);
    }catch(error){
      if(signal?.aborted)throw error;
      throw Error(error.stderr?.trim().split(/\r?\n/).at(-1)||'无法生成文字贴图');
    }
    if(prepared.reusePrevious)return consume(null);
    const png=stagedPaintAsset(doc,stage,prepared.asset,textLayerName(style)+'.png');
    return consume(png,path.join(stage,'prepared','paint-'+prepared.asset.id+'.png'),prepared.origin,prepared.anchors,prepared.baseline);
  });
}
// Stage each distinct label and embedded PNG once, before a single undoable
// edit. A missing font or invalid PNG never leaves a partially imported board.
async function importSvgAssets(doc,revision,svg,signal){
  if(doc.revision!==revision)throw revisionError(doc);
  const {styles,bitmaps,insert}=prepareSvgImport(doc.paint,svg),prepared=new Map(),images=new Map();
  async function stage(i){
    signal?.throwIfAborted();
    if(i<bitmaps.length){
      const [key,{data,size,name}]=bitmaps[i];
      return withPaintAssetStage(doc,async folder=>{
        const asset=await runAssetIntake(['prepare-svg-png',folder],[data],{signal});
        if(asset.width!==size.width||asset.height!==size.height)throw Error('内嵌 PNG 尺寸不一致');
        const png=stagedPaintAsset(doc,folder,asset,name+'.png');
        prepared.set(key,png);
        images.set(asset.id,png);
        return stage(i+1);
      });
    }
    if(i===bitmaps.length+styles.length){
      return commit(doc.id,revision,next=>{
        for(const {entry} of images.values())next.paint.assets[entry.id]=entry;
        insert(next.paint,prepared);
        validate(next);
        for(const png of images.values())ensurePaintAsset(doc,png);
        return next;
      },[{op:'image'}]);
    }
    const [key,style]=styles[i-bitmaps.length];
    return withRenderedText(doc,style,(png,_file,origin,_anchors,baseline)=>{
      prepared.set(key,{style,entry:png.entry,origin,baseline});
      images.set(png.entry.id,png);
      return stage(i+1);
    },{signal,strictGlyphs:true});
  }
  return stage(0);
}

// Stage every raster and native text asset first. A poster is one undo step,
// including when a camera view has a separate shadow pass.
export async function savePosterDocument(doc,request,check){
  const {revision,name,width,height,layers}=fields(request,['revision','name','width','height','layers']);
  if(doc.revision!==revision)throw revisionError(doc);
  if(![width,height].every(n=>Number.isInteger(n)&&n>=64&&n<=4096)||
    !Array.isArray(layers)||!layers.length||layers.length>16)throw Error('海报尺寸或图层数无效');
  const documentId=crypto.randomUUID(),assets=new Map(),parts=[];
  let layerId;
  async function stage(index){
    check();
    if(index===layers.length){
      const document=commit(doc.id,revision,next=>{
        const paint=next.paint;
        for(const {entry} of assets.values())paint.assets[entry.id]=entry;
        imageDocumentOperation(paint,{op:'image',action:'create',documentId,
          patch:{name,width,height,colorSpace:'srgb'}});
        for(const {op,style} of parts){
          imageDocumentOperation(paint,op);
          if(style)paint.imageDocuments[documentId].layers.find(l=>l.id===op.layerId).text=style;
        }
        validate(next);
        for(const png of assets.values())ensurePaintAsset(doc,png);
        return next;
      },'创建分层海报');
      return {document,documentId,layerId};
    }
    const item=fields(layers[index],['name','x','y','w','h','text','start','color','png','weight']);
    const {x,y,w,h}=item;
    if(![w,h].every(n=>Number.isInteger(n)&&n>=1&&n<=4096)||!unit(x)||!unit(y))throw Error('海报图层位置或尺寸无效');
    const id=crypto.randomUUID();
    const patch={name:item.name,x:.5+(x-.5)*width/4096,y:.5+(y-.5)*height/4096};
    const op={op:'image',action:'addLayer',documentId,layerId:id,kind:'image',patch};
    function place(png,style){
      const {entry}=png;
      assets.set(entry.id,png);
      // Browser layout uses em units. Native text assets also include line
      // spacing and transparent margins, so their bitmap height is not one em.
      const ratio=Math.min(w/entry.width,h/(style?.fontSize??entry.height));
      if(style&&item.start)patch.x+=entry.width*ratio/8192;
      patch.asset=entry.id;
      patch.scale=Math.max(entry.width,entry.height)*ratio/4096;
      if(!style)layerId=id;
      parts.push({op,style});
      return stage(index+1);
    }
    if(item.png!==undefined){
      if(typeof item.png!=='string')throw Error('海报图片无效');
      return withPaintAssetStage(doc,async dir=>{
        const meta=await runAssetIntake(['prepare-png-upload',dir],[item.png]);
        return place(stagedPaintAsset(doc,dir,meta,item.name+'.png'));
      });
    }
    if(item.text!==undefined){
      if(typeof item.text!=='string'||item.text.length>96)throw Error('标题或说明过长');
      const style=checkedText({...textDefaults,content:item.text,weight:item.weight,
        fontSize:Math.min(256,h*2),color:item.color,align:item.start?'left':'center'},textFontRegistry(doc));
      return withRenderedText(doc,style,png=>place(png,style));
    }
    op.kind='shape';
    patch.shape={kind:'rectangle',width:w,height:h,fill:item.color,stroke:null,strokeWidth:0,cornerRadius:0};
    patch.scale=Math.max(w,h)/4096;
    parts.push({op});
    return stage(index+1);
  }
  return stage(0);
}
function replaceTextLayer(doc,layer,style,entry,assetField,origin,baseline){
  const old=asset(doc,layer[assetField]);
  const prior=Math.max(old.width,old.height),edge=Math.max(entry.width,entry.height);
  const inImage=assetField==='asset',anchored=inImage&&layer.textOrigin!==undefined;
  const paragraph=inImage&&layer.text.box&&style.box;
  const svg=anchored&&layer.textBaseline&&!style.box;
  if(svg&&!baseline)throw Error('请更新原生文字工具后重试');
  const at=(text,asset,offset)=>warpPoint(layer.warp,offset||paragraph?
    (offset??paragraphOrigin(text)).map((value,i)=>value/(i?asset.height:asset.width)):[.5,.5],false,true);
  const before=inImage&&(anchored||paragraph||layer.warp)?
    imagePlacement(layer,doc.paint.assets).toCanvas(at(layer.text,old,svg?layer.textBaseline:layer.textOrigin)):null;
  layer.scale=Math.max(inImage?1/4096:.01,Math.min(4,layer.scale*edge/prior));
  if(layer.name===textLayerName(layer.text))layer.name=textLayerName(style);
  layer[assetField]=entry.id;
  layer.text=style;
  if(anchored)layer.textOrigin=style.box?paragraphOrigin(style):origin;
  if(svg)layer.textBaseline=baseline;
  else if(style.box)delete layer.textBaseline;
  if(before){
    const after=imagePlacement(layer,doc.paint.assets).toCanvas(at(style,entry,svg?layer.textBaseline:layer.textOrigin));
    layer.x+=before[0]-after[0];
    layer.y+=before[1]-after[1];
  }
}

export async function previewImageText(doc,request,{signal,materialInput}={}){
  const {revision,documentId,resolution,textDraft,inspectMask,documentView}=fields(request,['revision','documentId','resolution','textDraft','inspectMask','documentView']);
  if(doc.revision!==revision)throw revisionError(doc);
  if(![256,512,1024,4096].includes(resolution)||resolution===4096&&materialInput||inspectMask!=null)throw Error('文字预览参数无效');
  const {layerId,content,box}=fields(textDraft,['layerId','content','box']);
  const documents=doc.paint.imageDocuments??{};
  const layer=Object.hasOwn(documents,documentId)&&documents[documentId].layers.find(item=>item.id===layerId&&item.text);
  if(!layer)throw Error('请选择可编辑的文字层');
  if(typeof content!=='string')throw Error('文字参数无效');
  const inputFor=materialInput??(next=>imageDocumentInput(next,{revision,documentId,resolution,documentView}));
  if(!content.trim()){
    const next=structuredClone(doc);
    next.paint.imageDocuments[documentId].layers.find(item=>item.id===layerId).visible=false;
    return livePaint(inputFor(next),{signal});
  }
  if(content===layer.text.content&&isDeepStrictEqual(box,layer.text.box))return livePaint(inputFor(doc),{signal});
  const style=checkedText({...textDefaults,...layer.text,content,...(box===undefined?{}:{box})},textFontRegistry(doc));
  return withRenderedText(doc,style,(png,file,origin,_anchors,baseline)=>{
    signal?.throwIfAborted();
    const next=structuredClone(doc);
    next.paint.assets[png.entry.id]=png.entry;
    replaceTextLayer(next,next.paint.imageDocuments[documentId].layers.find(item=>item.id===layerId),style,png.entry,'asset',origin,baseline);
    const input=inputFor(next);
    if(Object.hasOwn(input.assets,png.entry.id))input.assets[png.entry.id]=file;
    // Once queued, the compositor owns this temporary PNG until it replies.
    return livePaint(input);
  },{signal,strictGlyphs:!!layer.textBaseline});
}

export async function savePaintText(doc,request){
  if(request.textureSet!==undefined&&request.documentId!==undefined)throw Error('请选择单个文字目标');
  return withSlotAssets(doc,request,(view,write)=>saveTextInStack(view,request,write));
}
async function saveTextInStack(doc,{revision,text,placement,layerId,documentId,patchStyle},write){
  if(doc.revision!==revision)throw revisionError(doc);
  const inImage=documentId!==undefined,documents=doc.paint.imageDocuments??{};
  if(inImage&&(typeof documentId!=='string'||!Object.hasOwn(documents,documentId)))throw Error('图像文档不存在');
  const layers=inImage?documents[documentId].layers:doc.paint.layers,assetField=inImage?'asset':'image';
  const target=layerId===undefined?null:layers.find(item=>item.id===layerId&&item.text);
  if(layerId!==undefined&&!target)throw Error('请选择可编辑的文字层');
  requireUnlocked(layers,target);
  const style=checkedText(patchStyle===true?{...(target?.text??textDefaults),...text}:text,textFontRegistry(doc));
  const place=placement===undefined?null:fields(placement,inImage?['x','y','index','parentId','anchor']:['x','y','parentId','fit']);
  if((target&&place&&(!place.fit||inImage||target.space!=='uv'||target.rotation||place.parentId!==undefined))||
     (!target&&!place)||(place&&(!unit(place.x)||!unit(place.y)||place.anchor!==undefined&&place.anchor!=='start')))throw Error('文字放置位置无效');
  if(place?.fit!==undefined&&(!Array.isArray(place.fit)||place.fit.length!==2||!place.fit.every(n=>unit(n)&&n>0)))throw Error('文字适配宽高须在 (0,1]');
  const [uvScale]=!inImage&&place?await textAxes(doc,[place]):[];
  const unchanged=target&&!place&&isDeepStrictEqual(target.text,style);
  const anchor=patchStyle===true&&target&&!place&&!inImage&&target.space==='uv'&&!target.rotation&&
    target.text.content!==style.content&&target.text.font===style.font&&target.text.weight===style.weight&&
    [style,target.text].every(t=>!t.box&&!t.content.includes('\n'))?target.text:null;
  const previous=unchanged?asset(doc,target[assetField]):null;
  return withRenderedText(doc,style,(png,_file,origin,anchors,baseline)=>{
    const current=read(doc.id);
    if(current.revision!==revision)throw revisionError(current);
    if(!png)return {document:current,asset:previous,layerId};
    const name=textLayerName(style),{entry}=png;
    const {width,height}=entry,edge=Math.max(width,height);
    const fitted=fitTextScale(place,entry,uvScale);
    if(unchanged&&target[assetField]===entry.id){
      ensurePaintAsset(current,png);
      return {document:current,asset:entry,layerId};
    }
    let selected=layerId;
    const result=writePaintAsset(current,revision,png,target?'编辑文字层':'添加文字层',next=>write(next,p=>{
      const currentLayers=inImage?p.paint.imageDocuments[documentId].layers:p.paint.layers;
      const existingLayer=target&&currentLayers.find(item=>item.id===layerId);
      if(existingLayer){
        const old=asset(p,existingLayer[assetField]);
        const unitBefore=existingLayer.scale/Math.max(old.width,old.height);
        replaceTextLayer(p,existingLayer,style,entry,assetField,origin,baseline);
        if(fitted!==undefined){
          Object.assign(existingLayer,{x:place.x,y:place.y,scale:fitted});
          // Resize without flipping deliberately mirrored lettering.
          if(uvScale)existingLayer.uvScale=uvScale.map((axis,i)=>existingLayer.uvScale?.[i]<0?-axis:axis);
        }else if(anchor){
          if(!anchors)throw Error('请更新文字工具后重试');
          const [before,after]=anchors;
          // Keep the original type size for short edits. Shrink longer lines to the old width.
          const scale=unitBefore*edge*Math.min(1,old.width/width);
          if(scale<.01||scale>4)throw Error('请用 --fit 指定更合适的文字框');
          existingLayer.scale=scale;
          const [sx,sy]=existingLayer.uvScale??[1,1];
          existingLayer.x+=sx*(before[0]*unitBefore-after[0]*scale/edge);
          existingLayer.y+=sy*(before[1]*unitBefore-after[1]*scale/edge);
        }
      }else if(inImage){
        selected=crypto.randomUUID();
        const [left,top]=style.box?paragraphOrigin(style):origin??[0,0];
        const x=place.anchor==='start'?place.x+(width/2-left)/4096:place.x;
        const y=place.anchor==='start'?place.y+(height/2-top)/4096:place.y;
        applyOperations(p,[{op:'image',action:'addLayer',documentId,layerId:selected,kind:'image',index:place.index,parentId:place.parentId,
          patch:{asset:entry.id,name,x,y,scale:Math.max(.01,edge/4096)}}]);
        const added=currentLayers.find(item=>item.id===selected);
        added.text=style;
        if(place.anchor==='start'&&!style.box&&origin)added.textOrigin=origin;
      }else{
        const known=new Set(p.paint.layers.map(item=>item.id));
        applyOperations(p,[{op:'add',kind:'decal',parentId:place.parentId,patch:{
          image:entry.id,name,space:'uv',x:place.x,y:place.y,uvScale,scale:fitted??Math.max(.01,edge/4096)
        }}]);
        const layer=p.paint.layers.find(item=>!known.has(item.id));
        layer.text=style;
        selected=layer.id;
      }
      validate(p);
    }));
    return {...result,layerId:selected};
  },{previous,anchor,strictGlyphs:!!target?.textBaseline});
}

const documentPaintChecks=doc=>[...registeredChecks(doc),...Object.keys(doc.paint.assets).map(id=>
  ({file:assetPath(doc,id),sha256:id,changed:'涂装素材指纹变化'}))];

export async function verifyPaint(doc,{signal}={}){
  await verifyFileBatch(documentPaintChecks(doc),{signal});
  if(doc.modeling)validateModelState(doc.modeling);
  return paintBinding(doc);
}
async function runPaintToolJson(args,fallback,{input,signal,maxBuffer=256*1024}={}){
  signal?.throwIfAborted();
  const task=renderTextFile(paintToolsExecutable(),args,{windowsHide:true,timeout:120_000,maxBuffer,signal});
  const writing=input===undefined?Promise.resolve():pipeline(Readable.from([JSON.stringify(input)]),task.child.stdin);
  const [result,sent]=await Promise.allSettled([task,writing]);
  signal?.throwIfAborted();
  if(result.status==='rejected'){
    const error=result.reason;
    const reason=error.stderr?.trim().split(/\r?\n/).at(-1);
    throw Error(reason&&/^[\u4e00-\u9fff]/.test(reason)?reason:fallback,{cause:error});
  }
  if(sent.status==='rejected')throw Error(fallback,{cause:sent.reason});
  return result.value.stdout;
}
// Use the same streaming hash and dimension checks as the material library.
// Stage outside the transaction. Publication still checks both revisions.
export async function prepareLinkedMaterialFiles(source,stage,assets,fonts,reuse){
  if(!assets.length&&!fonts.length)return new Set();
  const destination=path.join(stage,'prepared');
  await fsp.mkdir(destination);
  await runPaintToolJson(['personal-library-files'],'无法准备引用材质的贴图或字体',{
    input:{source:path.join(projectDir(source.id),'assets'),destination,assets,fonts,reuse}
  });
  return new Set(await fsp.readdir(destination));
}
export async function inspectPaint(archive){
  return JSON.parse(await runPaintToolJson(['inspect-archive',archive],'工程清单无效',{maxBuffer:4*1024**2}));
}
export async function restorePaint(archive,scratch,{receiptOnly=false}={}){
  const folder=path.join(scratch,'editable');
  const {manifest,source,hasRegistration,checkedMedia}=JSON.parse(await runPaintToolJson(
    ['prepare-archive-restore',archive,folder,path.dirname(projectDir(nativeDemoProjectId))],'无法读取涂装 ZIP',{
      input:{layout:workspacePathLayout(),preferred:[nativeDemoProjectId,demoProjectId],nativeMedia:true},
      maxBuffer:buffers.MAX_STRING_LENGTH
    }));
  const {geometry}=manifest;
  const paint=restoreArchivedPaint(manifest.paint,checkedMedia?.panorama);
  // Also check the Web/WASM hand-off, including archives made before inventories.
  for(const [key,label] of [['renderViewLayers','视图层'],['assetLinks','工程引用'],['sceneCollections','集合'],['objectNames','物体名称'],['objectShading','物体着色'],['textureSets','纹理集'],
      ['materials','材质'],['sourceMaterials','源材质'],['layers','材质图层'],['materialGraph','材质节点'],['uvTransfers','UV 对应表']]){
    if(manifest.paint[key]!=null&&!isDeepStrictEqual(manifest.paint[key],paint[key]))
      throw Error('工程完整性检查失败：恢复后的'+label+'与工程包不一致');
  }
  const cameraIds=p=>p.renderBookmarks?.map(entry=>entry.id)??[];
  if(!isDeepStrictEqual(cameraIds(manifest.paint),cameraIds(paint))||
      !!manifest.paint.renderCamera!==!!paint.renderCamera||!!manifest.paint.renderLighting!==!!paint.renderLighting)
    throw Error('工程完整性检查失败：摄像机、机位或布光未完整恢复');
  unifyProjectImageColors(paint);
  const {assets,sourceMaterials,textureSets}=paint;
  validate({paint},{unpackBlocks:true,checkRender:false});
  const restore=async source=>{
    const glbSource=source.source.format==='glb'?source.source.reviewSource:undefined;
    const registered=!glbSource&&(textureSets||sourceMaterials)?await renderSceneObjects(source):null;
    const scene=registered&&{
      textureSlots:Object.keys(registered.textureSlots),materials:registered.materials,transmissionMaterials:registered.transmissionMaterials
    };
    const doc=paintTemplate(source,paint);
    if(manifest.modeling)doc.modeling=manifest.modeling;
    if(manifest.composition)doc.composition=manifest.composition;
    return forkProject(source.id,doc,manifest.name,{
      // Large clips and 4K skies stay in the private directory between the two
      // native steps. Their digest must match before publishing the copy.
      restoredPaintSource:checkedMedia||manifest.composition||Object.keys(assets).length?folder:undefined,
      restoreCheck:{geometry,scene,glbSource,checkedMedia,receiptOnly}
    });
  };
  if(source)return restore(source);
  if(hasRegistration){
    const {folder:installed,value}=JSON.parse(await runPaintToolJson(
      ['install-archive-registration',DATA,path.join(folder,'registration')],'GLB 登记失败',{
        input:geometry,maxBuffer:buffers.MAX_STRING_LENGTH
      }));
    return publishWithRegistration(installed,()=>restore(value));
  }
  throw Error('本机没有与交付包模型和 UV 缓存一致的登记工程');
}
const setBakeDirectory=name=>processMaterialDelivery({action:'directory',name});
// Keep unassigned stacks and tile data in the editable snapshot. There is
// no surface to bake for these slots until they are assigned to a mesh again.
async function unusedTextureSlots(doc){
  if(doc.source.format!=='glb'||(!doc.paint.textureSets&&!doc.paint.textureLayout))return [];
  return (await renderSceneObjects(doc)).unusedTextureSlots??[];
}
export function paintPreviewFolder(doc,j){
  if(j?.type!=='paint-preview'||j.status!=='completed'||j.revision!==doc.revision)throw Error('请先生成当前修订的有效预览');
  if(!previewCoversSets(doc,j))
    throw Error('请重新生成包含全部纹理集的 4K 预览');
  return path.join(projectDir(doc.id),'jobs',j.id,'paint');
}
export async function checkPaintPreview(doc,j,options){
  const folder=paintPreviewFolder(doc,j);
  if(j.unusedTextureSets?.length){
    const unused=new Set(await unusedTextureSlots(doc));
    if(j.unusedTextureSets.some(name=>!unused.has(name)))throw Error('材质指派已变化，请重新生成 4K 预览');
  }
  await verifyPaintBake(doc,j.paintReport,folder,options);
  for(const [name,{report}] of Object.entries(j.textureSetBakes??{})){
    const scoped=textureSetDocument(doc,name);
    await verifyPaintBake(scoped,report,path.join(folder,setBakeDirectory(name)),{binding:paintBinding(scoped),signal:options?.signal});
  }
  return folder;
}
export async function verifyPaintBake(doc,report,folder,{draft=false,binding,signal}={}){
  const {expected}=frozenPaintBake(doc,report,folder,binding??await verifyPaint(doc,{signal}),draft);
  await paintBakeFiles({action:'verify',folder,report,...expected},{signal});
}
function frozenPaintBake(doc,report,folder,binding,draft=false){
  return {folder,report,expected:bakeExpectation(doc,draft,binding,
    report?.bakeFingerprint===undefined?undefined:paintBakeFingerprint(doc))};
}
export const bakeExpectation=(doc,draft,bindingFingerprint,bakeFingerprint)=>({
  draft,revision:doc.revision,assetFingerprints:Object.keys(doc.paint.assets),
  materialFingerprint:materialFingerprint(doc),bindingFingerprint,bakeFingerprint,allowLegacyFiles:!extendedPaint(doc)
});
async function copyReusablePaintBake(doc,jobIds,fingerprint,destination,{binding,signal}){
  if(!jobIds.length)return null;
  const staging=path.join(path.dirname(destination),'paint-reuse-'+crypto.randomUUID());
  try{
    return await paintBakeFiles({
      action:'reuse',jobsRoot:path.join(projectDir(doc.id),'jobs'),jobIds,
      textureSet:doc.textureSetName,graph:Boolean(doc.paint.materialGraph),publication:{staging,destination},
      ...bakeExpectation(doc,false,binding??await verifyPaint(doc,{signal}),fingerprint)
    },{signal});
  }catch{
    // The native publisher owns ordinary cleanup. The host also knows the
    // staging path when a cancelled or interrupted worker cannot clean up.
    await fsp.rm(staging,{recursive:true,force:true});
    signal?.throwIfAborted();
    return null;
  }
}

// Probe independent secondary stacks together. Never expose partial results
// to a legacy retry if a worker is missing, interrupted or returns bad data.
async function copyReusablePaintSets(doc,names,jobIds,out,signal){
  if(names.length<2||!jobIds.length)return;
  let staging,published=false;
  try{
    const prepared=new Map();
    staging=await fsp.mkdtemp(path.join(path.dirname(out),'paint-reuse-'));
    for(let first=0;first<names.length;first+=8){
      signal?.throwIfAborted();
      const sets=names.slice(first,first+8).map(name=>{
        const scoped=textureSetDocument(doc,name);
        const binding=paintBinding(scoped),fingerprint=paintBakeFingerprint(scoped,binding);
        prepared.set(name,{binding,fingerprint});
        return {name,graph:Boolean(scoped.paint.materialGraph),...bakeExpectation(scoped,false,binding,fingerprint)};
      });
      const results=await paintBakeFiles({
        action:'reuseSets',jobsRoot:path.join(projectDir(doc.id),'jobs'),jobIds,staging,sets
      },{signal});
      if(!Array.isArray(results)||results.length!==sets.length)return;
      for(const [i,result] of results.entries()){
        if(result!==null&&!result?.report)return;
        prepared.get(sets[i].name).cached=result;
      }
    }
    signal?.throwIfAborted();
    const ready=new Set([...prepared].filter(([,slot])=>slot.cached).map(([name])=>path.basename(setBakeDirectory(name))));
    if(ready.size){
      const files=await fsp.readdir(staging);
      if(files.length!==ready.size||files.some(name=>!ready.has(name)))return;
      await fsp.mkdir(out,{recursive:true});
      await fsp.rename(staging,path.join(out,'sets'));
      published=true;
    }
    return prepared;
  }catch{
    signal?.throwIfAborted();
    // An older worker can still check each set independently.
  }finally{
    if(staging&&!published)await fsp.rm(staging,{recursive:true,force:true});
  }
}

function glbModelOptions(doc,model,out){
  return {model:{file:model.file,sha256:model.sha256,uvSha256:model.uvSha256},out,revision:doc.revision,
    modeling:doc.modeling,sourceMaterials:doc.paint.sourceMaterials,
    assetFiles:{assetRoot:path.join(projectDir(doc.id),'assets'),assets:doc.paint.assets},
    verifyNativeUV:doc.source.format==='glb'};
}

export async function writeModelGlb(doc,request,folder,signal){
  const {revision}=fields(request,['revision']);
  if(revision!==doc.revision)throw revisionError(doc);
  const {registeredViewportModel}=await import('./viewport.mjs');
  signal.throwIfAborted();
  const out=path.join(folder,'model.glb'),config=path.join(folder,'input.json');
  const model=await registeredViewportModel(doc,{signal});
  if(!doc.modeling?.steps?.length){
    if(doc.source.format!=='glb')throw Error('请先完成建模变换');
    return model.file;
  }
  await fsp.writeFile(config,JSON.stringify(glbModelOptions(doc,model,out)),{signal});
  try{await renderTextFile(paintToolsExecutable(),['model-glb',config,'--owned'],{signal,windowsHide:true});}
  catch(error){
    signal.throwIfAborted();
    throw Error(error.stderr?.trim()||error.message);
  }
  return out;
}

async function writePaintGlb(doc,{bake,textureSetBakes,input,model,out,stage,j,run,signal,renderTiles,renderMaterial}){
  stage(j,`写入 GLB，贴图上限 ${j.textureSize??4096} px`);
  ({bake,textureSetBakes}=await sourceUvDelivery(doc,bake,textureSetBakes,model));
  const prefix='ARACHNE_GLB_EXPORT ';
  const highResolution=Object.create(null);
  if(j.textureSize===8192){
    if(doc.source.format!=='glb'||doc.source.preservedSurface)
      throw Error('8K 导出需要已登记的原生 GLB 表面');
    const disk=await fsp.statfs(tmpdir());
    if(disk.bavail*disk.bsize<1024**3)throw Error('8K 烘焙需要至少 1 GiB 临时磁盘空间');
    for(const name of [doc.source.material,...Object.keys(textureSetBakes??{})]){
      signal?.throwIfAborted();
      const scoped=textureSetDocument(doc,name);
      const live=livePaintInput(scoped,{revision:doc.revision,format:'pbr8',resolution:4096});
      const geometry=await preparePaintGeometry(scoped,{signal,frozen:true});
      highResolution[name]={...live,...geometry,modeling:doc.modeling,registration:doc.source};
    }
  }
  let result;
  const unused=new Set(await unusedTextureSlots(doc));
  const textureLayout=renderTiles??(unused.size?
    Object.fromEntries(Object.entries(doc.paint.textureLayout??{}).filter(([name])=>!unused.has(name))):doc.paint.textureLayout);
  await run('glb-input',{...glbModelOptions(doc,model,out),textureLayout,renderUdimTiles:!!renderTiles,renderMaterial,textureSize:j.textureSize,material:doc.source.material,bake,
    glassSurfaces:Object.fromEntries([...glassSurfaces(doc)].filter(([name])=>!unused.has(name))),highResolution,textureSetBakes:textureSetBakes??{},textureRoot:input},paintToolsExecutable(),['export-baked-glb'],
    {onLine:line=>{if(line.startsWith(prefix))result=JSON.parse(line.slice(prefix.length));}});
  signal?.throwIfAborted();
  if(!result)throw Error('GLB 导出未返回文件校验值');
  return result;
}

async function renderPaintFrame(j,doc,{model,report,textureSetBakes,input,out,binding,stage,update,signal}){
  const settings=j.paintSettings,bookmark=j.renderBookmark;
  const layer=resolveViewLayer(doc,settings.viewLayer);
  const {renderLighting:lighting,renderAppearance:appearance,renderOptics:optics,
    renderRegion:region,renderBookmarks:bookmarks}=doc.paint;
  const {visibility:effectiveVisibility,holdout:colHoldout}=renderScope(doc.paint);
  // Only change bindings for the renderer. The publication proof must
  // still verify the complete unmodified bake reports against disk.
  const delivery=await sourceUvDelivery(doc,report,textureSetBakes,model);
  const {renderer,files,scene,proof}=await preparePathTraceInput({
    settings,bookmark,options:{lighting:layer?.lighting??lighting,layerLightingOverride:layer?.overrideLighting,
      appearance,optics,visibility:effectiveVisibility,region,bookmarks},
    material:doc.source.material,sourceMaterials:doc.paint.sourceMaterials,modeling:doc.modeling,
    model:{file:model.file,sha256:model.sha256,uvSha256:model.uvSha256},defaultVisibility:model.metadata.render_visibility,
    bake:delivery.bake,textureSetBakes:delivery.textureSetBakes??{},textureRoot:input,
    assetRoot:path.join(projectDir(doc.id),'assets'),assets:doc.paint.assets
  },{signal});
  if(colHoldout.length)renderer.holdout=colHoldout;
  if(layer?.objects)renderer.layerObjects=layer.objects;
  const hidden=[...(model.hiddenMaterials??[]),...await unusedTextureSlots(doc)];
  const renderTiles=renderLayouts(doc.paint,layer?.material,hidden);
  const tiles=Object.keys(renderTiles).length>0;
  if(layer?.material&&!tiles)renderer.layerMaterial=layer.material;
  renderer.glassSurfaces=Object.fromEntries([...glassSurfaces(doc)].filter(([name])=>
    layer?.material?layer.material===name:!hidden.includes(name)));
  const glassMaps=new Map();
  for(const [name,surface] of Object.entries(renderer.glassSurfaces)){
    if(!surface.iorMap)continue;
    const scoped=textureSetDocument(doc,name);
    const geometry=await preparePaintGeometry(scoped,{signal,frozen:true});
    const live=livePaintInput(scoped,{revision:doc.revision,format:'pbr8',resolution:2048,glassIndexPass:true});
    const frame=await livePaint({...live,source:geometry.source,surfaceSources:geometry.surfaceSources},{signal});
    surface.url='/input/ior-'+glassMaps.size+'.bin';
    glassMaps.set(surface.url,glassIndexPixels(frame,live.liveResolution));
  }
  if(doc.paint.objectShading)renderer.objectShading=doc.paint.objectShading;
  const pending=await fsp.mkdtemp(out+'-'),pngFile=path.join(pending,'render.png');
  let render;
  try{
    if(tiles){
      // Use the same frozen, verified material payload as external renderers.
      const delivered=path.join(pending,'udim.glb');
      const run=async(name,cfg,exe,args,{onLine})=>{
        const file=path.join(pending,name+'.json');
        atomic(file,cfg);
        try{
          const {stdout}=await renderTextFile(exe,[...args,file],{signal,windowsHide:true});
          for(const line of stdout.split('\n'))onLine(line);
        }catch(error){throw Error(error.stderr?.trim()||error.message);}
        finally{await fsp.rm(file,{force:true});}
      };
      // The native copy assigns the override before atlas packing. Replacing
      // it again in the browser would collapse distinct tiles to one map.
      await writePaintGlb(doc,{bake:report??{files:{},activeChannels:[]},textureSetBakes,input,model,out:delivered,stage,j,run,signal,
        renderTiles,renderMaterial:layer?.material??undefined});
      files['/input/model.glb']=delivered;
      if(layer?.material)renderer.material=layer.material;
      Object.assign(renderer,{maps:{},textureSets:{},sourceMaterials:{},modeling:null,deliveredAtlas:true});
    }
    stage(j,'路径追踪渲染冻结修订');
    let trace=renderPathTrace, nativeFallback;
    if(j.nativeTrace){
      const native=await import('./native-trace.mjs');
      const missing=native.nativeLimitations(renderer);
      if(missing.length){
        nativeFallback=missing.join('、');
        stage(j,'原生渲染暂不支持'+nativeFallback+'，本帧使用标准渲染器');
      }else trace=native.renderNativeFrame;
    }
    const options={glassMaps,signal,pngFile,exrFile:path.join(pending,'render.exr'),
      previewJob:{project:j.projectId,id:j.id},
      onDenoise:()=>{stage(j,'OIDN · 正在降噪');update(j,{progress:{phase:'denoise'}});},
      onFallback:()=>{stage(j,'显卡不可用，正在用 CPU 重新渲染');update(j,{progress:{phase:'fallback'}});},
      onSample:sample=>{
        if(!signal?.aborted)update(j,{progress:{phase:'sample',sample,total:settings.samples}});
      }
    };
    let result;
    try{result=await trace(renderer,files,options);}
    catch(error){
      // Embedded channel formats are known only after parsing the baked GLB.
      if(trace===renderPathTrace||signal.aborted||!error.message.includes('默认渲染器')||
         !/需要默认渲染器|请使用默认渲染器/.test(error.message.split('。可去掉')[0]))throw error;
      nativeFallback=error.message.split('。可去掉')[0];
      stage(j,'本帧使用标准渲染器，'+nativeFallback);
      result=await renderPathTrace(renderer,files,options);
    }
    if(nativeFallback)result.textureSampling={...result.textureSampling,nativeFallback};
    if(renderer.deliveredAtlas)await fsp.rm(path.join(pending,'udim.glb'),{force:true});
    const publication={action:'finish',revision:doc.revision,settings,scene,bookmark,
      worker:{camera:result.camera,samples:result.samples,oidn:result.oidn,textureSampling:result.textureSampling,pngSha256:result.stagedPng.sha256,exrSha256:result.exrSha256},
      proof
    };
    if(doc.modeling)validateModelState(doc.modeling);
    const bakes=report?[frozenPaintBake(doc,report,input,binding)]:[];
    for(const [name,{report}] of Object.entries(textureSetBakes??{})){
      const scoped=textureSetDocument(doc,name);
      bakes.push(frozenPaintBake(scoped,report,path.join(input,setBakeDirectory(name)),paintBinding(scoped)));
    }
    render=await publishPathTraceOutput({pending,destination:out,render:publication,bakes,
      inputs:[...documentPaintChecks(doc),{file:model.file,sha256:model.sha256,
        changed:'登记模型在出图过程中变化'}]},{signal});
  }finally{await fsp.rm(pending,{recursive:true,force:true});}
  signal?.throwIfAborted();
  return render;
}

async function renderExternalFrame(j,doc,{folder,stage,renderExtension,runProcess,signal,...inputs}){
  const pending=await fsp.mkdtemp(path.join(folder,'external-'));
  const scene=path.join(pending,'scene.glb'),png=path.join(pending,'render.png');
  try{
    const {width,height,camera}=j.paintSettings;
    await writePaintGlb(doc,{...inputs,out:scene,stage,j,signal});
    stage(j,'外部渲染  '+j.extensionRenderer.id);
    const params={project:doc.id,revision:doc.revision,width,height,camera:camera??null,
      lighting:doc.paint.renderLighting??null,visibility:doc.paint.renderVisibility??{}};
    await renderExtension({scene,params,signal,accept:async input=>{
      stage(j,'核验外部渲染图像');
      await runProcess(j,paintToolsExecutable(),['aep-frame',input,png,String(width),String(height)]);
    }});
    await fsp.unlink(scene);
    const sha256=crypto.createHash('sha256').update(await fsp.readFile(png,{signal})).digest('hex');
    const render={extension:j.extensionRenderer.id,version:j.extensionRenderer.version,resolution:[width,height],
      fileFormat:'PNG',bitDepth:8,pngSpace:'srgb',sha256};
    await fsp.writeFile(path.join(pending,'validation.json'),JSON.stringify(render));
    signal.throwIfAborted();
    await fsp.rename(pending,path.join(folder,'external-render'));
    return render;
  }finally{await fsp.rm(pending,{recursive:true,force:true});}
}

export async function runPaintJob(j,doc,{renderExtension,stage,update,runProcess,getJob,reusableBakeJobIds,signal,snapshot}){
  stage(j,'核对登记模型、原 UV 与素材');
  const binding=await verifyPaint(doc,{signal}),folder=path.join(projectDir(doc.id),'jobs',j.id);
  const url=name=>`/api/projects/${doc.id}/jobs/${j.id}/files/${name}`;
  const finishOutput=output=>{
    signal?.throwIfAborted();
    const patch=callProjectStorage(projectDir(doc.id),'job-finish-output',{
      projectId:doc.id,jobId:j.id,revision:doc.revision,output
    });
    if(patch.error)throw Error(patch.error);
    return patch;
  };
  const run=async(name,cfg,exe,args,options)=>{
    const file=path.join(folder,name+'.json');atomic(file,cfg);
    await runProcess(j,exe,[...args,file],options);
  };
  const archiveTextureInputs=(preview,root)=>({
    root,previewId:preview.id,preset:j.texturePreset,bake:preview.paintReport,textureSetBakes:preview.textureSetBakes,
    unusedTextureSets:preview.unusedTextureSets
  });
  async function packArchive(out,textures,delivery){
    const progress='ARACHNE_ARCHIVE_STAGE ',summary='ARACHNE_ARCHIVE_RESULT ';
    let result;
    await run('archive-config',{snapshot,assetRoot:path.join(projectDir(doc.id),'assets'),out,textures,delivery},
      paintToolsExecutable(),['pack-workbench-project'],{onLine:line=>{
        if(line.startsWith(progress))stage(j,line.slice(progress.length));
        else if(line.startsWith(summary))result=JSON.parse(line.slice(summary.length));
      }});
    if(!result)throw Error('交付包工具未返回核验结果');
    return result;
  }
  if(j.type==='paint-glb-export'){
    const preview=getJob(doc.id,j.paintPreviewId);
    const input=await checkPaintPreview(doc,preview,{binding,signal});
    const model=await (await import('./viewport.mjs')).registeredViewportModel(doc,{signal});
    const out=path.join(folder,'model.glb'),pending=out+'.tmp';
    try{
      const {sha256,udimAtlases}=await writePaintGlb(doc,{bake:preview.paintReport,textureSetBakes:preview.textureSetBakes,input,model,out:pending,stage,j,run,signal});
      const published=finishOutput({kind:'glb',sha256});
      update(j,udimAtlases?{...published,udimAtlases}:published);
    }finally{fs.rmSync(pending,{force:true});}
    return;
  }
  if(['paint-backup','paint-texture-export'].includes(j.type)){
    const withTextures=j.type==='paint-texture-export';
    const out=path.join(folder,withTextures?'textures':'backup');
    stage(j,withTextures?'核对 4K 贴图并打包工程':'保存可编辑工程副本');
    let output;
    try{
      let textures;
      if(withTextures){
        const preview=getJob(doc.id,j.paintPreviewId);
        const input=await checkPaintPreview(doc,preview,{binding,signal});
        textures=archiveTextureInputs(preview,input);
      }
      const {portable}=await packArchive(out,textures);
      output=finishOutput({kind:withTextures?'textures':'backup',portable});
    }catch(error){
      fs.rmSync(path.join(out,'project.zip'),{force:true});
      throw error;
    }finally{
      fs.rmSync(path.join(out,'.archive-assets'),{recursive:true,force:true});
    }
    update(j,output);
    return;
  }
  if(j.type==='paint-preview'||j.type==='paint-draft'||j.type==='paint-render'){
    if(modelFingerprint(doc))stage(j,'准备建模后的涂装表面与遮挡');
    const out=path.join(folder,'paint'),draft=j.type==='paint-draft',previous=draft?[]:reusableBakeJobIds(doc.id,doc.revision);
    const renderVisibility=j.type==='paint-render'&&!renderExtension&&doc.source.format==='glb'?renderScope(doc.paint).visibility??{}:undefined;
    const layer=j.type==='paint-render'?resolveViewLayer(doc,j.paintSettings.viewLayer):null;
    const model=j.type==='paint-render'?await (await import('./viewport.mjs')).registeredViewportModel(doc,{
      signal,renderVisibility:layer?.objects?[renderVisibility??{},layer.objects]:renderVisibility
    }):null;
    if(model&&doc.modeling?.steps?.length&&doc.modeling.modelSha256!==model.sha256)
      throw Error('工程建模绑定与登记模型不一致');
    const unused=draft?[]:(await unusedTextureSlots(doc)).filter(name=>Object.hasOwn(doc.paint.textureSets??{},name));
    const hidden=new Set([...(model?.hiddenMaterials??[]),...unused]);
    const override=layer?.material;
    if(override){
      if(unused.includes(override))throw Error('视图层覆盖材质「'+override+'」未指派给网格，请先重新指派或更换覆盖材质');
      // Only this stack contributes to the override, even if its original mesh is hidden.
      for(const name of [doc.source.material,...Object.keys(doc.paint.textureSets??{})])
        if(name===override)hidden.delete(name);else hidden.add(name);
    }
    const sets=draft?[]:Object.keys(doc.paint.textureSets??{}).filter(name=>!hidden.has(name));
    const total=sets.length+Number(!hidden.has(doc.source.material));
    const reusedTextureSets=[];
    // A verified projection is shareable only during this bake. Each material
    // still builds its own surface, masks, report and publishable cache.
    const projectionBatch=total>1?new Map():undefined;
    let completed=0;
    const bakeProgress=()=>({phase:'bake',completed,total});
    async function bakeStack(scoped,output,key,probe){
      signal?.throwIfAborted();
      const name=scoped.source.material,scopeBinding=probe?.binding??paintBinding(scoped);
      const fingerprint=probe?.fingerprint??paintBakeFingerprint(scoped,scopeBinding);
      const cached=probe?probe.cached:await copyReusablePaintBake(scoped,previous,fingerprint,output,{binding:scopeBinding,signal});
      if(cached){
        completed++;
        stage(j,'复用已验证的涂装贴图 '+name,bakeProgress());
        // A verified slot needs neither projection geometry nor a new worker input.
        reusedTextureSets.push(name);
        if(scoped===doc)update(j,{reusedPaintBake:{jobId:cached.id,revision:cached.revision}});
        return cached.report;
      }
      const geometry=await preparePaintGeometry(scoped,{signal,frozen:true,projectionBatch});
      const compose={...paintInput(scoped,scopeBinding),source:geometry.source,surfaceSources:geometry.surfaceSources,
        out:output,draft,bakeFingerprint:fingerprint};
      const bakeStage=(draft?'生成 1K 试算':'合成八通道并写回原 UV')+' · '+name;
      await bakeMaterialStack(compose,path.join(folder,key+'.json'),(exe,args,options)=>runProcess(j,exe,args,options),{
        signal,onRasterize:()=>stage(j,'合成引用的图像文档 '+name,bakeProgress()),onBake:()=>stage(j,bakeStage,bakeProgress())
      });
      const result=await paintBakeFiles({action:'produced',folder:output,
        ...bakeExpectation(scoped,draft,scopeBinding,fingerprint)},{signal});
      completed++;
      return result;
    }
    const report=hidden.has(doc.source.material)?undefined:await bakeStack(doc,out,'paint-input'),textureSetBakes={};
    if(!draft){
      const prepared=await copyReusablePaintSets(doc,sets,previous,out,signal);
      for(const name of sets){
        const directory=setBakeDirectory(name);
        const secondary=await bakeStack(textureSetDocument(doc,name),path.join(out,directory),'paint-set-'+path.basename(directory),prepared?.get(name));
        textureSetBakes[name]={directory,report:secondary};
      }
    }
    stage(j,'核对烘焙结果',bakeProgress());
    await verifyPaint(doc,{signal});
    const extra=Object.keys(textureSetBakes).length?{textureSetBakes}:{};
    if(unused.length)extra.unusedTextureSets=unused;
    if(reusedTextureSets.length)extra.reusedTextureSets=reusedTextureSets;
    if(model&&renderExtension){
      const render=await renderExternalFrame(j,doc,{folder,stage,renderExtension,runProcess,signal,
        model,bake:report,textureSetBakes,input:out,run});
      update(j,{paintReport:report,...extra,render,renderUrl:url('external-render/render.png'),
        validationUrl:url('external-render/validation.json')});
      return;
    }
    if(model){
      const render=await renderPaintFrame(j,doc,{model,report,textureSetBakes,input:out,out:path.join(folder,'path-tracing'),binding,stage,update,signal});
      update(j,{...(report?{paintReport:report}:{}),...extra,render,renderUrl:url('path-tracing/render.png'),validationUrl:url('path-tracing/validation.json'),
        ...(render.exrSha256?{outputUrl:url('path-tracing/render.exr'),outputSha256:render.exrSha256}:{})});
      return;
    }
    update(j,{paintReport:report,...extra,colorUrl:url('paint/f_16xl_BaseColor.png'),baseUrl:url('paint/base.png'),
      materialUrls:Object.fromEntries(channels.filter(k=>k!=='color').map(k=>[k,url('paint/'+channelSpecs[k].file)])),
      baseMaterialUrls:Object.fromEntries(channels.filter(k=>k!=='color').map(k=>[k,url('paint/base-'+k+'.png')])),
      coverageUrl:url('paint/coverage.png'),validationUrl:url('paint/report.json')});return;
  }
  if(j.type!=='paint-export')throw Error('不支持的涂装任务');
  const preview=getJob(doc.id,j.paintPreviewId),input=await checkPaintPreview(doc,preview,{binding,signal});
  const pending=await fsp.mkdtemp(path.join(folder,'delivery-'));
  try{
    const bake=preview.paintReport;
    const model=await (await import('./viewport.mjs')).registeredViewportModel(doc,{signal});
    const modelFile=path.join(pending,'model.glb');
    const {sha256:modelSha256,activeChannels,udimAtlases}=await writePaintGlb(doc,{bake,textureSetBakes:preview.textureSetBakes,input,model,out:modelFile,stage,j,run,signal});
    const render=await renderPaintFrame(j,doc,{model,report:bake,textureSetBakes:preview.textureSetBakes,input,out:path.join(pending,'frame'),binding,stage,update,signal});
    stage(j,'核对模型、材质、贴图与渲染并打包');
    await packArchive(pending,archiveTextureInputs(preview,input),{
      confirmedAt:j.paintConfirmedAt,material:doc.source.material,modelSha256,sourceGlbSha256:model.sha256,
      uvSha256:model.uvSha256,activeChannels
    });
    const published=finishOutput({kind:'delivery',staging:path.basename(pending),sha256:modelSha256,render});
    update(j,udimAtlases?{...published,udimAtlases}:published);
  }finally{await fsp.rm(pending,{recursive:true,force:true});}
}

// A mark on a secondary material uses the same surface projector, then keeps
// its alpha in that material's own UV space. Its mesh and source PNG stay editable.
export async function placeSourceMark(doc,{revision,name,image,projector},{signal}={}){
  if(Object.hasOwn(doc.paint.textureSets??{},name))throw Error('此槽已使用纹理集，请在纹理集中绘制蒙版');
  if(revision!==doc.revision)throw revisionError(doc);
  if(doc.source.format!=='glb'||doc.source.material===name||!(await renderSceneObjects(doc)).materials.includes(name)||!asset(doc,image))
    throw Error('请选择原生 GLB 的附属材质和工程中的 PNG');
  checkProjector(projector);
  return withPaintAssetStage(doc,async scratch=>{
    const input=path.join(scratch,'input.json'),output=path.join(scratch,'mark.png');
    atomic(input,{model:doc.source.reviewSource,steps:doc.modeling?.steps||[],name,projector,image:assetPath(doc,image),output});
    let prepared;
    try{
      const {stdout}=await renderTextFile(paintToolsExecutable(),['prepare-source-mark',input,'--owned'],{signal,windowsHide:true});
      prepared=JSON.parse(stdout);
    }catch(error){signal?.throwIfAborted();throw Error(error.stderr?.trim()||'投影标记计算失败');}
    const png=stagedPaintAsset(doc,scratch,prepared,name+' · 标记覆盖');
    signal?.throwIfAborted();
    return writePaintAsset(doc,revision,png,'投放材质标记',next=>{
      next.paint.sourceMaterials??={};
      next.paint.sourceMaterials[name]={...next.paint.sourceMaterials[name],mark:{image,coverage:png.entry.id,projector}};
      pinSurfaceInputs(next);
      validate(next);
    }).document;
  });
}
