import {processPreviewRequest,processStrokeQueue,strokeQueueLimit,strokeSaveReceiptLimit} from './uv-selection-geometry.mjs';

export const imageStrokeQueueLimit=strokeQueueLimit();
export const strokeReceiptLimit=strokeSaveReceiptLimit();

const receipt=(doc,entry)=>entry&&doc?.strokeSaveReceipts?.find(item=>item.id===entry.requestId);
const revision=doc=>({id:doc?.id,revision:doc?.revision});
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
  let lineage=null,active=null,task=null,failure=null,canRebase=false;
  const pending=[];
  function reset(){
    lineage=null;failure=null;canRebase=false;
  }
  function notify(){onPreview();onStateChange();}
  function draftChanged(){onDraftChange(lineage?.target[0],pending.length?{...lineage,pending}:null);}
  const transition=(check,request)=>processStrokeQueue({check,domain,lineage,...request});
  function restore(id,draft){
    if(task||active||pending.length||typeof id!=='string'||!Array.isArray(draft?.pending)||
       draft.pending.length>imageStrokeQueueLimit)return false;
    const entries=draft.pending.map(entry=>({requestId:entry?.requestId,attempted:entry?.attempted,
      operation:strokeHeader(entry?.operation)}));
    const saved=transition('restore',{id,target:draft.target??null,expected:draft.expected??null,pending:entries});
    if(!saved)return false;
    lineage=saved;pending.push(...draft.pending);
    failure=Error('从此窗口恢复了待保存笔触。重试时会先核对工程修订。');
    return true;
  }
  function accepts(origin){
    return !failure&&transition('accept',{origin,pending:pending.length});
  }
  function prepare(operation,origin,submit=false){
    // bind only uses the project revision. The operation header carries
    // the target. Never serialize the pointer's whole layer on every move.
    const next=transition('bind',{origin:revision(origin),currentId:read()?.id??null,operation:strokeHeader(operation),
      pending:submit?pending.length:0});
    if(!next)return false;
    lineage=next;
    return true;
  }
  function operations(origin){
    if(!lineage)return [];
    const start=transition('view',{origin,receiptRevision:receipt(read(),pending[0])?.revision});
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
      const {target:[id],expected}=lineage,entry=pending[0];
      if(!transition('write',{current:revision(read())}))
        throw Error('工程修订已变化，后续笔触尚未保存');
      entry.attempted=true;
      draftChanged();
      const result=await write(entry.operation,{id,revision:expected,strokeRequestId:entry.requestId});
      const confirmed=transition('confirm',{current:revision(result),receiptRevision:receipt(result,entry)?.revision});
      if(!confirmed)
        throw Error('无法确认笔触是否已写入');
      pending.shift();
      lineage=confirmed;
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
    if(!prepare(operation,origin,true)){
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
      const latest=await readLatest(lineage.target[0]);
      const [first,second]=pending;
      const plan=transition('retry',{current:revision(latest),
        receipt:receipt(latest,first),firstAttempted:first.attempted,secondAttempted:second?.attempted,
        allowRebase:!!allowRebase,rebase:!!rebase});
      if(plan.confirmed){
        pending.shift();
        lineage=plan.confirmed;
        draftChanged();
        notify();
      }
      canRebase=plan.canRebase;
      if(plan.message)throw Error(plan.message);
      if(plan.rebased){
        lineage=plan.rebased;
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
    pendingWrite:()=>pending.length?{ids:pending.map(entry=>entry.requestId),saved:task||Promise.resolve(false)}:null,
    get size(){return pending.length;},get saving(){return !!task;},get failure(){return failure;},get canRebase(){return canRebase;},
    get target(){
      return pending.length?[lineage.target[0],...strokeTarget(pending[0].operation).slice(1)]:lineage?.target.slice()??null;
    }};
}
