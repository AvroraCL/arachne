import {workspacePathLayout} from './workspace-paths.mjs';
import {imageAdjustments} from './public/image-adjustments.mjs';
import {callProjectStorage,invalidProjectTransaction} from './project-transaction.mjs';

const adjustments=Object.fromEntries(Object.entries(imageAdjustments).map(([key,{label,filter}])=>[key,{label,filter:!!filter}]));
const options=()=>({layout:workspacePathLayout(),adjustments});
const invalid=()=>Object.assign(Error('工程历史记录无法读取，已保存的工程内容仍可打开'),{status:422,code:'EINVALIDHISTORY'});
function history(folder,operation,request){
  const result=callProjectStorage(folder,'history',[operation,request]);
  if(result===undefined)throw invalid();
  if(result?.saveError==='pending')throw invalidProjectTransaction();
  if(result?.saveError==='write')throw Error('无法写入或恢复工程保存记录');
  if(result?.readError==='missing')throw Object.assign(Error('找不到该工程'),{status:404,code:'ENOENT'});
  if(result?.readError==='document')throw Object.assign(Error('工程文件损坏，无法打开'),{status:422,code:'EINVALIDPROJECT'});
  if(result?.conflict!==undefined)
    throw Object.assign(Error(operation===5?'版本已改变':'项目已被修改，请读取最新版本再操作'),
      {status:409,currentRevision:result.conflict});
  if(result?.error)throw Error(result.error);
  return result;
}

export const appendProjectHistory=(folder,before,after)=>history(folder,0,[options(),before,after]);

export function storedProjectHistory(index){
  return {version:2,undo:[],redo:[],snapshots:{undo:index.undo,redo:index.redo}};
}

export function listProjectHistory(folder,current,limit=50){
  const index=history(folder,1,limit)??history(folder,1,[current,adjustments]);
  return {revision:current.revision,...index};
}
export const restoreProjectHistory=(folder,current,direction,steps=1,updated=null)=>
  history(folder,2,[options(),current,direction,steps,updated]);

export const commitProjectRevision=(folder,expected,after,updated,operation,draft=false,limit=50,weldStart)=>
  history(folder,4,[{...options(),draft,limit,weldStart},expected,after,updated,operation]);

export const moveProjectHistory=(folder,id,expected,direction,steps,updated,limit=50)=>
  history(folder,5,[{...options(),limit},id,expected??null,direction??null,steps,updated]);

export function pruneHistorySnapshots(folder,index){
  try{
    history(folder,3,index);
  }catch(error){if(error.code!=='ENOENT')console.warn('无法清理已移出撤销历史的快照',error.code);}
}
