import {dataDirectory} from './release-paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {unifyProjectImageColors} from './public/image-color-spaces.mjs';
import {callProjectStorage,replaceJsonFile} from './project-transaction.mjs';
import {resolveSource,portableSource,workspacePathLayout} from './workspace-paths.mjs';
import {listProjectRecords,readProjectRecord,readProjectRecordBytes,readProjectSnapshotRecord,readProjectRevision,publishNewProject,recoverProjectTransaction} from './project-transaction.mjs';
import {prepareProjectFork} from './file-fingerprint.mjs';
import {commitProjectRevision,listProjectHistory,moveProjectHistory} from './project-history-store.mjs';

export const ROOT=path.dirname(fileURLToPath(import.meta.url));
export const DATA=dataDirectory(ROOT);
const projects=path.join(DATA,'projects');
fs.mkdirSync(projects,{recursive:true});
export {replaceJsonFile as atomic} from './project-transaction.mjs';
const projectIdPattern=/^[\w-]{1,100}$/;
export function projectDir(id){
  if(!projectIdPattern.test(id))throw Error('工程 ID 无效');
  return path.join(projects,id);
}
const projectFile=id=>path.join(projectDir(id),'project.json');
const draftFile=id=>path.join(projectDir(id),'project-draft.json');
const usesRecoveryDraft=doc=>doc.workflowType==='pbr_paint';

export function readProjectCheckpoint(id){
  const {revision,savedAt}=checkpoint(id,'read-formal',id);
  return {revision,savedAt:Number.isFinite(Date.parse(savedAt))?savedAt:fs.statSync(projectFile(id)).mtime.toISOString()};
}

function checkpoint(id,operation,request){
  const result=callProjectStorage(projectDir(id),operation,request);
  switch(result.error){
    case 'missing': throw Object.assign(Error('找不到该工程'),{status:404});
    case 'document': throw Object.assign(Error('工程文件损坏，无法读取保存记录'),{status:422});
    case 'workflow': throw Object.assign(Error('制作操作不存在'),{status:404});
    case 'source': throw Error('登记路径无效或越出工作区');
  }
  if(result.conflict!==undefined)
    throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:result.conflict});
  return result;
}

