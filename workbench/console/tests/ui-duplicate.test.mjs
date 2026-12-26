import test from 'node:test';
import assert from 'node:assert/strict';
import {createObjectActions} from '../public/model-object-actions.mjs';
import {listenGestures,trackRecordedAction,settleRecordedActions} from '../public/ui-gesture.mjs';
import {studio} from '../public/studio-runtime.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const initial='a'.repeat(64),final='b'.repeat(64);
function fixture({fail=false,badResult=false,locked=false}={}){
  const errors=[],sent=[],state={activeId:2,selectedIds:[2],binding:'test',selectionKey:'2'};
  const project={document:{id:'isolated',revision:0,source:{format:'glb',reviewSource:'scene',files:{scene:initial}}},
    origin(){return {id:this.document.id,revision:this.document.revision};}};
  let confirm;
  const modeler={viewportInfo:()=>({model:project.document.source.files.scene}),viewportRows:()=>[{
    id:2,visibility:'visible',selectable:!locked
  }],setObjectSelection(ids,active){state.selectedIds=ids;state.activeId=active;state.selectionKey=ids.join(',');},
    beginDuplicate(op,point,cb){assert.equal(op.type,'duplicateObjects');confirm=cb;return true;},
    reselectMesh:()=>{}};
  const bridge={busy:()=>false,async editMesh(origin,{operation},cb){
    sent.push(structuredClone(operation));
    assert.equal(origin.revision,project.document.revision);
    if(fail)throw Error('native rejected');
    const node=badResult?9:3;
    project.document={...project.document,revision:origin.revision+1,source:{...project.document.source,files:{scene:final}},meshSelection:{node,nodes:[node]}};
    cb(project.document);
    return project.document;
  }};
  const api=createObjectActions({read:()=>({modelState:state,modeler,mode:'object',weld:{finish:async()=>{}}}),
    project,bridge,view:{dataset:{state:'ready'}},setMode:()=>{},focus:()=>{},onError:e=>errors.push(e)});
  return {api,project,errors,sent,confirm:offset=>confirm(offset)};
}
async function waitFor(fn){
  for(let i=0;i<100;i++){if(fn())return;await delay(5);}
  throw Error('fixture timed out');
}
test('record only a successful native duplicate, then replay its exact contract',async t=>{
  const ctl=new AbortController(),events=[];
  listenGestures((step,warning)=>events.push({step,warning}),ctl.signal);
  const original=studio.inPlace;studio.inPlace=false;
  t.after(()=>{ctl.abort();studio.inPlace=original;});
  const f=fixture();
  const menu=f.api.items().find(item=>item?.shortcut==='Shift D');
  await menu.run();
  assert.equal(f.sent.length,0);
  assert.equal(events.length,0);
  f.confirm([.093,0,0]);
  await waitFor(()=>events.length);
  assert.equal(events.length,1);
  const step=events[0].step;
  assert.equal(step.op,'duplicate');
  assert.equal(step.writes,1);
  assert.deepEqual(step.value.ids,[2]);
  assert.deepEqual(step.value.created,[3]);
  assert.equal(step.value.model,initial);
  assert.equal(step.value.resultModel,final);
  assert.match(step.caption,/Shift\+D X 0\.093 Enter/);
  assert.equal(f.project.document.revision,1);
  ctl.abort();
  const fresh=fixture();let issued=0;
  await fresh.api.replayDuplicate(step.value,new AbortController().signal,()=>issued++);
  assert.equal(issued,1);
  assert.deepEqual(fresh.sent,f.sent);
  assert.equal(fresh.project.document.revision,1);
  // Locked/hidden object and wrong source draft each fail before dispatch.
  for(const [invalid,altered] of [[fixture({locked:true}),step.value],[fixture(),{...step.value,draft:'f'.repeat(64)}]]){
    await assert.rejects(invalid.api.replayDuplicate(altered,new AbortController().signal,()=>{throw Error('unexpected issue');}),/来源|草稿|可见性/);
    assert.equal(invalid.sent.length,0);
  }
  const bad=fixture({badResult:true});issued=0;
  await assert.rejects(bad.api.replayDuplicate(step.value,new AbortController().signal,()=>issued++),/复制已提交/);
  assert.equal(issued,1);
  assert.equal(bad.project.document.revision,1);
});
test('cancelled modal and rejected backend do not become recorded duplicate steps',async t=>{
  const ctl=new AbortController(),events=[];
  listenGestures((step,warning)=>events.push({step,warning}),ctl.signal);
  const original=studio.inPlace;studio.inPlace=false;
  t.after(()=>{ctl.abort();studio.inPlace=original;});
  const f=fixture({fail:true});
  await f.api.items().find(item=>item?.shortcut==='Shift D').run();
  // No confirmation is the real cancel path; a later attempt is rejected.
  assert.equal(events.length,0);
  f.confirm([0,0,0]);
  await waitFor(()=>f.errors.length);
  assert.equal(f.project.document.revision,0);
  assert.equal(events.length,0);
});

test('stop waits for an issued discrete action in the same recording only',async t=>{
  const ctl=new AbortController();listenGestures(()=>{},ctl.signal);t.after(()=>ctl.abort());
  let release;trackRecordedAction(new Promise(resolve=>{release=resolve;}));
  let settled=false;const wait=settleRecordedActions(AbortSignal.timeout(2000)).then(()=>{settled=true;});
  await delay(5);assert.equal(settled,false);
  release();await wait;assert.equal(settled,true);
});
