import path from 'node:path';
import crypto from 'node:crypto';
import {constants as bufferLimits} from 'node:buffer';
import {spawnSync} from 'node:child_process';
import {brushImageAssets,compileLibraryMaterial,evaluateBrushGraph,libraryOperation} from './public/paint-library.mjs';
import {applyPlacedMaterial} from './paint.mjs';
import {captureSmartMaterial,applySmartMaterial,smartMaterialAssets} from './smart-material.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

const kinds=['materials','brushes','images','smartMaterials'];
const failure=(message,status=400,extra={})=>Object.assign(Error(message),{status,...extra});
function libraryTool(command,request,maxBuffer){
  const result=spawnSync(paintToolsExecutable(),[command],{
    input:JSON.stringify(request),maxBuffer,windowsHide:true
  });
  if(result.error)throw result.error;
  if(result.status!==0)throw failure(result.stderr.toString('utf8').trim()||'无法处理个人库文件');
  return JSON.parse(result.stdout.toString('utf8'));
}
function fileOperation(operation,fields){
  return libraryTool('personal-library-files',{operation,...fields},
    operation==='readPreset'?bufferLimits.MAX_STRING_LENGTH:64*1024);
}
const key=value=>{if(typeof value!=='string'||!/^[\w-]{1,100}$/.test(value))throw failure('资源编号无效');return value;};
export function createPersonalLibrary({root,readProject,projectFolder,commitProject,validatePaint}){
  const index=path.join(root,'index.json'),blobs=path.join(root,'assets');
  const presetFile=id=>path.join(root,'presets',key(id)+'.json');
  function indexOperation(operation,fields={}){
    const reply=libraryTool('personal-library-index',{[operation]:{path:index,...fields}},bufferLimits.MAX_STRING_LENGTH);
    if(reply.error)throw failure(reply.error,reply.status,{currentRevision:reply.currentRevision});
    return reply.value;
  }
  const read=()=>indexOperation('read');
  function project(id,revision){const doc=readProject(key(id));if(doc.workflowType!=='pbr_paint')throw failure('请选择涂装工程');if(doc.revision!==revision)throw failure('工程修订已变化',409,{currentRevision:doc.revision});return doc;}
  function save({projectId,projectRevision,revision,kind,resourceId,name}){
    indexOperation('checkSave',{revision});
    const doc=project(projectId,projectRevision);
    if(!kinds.includes(kind))throw failure('资源类型无效');
    key(resourceId);
    const preset=kind==='smartMaterials'?captureSmartMaterial(doc.paint,resourceId):null;
    const source=preset?.layers[0]||(kind==='images'?doc.paint.assets[resourceId]:doc.paint[kind]?.[resourceId]);
    if(!source)throw failure('项目资源不存在',404);
    const entry={id:crypto.randomUUID(),kind,name:name??source.name,assets:{},updated:new Date().toISOString()},dependencies=new Set();
    if(preset){
      entry.layerCount=preset.layers.length-1;
      entry.color=preset.layers.find(layer=>layer.kind==='fill'&&layer.visible)?.values.color||'#808080';
      for(const id of smartMaterialAssets(preset))dependencies.add(id);
    }else if(kind==='images'){
      entry.image=resourceId;dependencies.add(resourceId);
    }else{
      entry.graph=structuredClone(source.graph);
      if(kind==='materials'){
        compileLibraryMaterial(entry.graph,doc.paint.assets);
        for(const node of entry.graph.nodes)if(node.type==='image'&&node.params.asset)dependencies.add(node.params.asset);
      }else{
        evaluateBrushGraph(entry.graph);
        for(const id of brushImageAssets(entry.graph,doc.paint.assets))dependencies.add(id);
      }
    }
    for(const id of dependencies){
      const asset=doc.paint.assets[id];
      if(!asset)throw failure('材质图片依赖不存在');
      entry.assets[id]=structuredClone(asset);
    }
    return indexOperation('save',{revision,entry,source:path.join(projectFolder(doc.id),'assets'),destination:blobs,
      ...(preset?{preset:{path:presetFile(entry.id),text:JSON.stringify(preset)}}:{})});
  }
  function importResource({projectId,projectRevision,revision,id,placement}){
    const entry=indexOperation('get',{revision,id}),doc=project(projectId,projectRevision),copies=[];
    if(placement!==undefined&&(!['materials','smartMaterials'].includes(entry.kind)||!placement||typeof placement!=='object'))
      throw failure('材质的放置位置无效');
    for(const asset of Object.values(entry.assets)){
      const existing=doc.paint.assets[asset.id];
      if(existing&&(existing.sha256!==asset.sha256||existing.file!==asset.file))throw failure('项目素材编号冲突');
      copies.push(entry.kind==='images'?{...asset,name:entry.name}:asset);
    }
    let resourceId=entry.kind==='images'?entry.image:crypto.randomUUID(),preset,layerId;
    if(entry.kind==='smartMaterials'){
      preset=fileOperation('readPreset',{path:presetFile(entry.id),sha256:entry.presetSha256});
    }
    const document=commitProject(doc.id,projectRevision,next=>{
      for(const asset of copies)next.paint.assets[asset.id]??=structuredClone(asset);
      if(preset){
        resourceId=applySmartMaterial(next.paint,preset,entry.name,placement);
        validatePaint(next);
      }else if(entry.kind!=='images')libraryOperation(next.paint,{library:entry.kind,id:resourceId,action:'create',patch:{name:entry.name,graph:structuredClone(entry.graph)}});
      if(placement&&entry.kind==='materials')layerId=applyPlacedMaterial(next,resourceId,placement);
      if(copies.length)fileOperation('copy',{source:blobs,destination:path.join(projectFolder(doc.id),'assets'),assets:copies});
      return next;
    },preset?'应用智能材质':placement?'导入个人材质并创建填充层':'从个人库导入独立资源副本');
    return {document,resource:{kind:entry.kind,id:resourceId},...(layerId?{layerId}:{})};
  }
  function update({revision,id,patch}){
    return indexOperation('update',{revision,id,patch:patch??null,updated:new Date().toISOString()});
  }
  function rename({revision,id,name}){return update({revision,id,patch:{name}});}
  const remove=({revision,id})=>indexOperation('remove',{revision,id});
  const assetFile=(id,assetId)=>indexOperation('asset',{directory:blobs,id,assetId});
  return {read,save,importResource,rename,update,remove,assetFile};
}
