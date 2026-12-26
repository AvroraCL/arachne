import path from 'node:path';
import {constants as bufferLimits} from 'node:buffer';
import {spawnSync} from 'node:child_process';
import {libraryOperation} from './public/paint-library.mjs';
import {applyMaskPreset,applyPlacedMaterial,textureSetDocument} from './paint.mjs';
import {planPersonalCapture,applySmartMaterial} from './smart-material.mjs';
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
function fontCopies(preset,installed){
  return Object.entries(preset?.textFonts??{}).map(([id,source])=>({id,source,destination:installed?.[id]}));
}
export function createPersonalLibrary({root,readProject,projectFolder,commitProject,validatePaint}){
  const index=path.join(root,'index.json'),blobs=path.join(root,'assets'),presets=path.join(root,'presets');
  function indexOperation(operation,fields={}){
    const reply=libraryTool('personal-library-index',{[operation]:{path:index,...fields}},bufferLimits.MAX_STRING_LENGTH);
    if(reply.error)throw failure(reply.error,reply.status,{currentRevision:reply.currentRevision});
    return reply.value;
  }
  const read=()=>indexOperation('read');
  function project(id,revision){const doc=readProject(key(id));if(doc.workflowType!=='pbr_paint')throw failure('请选择涂装工程');if(doc.revision!==revision)throw failure('工程修订已变化',409,{currentRevision:doc.revision});return doc;}
  function save({projectId,projectRevision,revision,kind,resourceId,name,textureSet}){
    indexOperation('checkSave',{revision});
    const doc=project(projectId,projectRevision);
    key(resourceId);
    const {preset,...prepared}=planPersonalCapture(textureSetDocument(doc,textureSet).paint,kind,resourceId);
    // Object indices are local to a model. Keep provenance in the saved
    // preset, not in the public shelf metadata or the source layers.
    if(kind==='smartMaterials'&&preset.layers.some(layer=>layer.geometryMask))preset.geometryProjectId=doc.id;
    const capture={kind,resourceId,name,...prepared,fonts:fontCopies(preset),assets:doc.paint.assets,updated:new Date().toISOString()};
    return indexOperation('save',{revision,capture,source:path.join(projectFolder(doc.id),'assets'),
      destination:blobs,presets,preset});
  }
  function importResource({projectId,projectRevision,revision,id,placement,maskTarget,write=(next,edit)=>edit(next)}){
    const doc=project(projectId,projectRevision);
    const {kind,name,graph,assets,copies,preset,resourceId:copyId}=indexOperation('import',{revision,id,existing:doc.paint.assets,presets,
      placement:placement!==undefined,placementIsObject:!!placement&&typeof placement==='object'});
    const fonts=fontCopies(preset,doc.paint.textFonts);
    // Only change this import's decoded copy. Legacy presets without an
    // origin cannot safely identify objects in the destination project.
    const detachGeometry=kind==='smartMaterials'&&preset.geometryProjectId!==doc.id&&preset.layers.some(layer=>layer.geometryMask);
    if(detachGeometry)for(const layer of preset.layers)delete layer.geometryMask;
    let resourceId=copyId,layerId;
    const document=commitProject(doc.id,projectRevision,next=>{
      next.paint.assets=assets;
      if(preset){
        // Fonts are shared across texture sets just like the imported PNGs.
        if(fonts.length)next.paint.textFonts={...preset.textFonts,...next.paint.textFonts};
        write(next,view=>{
          if(kind==='smartMasks'){
            applyMaskPreset(view,maskTarget,preset);
            resourceId=maskTarget;
          }else resourceId=applySmartMaterial(view.paint,preset,name,placement);
        });
        validatePaint(next);
      }else if(kind!=='images')libraryOperation(next.paint,{library:kind,id:resourceId,action:'create',patch:{name,graph}});
      if(placement&&kind==='materials')write(next,view=>{layerId=applyPlacedMaterial(view,resourceId,placement);});
      if(copies.length||fonts.length)libraryTool('personal-library-files',{source:blobs,destination:path.join(projectFolder(doc.id),'assets'),assets:copies,fonts},64*1024);
      return next;
    },kind==='smartMasks'?'应用智能蒙版':preset?'应用智能材质':placement?'导入个人材质并创建填充层':'从个人库导入独立资源副本');
    return {document,resource:{kind,id:resourceId},...(layerId?{layerId}:{}),
      ...(detachGeometry?{notice:'已应用智能材质。原模型的几何蒙版已移除，请在当前模型上重新选择零件。'}:{})};
  }
  function update({revision,id,patch}){
    return indexOperation('update',{revision,id,patch:patch??null,updated:new Date().toISOString()});
  }
  function rename({revision,id,name}){return update({revision,id,patch:{name}});}
  const remove=({revision,id})=>indexOperation('remove',{revision,id});
  const assetFile=(id,assetId)=>indexOperation('asset',{directory:blobs,id,assetId});
  return {read,save,importResource,rename,update,remove,assetFile};
}
