import test from 'node:test';
import assert from 'node:assert/strict';
import {createObjectActions} from '../public/model-object-actions.mjs';

function outlineFixture(){
  const document={id:'M-01',revision:1,source:{format:'glb'}};
  const modelState={activeId:1,selectedIds:[1],visibility:new Map([[0,'visible'],[1,'visible'],[2,'visible']]),blockedIds:new Set()};
  const actions=[];
  const state={mode:'object',modelState,weld:{finish:async()=>{}},modeler:{
    isDragging:()=>false,
    setObjectSelection:(ids,id)=>{modelState.activeId=id;modelState.selectedIds=ids;}
  }};
  const {fromOutline}=createObjectActions({
    read:()=>state,project:{document,origin:()=>document},view:{dataset:{state:'ready'}},
    setMode:mode=>state.mode=mode,focus(){},
    bridge:{busy:()=>false,editMesh:async(_,edit)=>actions.push(edit.operation)}
  });
  return {state,actions,fromOutline};
}

test('outliner join uses the explicit active row, including index zero, independently of viewport and selection order',async()=>{
  const {actions,fromOutline}=outlineFixture();
  await fromOutline('joinObjects',[1,0,2],0);
  await fromOutline('joinObjects',[2,1],0);
  assert.deepEqual(actions,[
    {type:'joinObjects',node:0,nodes:[1,0,2]},
    {type:'joinObjects',node:1,nodes:[2,1]}
  ]);
});

test('unavailable or missing outliner objects cannot discard an existing Edit selection',()=>{
  for(const status of ['blocked','inherited','hidden','outside','missing']){
    const {state,actions,fromOutline}=outlineFixture();
    state.mode='edit';
    if(status==='blocked')state.modelState.blockedIds.add(0);
    else if(status==='missing')state.modelState.visibility.delete(0);
    else state.modelState.visibility.set(0,status);
    assert.throws(()=>fromOutline('duplicateObjects',[1,0],0),/不可选/);
    assert.equal(state.mode,'edit');
    assert.deepEqual(state.modelState.selectedIds,[1]);
    assert.equal(state.modelState.activeId,1);
    assert.deepEqual(actions,[]);
  }
});
