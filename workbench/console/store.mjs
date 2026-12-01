import {dataDirectory} from './release-paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {clone,validate} from './public/model.mjs';
import {resolveSource,portableSource,workspacePathLayout} from './workspace-paths.mjs';
import {listProjectRecords,readProjectRecord,publishNewProject,recoverProjectTransaction} from './project-transaction.mjs';
import {copyProjectAssets} from './file-fingerprint.mjs';
import {commitProjectRevision,listProjectHistory,restoreProjectHistory,saveRestoredProject,pruneHistorySnapshots} from './project-history-store.mjs';

export const ROOT=path.dirname(fileURLToPath(import.meta.url));
export const DATA=dataDirectory(ROOT);
const projects=path.join(DATA,'projects');
fs.mkdirSync(projects,{recursive:true});
const portableDocument=doc=>({...doc,source:portableSource(doc.source)});
export const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
export {replaceJsonFile as atomic} from './project-transaction.mjs';
const projectIdPattern=/^[\w-]{1,100}$/;
export function projectDir(id){
  if(!projectIdPattern.test(id))throw Error('工程 ID 无效');
  return path.join(projects,id);
}
const projectFile=id=>path.join(projectDir(id),'project.json');
export function projectFileVersion(id){
  recoverProjectTransaction(projectDir(id));
  const stat=fs.statSync(projectFile(id),{bigint:true,throwIfNoEntry:false});
  return stat?.isFile()?`${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`:null;
}
export function read(id){
  return readProjectRecord(projects,id,workspacePathLayout());
}
export function list({includeSource=false}={}){
  return listProjectRecords(projects,includeSource);
}
function finishRevision(folder,{index,logWarning}){
  pruneHistorySnapshots(folder,index);
  if(logWarning)console.warn('工程已保存，无法写入操作日志',logWarning);
}
export function commit(id,expected,mutator,summary){
  const before=read(id);if(expected!==before.revision){const e=Error('项目已被修改，请读取最新版本再操作');e.status=409;throw e;}
  const next=mutator(clone(before));validate(next);
  const folder=projectDir(id),updated=new Date().toISOString();
  const saved=commitProjectRevision(folder,before,next,updated,{summary});
  next.revision=saved.revision;next.updated=updated;
  finishRevision(folder,saved);
  return next;
}
export function projectHistory(id){return listProjectHistory(projectDir(id),read(id));}
export function travel(id,expected,direction,steps=1){
  const p=read(id);if(expected!==p.revision){const e=Error('版本已改变');e.status=409;throw e;}
  const folder=projectDir(id),result=restoreProjectHistory(folder,p,direction,steps,new Date().toISOString());
  if(!result)return p;
  const {restored,index}=result;
  validate(restored);
  finishRevision(folder,saveRestoredProject(folder,restored,index,{summary:direction,...(steps>1?{steps}:{})}));
  return restored;
}
export async function forkProject(sourceId,snapshot,name,prepareAssets){
  const sourceDir=projectDir(sourceId);
  const id=crypto.randomUUID(),doc=clone(snapshot);
  delete doc.strokeSaveReceipts;
  doc.id=id;doc.name=name;doc.revision=0;doc.updated=new Date().toISOString();doc.source=resolveSource(doc.source);
  validate(doc);
  const assets=Object.values(doc.assets).map(({file,sha256})=>({
    file:path.basename(file),sha256,sidecar:true,changed:'基线素材不完整或已改变',
  }));
  const stage=fs.mkdtempSync(path.join(projects,'.new-project-'));
  try{
    const folder=path.join(stage,'assets');
    fs.mkdirSync(folder);
    await copyProjectAssets(path.join(sourceDir,'assets'),folder,assets);
    if(prepareAssets)await prepareAssets(folder);
    publishNewProject(projects,path.basename(stage),portableDocument(doc));
    return doc;
  }catch(error){
    fs.rmSync(stage,{recursive:true,force:true});
    throw error;
  }
}
