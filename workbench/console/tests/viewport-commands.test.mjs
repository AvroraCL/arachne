import test from 'node:test';
import assert from 'node:assert/strict';
import {runViewport,validateViewport,viewportReadOnly} from '../public/viewport-commands.mjs';
import {validateFlow} from '../public/ui-flow.mjs';

function fixture(){
  const calls=[];
  const doc={id:'demo',revision:3,paint:{sceneCollections:{
    collections:[{id:'a',name:'主体'},{id:'b',name:'细节',parentId:'a'}],
    members:{Wheel:'a',Detail:'b'}
  }}};
  const rows=['Wheel','Detail','Other','Other','Outside','Hidden','Excluded','Locked'].map((source,id)=>({
    id,source,name:id===0?'轮子':source,selected:id===1,selectable:id!==7,hidden:id===5,
    materials:id<2?['橡胶']:[],visibility:['outside','inherited','excluded'][id-4]??'visible'
  }));
  const info={area:'main',visible:true,ready:true,mode:'object',model:'hash',selection:[1]};
  const editor={viewportInfo:()=>info,viewportRows:()=>rows,checkViewport(){},
    applyViewport:(...args)=>calls.push(args)};
  const areas={name:'modeling',editors:()=>[editor]};
  const run=(action,value={})=>runViewport(areas,doc,{action,...value});
  return {run,calls,info,rows,areas,editor};
}

test('mix exact source and display names, intersect filters, deduplicate IDs and page descendants',()=>{
  const {run,calls}=fixture();
  const page=run('list',{collection:'主体',material:'橡胶',limit:1});
  assert.equal(page.matched,2);
  assert.equal(page.nextOffset,1);
  assert.equal(run('list',{collection:'a',offset:page.nextOffset}).objects[0].collection,'细节');
  assert.equal(run('list',{match:'wHe'}).objects[0].name,'轮子');
  assert.equal(run('list',{selected:true,visible:true}).objects[0].id,1);
  assert.deepEqual(run('isolate',{ids:[1,1],names:['轮子','Wheel'],dryRun:true}).targets,[1,0]);
  assert.deepEqual(calls,[]);
  run('select',{collection:'主体',match:'det',model:'hash',revision:3});
  assert.deepEqual(calls,[['select',[1]]]);
});

test('reject an entire stale, ambiguous, locked or hidden batch before dispatch',()=>{
  const {run,calls,rows}=fixture();
  for(const value of [{ids:[0,999]},{names:['Other']},{names:['Missing']},{collection:'missing'},
    {ids:[0,7]},{ids:[0,6]},{ids:[0,5]},{ids:[0,4]},{ids:[0],model:'old'},{ids:[0],revision:4}]){
    assert.throws(()=>run('select',value));
  }
  assert.throws(()=>run('show',{ids:[6]}),/排除/);
  assert.deepEqual(calls,[]);
  run('isolate',{ids:[4]});
  rows[4].hidden=true;
  assert.throws(()=>run('isolate',{ids:[4]}),/不可见/);
  assert.deepEqual(calls,[['isolate',[4]]]);
});

test('only target a visible, ready object viewport and reject ambiguous views',()=>{
  const {areas,editor,info,run,calls}=fixture();
  const other={...info,area:'secondary',visible:false};
  areas.editors=()=>[editor,{...editor,viewportInfo:()=>other},{}];
  assert.equal(run('status').views.length,1);
  other.visible=true;
  assert.throws(()=>run('clear'),/--area/);
  assert.throws(()=>run('clear',{area:'missing'}),/找不到/);
  info.ready=false;
  assert.throws(()=>run('clear',{area:'main'}),/加载/);
  info.ready=true;info.mode='edit';
  assert.throws(()=>run('clear',{area:'main'}),/物体模式/);
  assert.deepEqual(calls,[]);
});

test('flow operations accept only validated viewport mutations',()=>{
  for(const value of [{action:'delete'},{action:'select',ids:[]},{action:'list',limit:501},
    {action:'list',offset:-1},{action:'hide',ids:[1.2]},{action:'select',names:[' ']},
    {action:'clear',visible:true},{action:'show'},{action:'hide',dryRun:1},{action:'frame',script:'x'}]){
    assert.throws(()=>validateViewport(value));
  }
  const flow=value=>validateFlow({version:1,steps:[{op:'objects',value}]});
  for(const value of [{action:'status'},{action:'list'},{action:'hide',dryRun:true}]){
    assert.ok(viewportReadOnly(value));
    assert.throws(()=>flow(value),/assert/);
  }
  assert.equal(viewportReadOnly({action:'clear'}),false);
  assert.doesNotThrow(()=>flow({action:'clear'}));
});
