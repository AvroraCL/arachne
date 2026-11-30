import {processPreviewRequest,processStrokeQueue,strokeDraftOffset,strokeQueueLimit,strokeSaveReceiptLimit} from './uv-selection-geometry.mjs';

export const imageStrokeQueueLimit=strokeQueueLimit();
export const strokeReceiptLimit=strokeSaveReceiptLimit();

const same=(a,b)=>a?.length===b.length&&b.every((value,index)=>a[index]===value);
const receipt=(doc,entry)=>entry&&doc?.strokeSaveReceipts?.find(item=>item.id===entry.requestId);
const networkFailure=error=>error instanceof TypeError||['AbortError','TimeoutError'].includes(error?.name);

// A receipt can identify a single stroke from either editor. The same
// identity also constrains which drafts may be composited in one live frame.
export function strokeHeader(operation){
  const {op,action,documentId,layerId,id,target,stroke}=operation??{};
  return {op,action,documentId,layerId,id,target,hasStroke:!!stroke&&typeof stroke==='object'&&!Array.isArray(stroke)};
}

export function strokeTarget(operation){
  if(!operation)return null;
  return processPreviewRequest({check:'stroke',operation:strokeHeader(operation)});
}

export function createImageStrokeQueue({read,readLatest,write,onPreview,onStateChange,onError,onDraftChange=()=>{},
    domain='image',allowRebase=domain==='image'}){
  const identity=origin=>[origin.id,domain==='material'?'surface':origin.documentId,origin.layerId,origin.target];
  const operationKey=(id,op)=>{
    const key=strokeTarget(op);
    return key?.[0]===domain?[id,...key.slice(1)]:null;
  };
  // Image layers and their masks compose in one document. Each queued
  // operation already owns its layer and target; surface-space strokes do not.
  const compatible=(a,b)=>!!b&&(domain==='image'?a[0]===b[0]&&a[1]===b[1]:same(a,b));
  let target=null,expected=null,active=null,task=null,failure=null,canRebase=false;
  const pending=[];
  function reset(){
    target=null;expected=null;failure=null;canRebase=false;
  }
  function notify(){onPreview();onStateChange();}
  function draftChanged(){onDraftChange(target?.[0],pending.length?{target,expected,pending}:null);}
  function restore(id,draft){
    if(task||active||pending.length||typeof id!=='string'||!Array.isArray(draft?.pending)||
       draft.pending.length>imageStrokeQueueLimit)return false;
    const entries=draft.pending.map(entry=>({requestId:entry?.requestId,attempted:entry?.attempted,
      operation:strokeHeader(entry?.operation)}));
    if(!processStrokeQueue({check:'restore',id,domain,target:draft.target??null,expected:draft.expected??null,pending:entries}))return false;
    target=draft.target;expected=draft.expected;pending.push(...draft.pending);
    failure=Error('从此窗口恢复了待保存笔触。重试时会先核对工程修订。');
    return true;
  }
  function accepts(origin){
    return !failure&&pending.length<imageStrokeQueueLimit&&(!target||compatible(target,identity(origin)));
  }
  function prepare(operation,origin){
    const key=operationKey(origin.id,operation),doc=read();
    if(!key||doc?.id!==origin.id||target&&!compatible(target,key))return false;
    if(!target){target=key;expected=origin.revision;}
    return true;
  }
  function operations(origin){
    if(!target||origin.id!==target[0]||(origin.layerId!==undefined&&!compatible(target,identity(origin))))return [];
    const start=strokeDraftOffset(expected,origin.revision,receipt(read(),pending[0])?.revision);
    return start<0?[]:[...pending.slice(start).map(entry=>entry.operation),...(active?[active]:[])];
  }
  function preview(operation,origin){
    if(!operation){
      active=null;
      if(!pending.length&&!task)reset();
    }else if(prepare(operation,origin))active=operation;
    else return;
    onPreview();
  }
  async function save(){
    while(pending.length){
      const [id]=target,doc=read(),entry=pending[0];
      if(!processStrokeQueue({check:'write',id,expected,currentId:doc?.id,currentRevision:doc?.revision}))
        throw Error('工程修订已变化，后续笔触尚未保存');
      entry.attempted=true;
      draftChanged();
      const result=await write(entry.operation,{id,revision:expected,strokeRequestId:entry.requestId});
      if(!processStrokeQueue({check:'confirm',id,expected,currentId:result?.id,currentRevision:result?.revision,
        receiptRevision:receipt(result,entry)?.revision}))
        throw Error('无法确认笔触是否已写入');
      pending.shift();
      expected++;
      draftChanged();
      notify();
    }
    return true;
  }
  function start(action){
    failure=null;canRebase=false;
    task=Promise.resolve().then(action).catch(error=>{
      failure=networkFailure(error)?Error('无法连接本机服务。重试时会先核对工程修订。'):error;
      onError(failure);
      return false;
    }).finally(()=>{
      task=null;
      if(!pending.length&&!active)reset();
      notify();
    });
    notify();
    return task;
  }
  function submit(operation,origin){
    if(pending.length>=imageStrokeQueueLimit||!prepare(operation,origin)){
      preview(null,origin);
      onError(Error('当前笔触未保存，请等前面的笔触保存后重试'));
      return;
    }
    active=null;
    pending.push({operation,requestId:crypto.randomUUID(),attempted:false});
    draftChanged();
    if(!task&&!failure)start(save);
    else notify();
  }
  function retry({rebase=false}={}){
    if(task)return task;
    if(!pending.length)return Promise.resolve(true);
    // Retry the local checkpoint even when the service remains unavailable.
    draftChanged();
    return start(async()=>{
      const [id]=target,latest=await readLatest(id);
      const [first,second]=pending;
      const plan=processStrokeQueue({check:'retry',id,expected,currentId:latest?.id,currentRevision:latest?.revision,
        receipt:receipt(latest,first),firstAttempted:first.attempted,secondAttempted:second?.attempted,
        allowRebase:!!allowRebase,rebase:!!rebase});
      if(plan.confirmedRevision!==null){
        pending.shift();
        expected=plan.confirmedRevision;
        draftChanged();
        notify();
      }
      canRebase=plan.canRebase;
      if(plan.message)throw Error(plan.message);
      if(plan.rebasedRevision!==null){
        expected=plan.rebasedRevision;
        draftChanged();
      }
      return save();
    });
  }
  function discard(){
    if(task||!failure)return false;
    pending.length=0;active=null;draftChanged();reset();notify();return true;
  }
  return {accepts,operations,preview,submit,retry,discard,restore,
    confirmedOperation:revision=>receipt(read(),pending[0])?.revision===revision?pending[0]?.operation:null,
    flush:()=>task||Promise.resolve(!pending.length),
    get size(){return pending.length;},get saving(){return !!task;},get failure(){return failure;},get canRebase(){return canRebase;},
    get target(){return pending.length?operationKey(target[0],pending[0].operation):target?.slice()??null;}};
}