export function saveProjectCheckpoint(id,expected){
  const valid=Number.isSafeInteger(expected)&&expected>=0;
  const {revision,savedAt,cleanupWarning}=checkpoint(id,'publish-formal',
    [id,valid?expected:null,new Date().toISOString(),workspacePathLayout()]);
  if(cleanupWarning)console.warn('工程已保存，无法清理恢复草稿',cleanupWarning);
  return {revision,savedAt};
}
function projectFileState(id){
  recoverProjectTransaction(projectDir(id));
  const options={bigint:true,throwIfNoEntry:false};
  const draft=fs.statSync(draftFile(id),options);
  const stat=draft??fs.statSync(projectFile(id),options);
  return stat?.isFile()?{version:`${draft?'draft':'formal'}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,size:stat.size}:null;
}
export function projectFileVersion(id){
  return projectFileState(id)?.version??null;
}
export function read(id){
  return readProjectRecord(projects,id,workspacePathLayout());
}

// Share one parsed document across nearby read-only workbench requests.
const previewDocumentLimit=32n*1024n*1024n;
let previewProject=null,previewExpires;
function retainPreviewProject(snapshot){
  previewProject=snapshot;
  clearTimeout(previewExpires);
  previewExpires=setTimeout(()=>{previewProject=null;},5000).unref();
}
export function readPreviewProject(id){
  // Callers treat this document as read-only. Commits and history use a fresh read.
  const state=projectFileState(id),version=state?.version??null;
  if(previewProject?.id===id&&previewProject.version===version){
    retainPreviewProject(previewProject);
    return previewProject;
  }
  previewProject=null;
  clearTimeout(previewExpires);
  const snapshot={id,version,document:read(id)};
  // A second process can replace the draft during the native read.
  if(snapshot.document.workflowType==='pbr_paint'&&state&&state.size<=previewDocumentLimit&&projectFileVersion(id)===version)
    retainPreviewProject(snapshot);
  return snapshot;
}
export function readProjectBytes(id){
  return readProjectRecordBytes(projects,id,workspacePathLayout());
}
export function readProjectSnapshot(id){
  return readProjectSnapshotRecord(projects,id,workspacePathLayout());
}
export function currentProjectRevision(id){
  return readProjectRevision(projects,id,workspacePathLayout());
}
export function list({includeSource=false}={}){
  return listProjectRecords(projects,includeSource);
}
function finishRevision({logWarning,pruneWarning}){
  if(pruneWarning)console.warn('无法清理已移出撤销历史的快照',pruneWarning);
  if(logWarning)console.warn('工程已保存，无法写入操作日志',logWarning);
}
const settingsFile=path.join(DATA,'workbench-settings.json');
let retainedHistory=null;
function historyLimit(){
  const file=fs.statSync(settingsFile,{bigint:true,throwIfNoEntry:false});
  if(!file){retainedHistory=null;return 50;}
  const version=`${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
  if(retainedHistory?.version===version)return retainedHistory.limit;
  const profile=callProjectStorage(DATA,'load-settings',null);
  // Keep existing history when a damaged preference file cannot supply its limit.
  const limit=profile.error?1000:profile.settings?.preferences.historyLimit??50;
  retainedHistory={version,limit};
  return limit;
}
export function commit(id,expected,mutator,summary,weldStart){
  return commitCurrent(read(id),expected,mutator,summary,weldStart);
}
// Use a document read after the caller's last await. Native storage rechecks
// the expected revision on disk before publishing the edit.
export function commitCurrent(before,expected,mutator,summary,weldStart){
  if(expected!==before.revision){const e=Error('项目已被修改，请读取最新版本再操作');e.status=409;throw e;}
  const next=mutator(structuredClone(before));
  const folder=projectDir(before.id),updated=new Date().toISOString();
  const saved=commitProjectRevision(folder,expected,next,updated,{summary},usesRecoveryDraft(before),historyLimit(),weldStart);
  next.revision=saved.revision;next.updated=updated;
  finishRevision(saved);
  return next;
}
export function upgradeProjectImageColors(id){
  const doc=read(id);
  if(doc.workflowType!=='pbr_paint')throw Error('请选择涂装工程');
  if(doc.paint.workingColorSpace!==undefined)return doc;
  unifyProjectImageColors(doc.paint);
  // This format upgrade preserves the authored revision and both history stacks.
  replaceJsonFile(draftFile(id),{...doc,source:portableSource(doc.source)});
  return doc;
}
export function projectHistory(id,current=read(id)){return listProjectHistory(projectDir(id),current,historyLimit());}
export async function historySnapshotUsage(id){
  const folder=path.join(projectDir(id),'history-snapshots');
  let files;
  try{files=await fs.promises.readdir(folder,{withFileTypes:true});}
  catch(error){if(error.code==='ENOENT')return {bytes:0};throw error;}
  let bytes=0;
  for(const file of files){
    if(!file.isFile()||!/^[a-f0-9]{64}\.json\.gz$/.test(file.name))continue;
    try{bytes+=(await fs.promises.stat(path.join(folder,file.name))).size;}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return {bytes};
}
export function travel(id,expected,direction,steps=1){
  const result=moveProjectHistory(projectDir(id),id,expected,direction,steps,new Date().toISOString(),historyLimit());
  finishRevision(result);
  return result.restored;
}
export async function forkProject(sourceId,snapshot,name,{prepareAssets,copyPaintAssets=false,paintAssetsSource,restoredPaintSource,restoreCheck}={}){
  const sourceAssets=path.join(projectDir(sourceId),'assets');
  const source=resolveSource(snapshot.source);
  const {document,stage}=await prepareProjectFork(projects,{
    sourceAssets,snapshot:{...snapshot,source:portableSource(source)},name,
    updated:new Date().toISOString(),copyPaintAssets,paintAssetsSource,restoredPaintSource,restoreCheck,draft:Boolean(prepareAssets)
  });
  if(stage){
    const folder=path.join(projects,stage);
    try{
      await prepareAssets(path.join(folder,'assets'));
      publishNewProject(projects,stage,document);
    }catch(error){
      fs.rmSync(folder,{recursive:true,force:true});
      throw error;
    }
  }
  document.source=source;
  return document;
}
