import test from 'node:test';
import assert from 'node:assert/strict';
import {createImagePenSession} from '../public/uv-selection-geometry.mjs';

function setup(t){
  const life=new AbortController(),pen=createImagePenSession(life.signal);
  t.after(()=>life.abort());
  const command=(action,args)=>pen.command({action,...args});
  const sync=(paths,owner='board')=>command('sync',{owner,paths,frozen:false}).view;
  const begin=(point,index)=>command('begin',{point,index,snap:false,alt:false}).result;
  const add=point=>{begin(point);return command('end').view;};
  sync([]);
  return {pen,command,sync,begin,add};
}

test('work path undo and redo consume repeated shortcuts only while local history exists',t=>{
  const {command,add}=setup(t);
  const travel=redo=>command('travel',{redo});
  assert.equal(travel(false).result,false);
  add([.12345,.2]);
  assert.equal(travel(false).view.count,0);
  assert.equal(travel(false).result,true);
  assert.equal(travel(true).view.count,1);
  assert.equal(travel(true).result,true);
  command('saved',{owner:'board',id:'logo',name:'徽标'});
  assert.equal(travel(false).result,false);
});

test('closing a path is one cancellable gesture and never records an interrupted click',t=>{
  const {command,add,begin,pen}=setup(t);
  const start=[.1,.2];
  add(start);add([.4,.5]);
  begin(start,0);
  assert.equal(command('cancel').view.building,true);
  begin(start,0);
  pen.move([.3,.4],15,20,false,false);
  assert.equal(command('end').view.building,true);
  begin(start,0);
  assert.equal(command('end').view.closed,true);
  assert.equal(command('travel',{redo:false}).view.building,true);
  assert.equal(command('travel',{redo:false}).view.count,1);
});

test('project history restores the selected saved path without replacing new artwork',t=>{
  const {command,sync,add}=setup(t);
  const path={id:'logo',name:'标志',geometry:{anchors:[{point:[.156723451,.2],outgoing:[.03,-.12]}],closed:false}};
  const other={...path,id:'other'};
  command('load',{path});
  assert.equal(sync([other]).count,0);
  assert.equal(sync([other,path]).id,path.id);
  assert.deepEqual(command('store',{id:'unused',count:2}).result,path);
  command('deleted',{owner:'board'});
  sync([other]);
  assert.equal(sync([other,path]).id,path.id);
  sync([other]);
  add([.5,.5]);
  assert.equal(sync([other,path]).id,'');
});

test('path names form an independent local step before and after saving',t=>{
  const {command,add,sync}=setup(t);
  add([.2,.2]);add([.7,.8]);
  command('name',{name:'逐野号'});
  const travel=redo=>command('travel',{redo});
  const previous=travel(false);
  assert.equal(previous.view.count,2);
  assert.equal(previous.view.name,'');
  const renamed=travel(true);
  assert.equal(renamed.view.name,'逐野号');
  command('saved',{owner:'board',id:'label',name:'逐野号'});
  command('name',{name:'逐野号'});
  assert.equal(travel(false).result,false);
  command('name',{name:'飞行标志'});
  const restored=travel(false);
  assert.equal(restored.view.name,'逐野号');
  assert.equal(restored.result,true);
  assert.equal(travel(false).result,true);
  assert.equal(travel(true).view.name,'飞行标志');
  sync([],'another-board');
  assert.equal(travel(false).result,false);
});
