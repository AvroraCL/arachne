import fs from 'node:fs';
import path from 'node:path';
import {workspacePathLayout} from './workspace-paths.mjs';
import {imageAdjustments} from './public/image-adjustments.mjs';
import {callProjectFileKernel,invalidProjectTransaction} from './project-transaction.mjs';

const adjustments=Object.fromEntries(Object.entries(imageAdjustments).map(([key,{label,filter}])=>[key,{label,filter:!!filter}]));
const options=()=>({layout:workspacePathLayout(),adjustments});
const invalid=()=>Object.assign(Error('工程历史记录无法读取，已保存的工程内容仍可打开'),{status:422,code:'EINVALIDHISTORY'});
function history(folder,operation,request){
  const result=callProjectFileKernel(folder,'history_call',operation,Buffer.from(JSON.stringify(request)),
    bytes=>JSON.parse(bytes.toString('utf8')));
  if(result===undefined)throw invalid();
  if(result?.saveError==='pending')throw invalidProjectTransaction();
  if(result?.saveError==='write')throw Error('无法写入或恢复工程保存记录');
  if(result?.error)throw Error(result.error);
  return result;
}

export const appendProjectHistory=(folder,before,after)=>history(folder,0,[options(),before,after]);

export function storedProjectHistory(index){
  return {version:2,undo:[],redo:[],snapshots:{undo:index.undo,redo:index.redo}};
}

export function listProjectHistory(folder,current){
  const index=history(folder,1,null)??history(folder,1,[current,adjustments]);
  return {revision:current.revision,...index};
}
export const restoreProjectHistory=(folder,current,direction,steps=1,updated=null)=>
  history(folder,2,[options(),current,direction,steps,updated]);

export const commitProjectRevision=(folder,before,after,updated,operation)=>
  history(folder,4,[options(),before,after,updated,operation]);

export const saveRestoredProject=(folder,document,index,operation)=>
  history(folder,5,[workspacePathLayout(),document,index,operation]);

export function pruneHistorySnapshots(folder,index){
  try{
    history(folder,3,[index,fs.readdirSync(path.join(folder,'history-snapshots'))]);
  }catch(error){if(error.code!=='ENOENT')console.warn('无法清理已移出撤销历史的快照',error.code);}
}
