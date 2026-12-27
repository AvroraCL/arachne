import {createHash} from 'node:crypto';
import {denseDrawing,drawingReceipt} from './public/drawing-receipt.mjs';
import {workspacePathLayout} from './workspace-paths.mjs';
import {callProjectStorage,invalidProjectTransaction,startDraftStorage} from './project-transaction.mjs';

const options=()=>({layout:workspacePathLayout()});
const invalid=()=>Object.assign(Error('工程历史记录无法读取，已保存的工程内容仍可打开'),{status:422,code:'EINVALIDHISTORY'});
function history(folder,operation,request,receipt=false){
  const result=receipt?callProjectStorage(folder,'travel-receipt',request)
    :callProjectStorage(folder,'history',[operation,request]);
  return historyResult(operation,result);
}
function historyResult(operation,result){
  // Older storage helpers return an empty envelope for unknown operations.
  if(result===undefined&&(operation===6||operation===9||operation===10))return null;
  if(result===undefined)throw invalid();
  if(result?.saveError==='pending')throw invalidProjectTransaction();
  if(result?.saveError==='write')throw Error('无法写入或恢复工程保存记录');
  if(result?.readError==='missing')throw Object.assign(Error('找不到该工程'),{status:404,code:'ENOENT'});
  if(result?.readError==='document')throw Object.assign(Error('工程文件损坏，无法打开'),{status:422,code:'EINVALIDPROJECT'});
  if(result?.baseChanged)throw changedProjectFile();
  if(result?.conflict!==undefined)
    throw Object.assign(Error(operation===5?'版本已改变':'项目已被修改，请读取最新版本再操作'),
      {status:409,currentRevision:result.conflict});
  if(result?.error)throw Error(result.error);
  return result;
}

export const appendProjectHistory=(folder,before,after)=>history(folder,0,[options(),before,after]);
export const writeEditJournal=(folder,key,event,hash)=>history(folder,7,[key,[event,hash??null]]);
export const extendBrushJournal=(folder,key,event)=>history(folder,10,[key,[event,null]]);
export const readEditJournal=(folder,key,id)=>history(folder,8,[key,id]);

export function storedProjectHistory(index){
  return {version:2,undo:[],redo:[],snapshots:{undo:index.undo,redo:index.redo}};
}

export function listProjectHistory(folder,current,limit=50,readLegacy=()=>current){
  const index=history(folder,1,limit)??history(folder,1,[readLegacy(),null]);
  return {revision:current.revision,...index};
}
export const restoreProjectHistory=(folder,current,direction,steps=1,updated=null)=>
  history(folder,2,[options(),current,direction,steps,updated]);

export const changedProjectFile=()=>Object.assign(Error('工程文件已被外部替换，已停止写入以保护原文件'),{status:409,code:'EBASECHANGED'});

export const commitProjectRevision=(folder,expected,after,updated,operation,draft=false,limit=50,weldStart,expectedFile)=>
  history(folder,4,[{...options(),draft,limit,weldStart,expectedFile},expected,after,updated,operation]);

// Only an immutable scene edit may reuse fields from its immediate parent.
// A literal null or missing property in any other edit remains a real change.
export function draftDelta(before,after){
  const retained=Object.keys(after.paint).filter(key=>
    after.paint[key]!==null&&typeof after.paint[key]==='object'&&before.paint[key]===after.paint[key]);
  const sky=after.paint.renderLighting?.world?.hdr;
  const hdr=!retained.includes('renderLighting')&&typeof sky==='string'&&sky.length>=65536&&
    sky===before.paint.renderLighting?.world?.hdr;
  const paint={...after.paint};
  for(const key of retained)paint[key]=null;
  if(hdr){
    const light=paint.renderLighting;
    paint.renderLighting={...light,world:{...light.world,hdr:null}};
  }
  return {retained,hdr,document:{...after,paint}};
}

// On the private worker wire only. Older tools reject operation 9 and
// flushProject falls back to complete, independently validated edits.
const strokeDigests=new WeakMap();
export function brushDraft(before,after){
  if(!denseDrawing(before?.paint?.imageDocuments))return null;
  let shared=0;
  const reply=drawingReceipt(before,after,(text,stroke,old)=>{
    // Only the private snapshot receives the identical immutable string.
    // Even a structuredClone fallback must not queue full copies of it.
    stroke.strokeBlock=old.strokeBlock;
    shared+=text.length;
    let hit=strokeDigests.get(old);
    if(hit?.text!==text)hit={text,sha256:createHash('sha256').update(text).digest('hex')};
    strokeDigests.set(stroke,hit);
    return hit.sha256;
  });
  return reply?{shared,delta:{retained:[],hdr:false,packed:true,document:reply.retainedDrawing}}:null;
}
const batchOperation=items=>items.some(item=>item.delta?.packed)?9:6;

function draftRequest(items,expectedFile){
  const edits=items.map(({expected,summary,delta})=>({expected,operation:{summary},...delta}));
  return [{...options(),draft:true,limit:items[0].limit,expectedFile},edits];
}

export function commitDraftBatch(folder,items,expectedFile){
  return history(folder,batchOperation(items),draftRequest(items,expectedFile));
}

export function startDraftCommit(folder,items,expectedFile){
  const first=items[0];
  const [operation,request]=first.delta?[batchOperation(items),draftRequest(items,expectedFile)]:
    [4,[{...options(),draft:true,limit:first.limit,weldStart:first.weldStart,expectedFile},
      first.expected,first.next,first.updated,{summary:first.summary}]];
  const job=startDraftStorage(folder,[operation,request]);
  return job&&{ready:job.ready,finish:timeout=>historyResult(operation,job.finish(timeout))};
}

export const moveProjectHistory=(folder,id,expected,direction,steps,updated,limit=50,receipt=false)=>
  history(folder,5,[{...options(),limit},id,expected??null,direction??null,steps,updated],receipt&&expected!=null);

export function pruneHistorySnapshots(folder,index){
  try{
    history(folder,3,index);
  }catch(error){if(error.code!=='ENOENT')console.warn('无法清理已移出撤销历史的快照',error.code);}
}
