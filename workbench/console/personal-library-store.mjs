import path from 'node:path';
import crypto from 'node:crypto';
import {constants as bufferLimits} from 'node:buffer';
import {spawnSync} from 'node:child_process';
import {libraryDependencies,libraryOperation} from './public/paint-library.mjs';
import {applyPlacedMaterial} from './paint.mjs';
import {captureSmartMaterial,applySmartMaterial} from './smart-material.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

const failure=(message,status=400,extra={})=>Object.assign(Error(message),{status,...extra});
function libraryTool(command,request,maxBuffer){
  const result=spawnSync(paintToolsExecutable(),[command],{
    input:JSON.stringify(request),maxBuffer,windowsHide:true
  });
  if(result.error)throw result.error;
  if(result.status!==0)throw failure(result.stderr.toString('utf8').trim()||'无法处理个人库文件');
  return JSON.parse(result.stdout.toString('utf8'));
}
const key=value=>{if(typeof value!=='string'||!/^[\w-]{1,100}$/.test(value))throw failure('资源编号无效');return value;};
export function createPersonalLibrary({root,readProject,projectFolder,commitProject,validatePaint}){
  const index=path.join(root,'index.json'),blobs=path.join(root,'assets'),presets=path.join(root,'presets');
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
    key(resourceId);
    const captured=kind==='smartMaterials'?captureSmartMaterial(doc.paint,resourceId):null;
    const preset=captured?.preset;
    const graphResource=kind==='materials'||kind==='brushes';
    const sourceRecord=preset?.layers[0]??(graphResource?doc.paint[kind]?.[resourceId]:undefined);
    const dependencies=captured?.dependencies??
      (sourceRecord?libraryDependencies(kind,sourceRecord.graph,doc.paint.assets):[]);
    const id=crypto.randomUUID();
    const capture={id,kind,resourceId,name,sourceRecord,dependencies,assets:doc.paint.assets,
      updated:new Date().toISOString(),smartLayers:preset?.layers.map(layer=>({kind:layer.kind,visible:layer.visible,color:layer.values?.color}))};
    return indexOperation('save',{revision,capture,source:path.join(projectFolder(doc.id),'assets'),destination:blobs,
      ...(preset?{preset:{path:path.join(presets,id+'.json'),text:JSON.stringify(preset)}}:{})});
  }
  function importResource({projectId,projectRevision,revision,id,placement}){
    const doc=project(projectId,projectRevision);
    const {kind,name,graph,copies,preset,resourceId:copyId}=indexOperation('import',{revision,id,existing:doc.paint.assets,presets,
      placement:placement!==undefined,placementIsObject:!!placement&&typeof placement==='object',copyId:crypto.randomUUID()});
    let resourceId=copyId,layerId;
    const document=commitProject(doc.id,projectRevision,next=>{
      for(const asset of copies)next.paint.assets[asset.id]??=structuredClone(asset);
      if(preset){
        resourceId=applySmartMaterial(next.paint,preset,name,placement);
        validatePaint(next);
      }else if(kind!=='images')libraryOperation(next.paint,{library:kind,id:resourceId,action:'create',patch:{name,graph}});
      if(placement&&kind==='materials')layerId=applyPlacedMaterial(next,resourceId,placement);
      if(copies.length)libraryTool('personal-library-files',{source:blobs,destination:path.join(projectFolder(doc.id),'assets'),assets:copies},64*1024);
      return next;
    },preset?'应用智能材质':placement?'导入个人材质并创建填充层':'从个人库导入独立资源副本');
    return {document,resource:{kind,id:resourceId},...(layerId?{layerId}:{})};
  }
  function update({revision,id,patch}){
    return indexOperation('update',{revision,id,patch:patch??null,updated:new Date().toISOString()});
  }
  function rename({revision,id,name}){return update({revision,id,patch:{name}});}
  const remove=({revision,id})=>indexOperation('remove',{revision,id});
  const assetFile=(id,assetId)=>indexOperation('asset',{directory:blobs,id,assetId});
  return {read,save,importResource,rename,update,remove,assetFile};
}
