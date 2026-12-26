import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createBoardLayout} from '../public/drawing-board-layout.mjs';

const viewport=[960,640];
const pair=[['square',{width:4096,height:4096}],['wide',{width:512,height:256}]];
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' ≠ '+b);

test('board zoom preserves the pointer and dragging is independent of zoom and the 4096 grid',()=>{
  const {boards,view,move,zoom}=createBoardLayout(pair,null,viewport);
  const pointer=[-137,30];
  const world=()=>pointer.map((x,i)=>(x-view.pan[i])/view.scale);
  const before=world();
  zoom(2,...pointer);
  world().forEach((n,i)=>close(n,before[i]));
  const old=boards.get('wide').position;
  move({id:'wide',pan:old,x:34,y:8},{clientX:-10000,clientY:281});
  assert.deepEqual(boards.get('wide').position,[old[0]-5017,old[1]+136.5]);
  move({pan:view.pan,x:0,y:0},{clientX:1000000,clientY:-1000000});
  assert.ok(view.pan[0]>999000&&view.pan[1]<-999000);
});

test('fit all, focus one and reopen preserve aspect, positions and shared artwork coordinates',()=>{
  const original=structuredClone(pair);
  const {boards,view,fit,snapshot}=createBoardLayout(pair,null,viewport);
  boards.get('wide').position=[-6400,35100];
  fit(viewport);
  for(const {position,width,height} of boards.values()){
    position.forEach((n,i)=>assert.ok(Math.abs(n*view.scale+view.pan[i])+[width,height][i]*view.scale/2<=viewport[i]/2));
  }
  fit(viewport,'wide');
  const {position,w,h}=boards.get('wide');
  close(w/h,2);
  position.forEach((n,i)=>close(n*view.scale+view.pan[i],0));
  const saved=snapshot(),restored=createBoardLayout(pair,saved,[640,360]);
  assert.deepEqual(restored.snapshot(),saved);
  restored.reset(viewport);
  assert.notDeepEqual(restored.snapshot(),saved);
  assert.deepEqual(snapshot(),saved);
  assert.deepEqual(pair,original);
});

test('new, removed and corrupt board records cannot displace a surviving layout',()=>{
  const saved={positions:{deleted:[50,50],square:[0,0],wide:[Infinity,-16]},scale:-1,pan:[NaN,22]};
  const {positions,pan,scale}=createBoardLayout(pair,saved,viewport).snapshot();
  assert.deepEqual(positions.square,[0,0]);
  assert.ok(!positions.deleted&&scale>0&&pan.every(Number.isFinite));
  assert.ok(Math.abs(positions.wide[0])>=300||Math.abs(positions.wide[1])>=260);
  assert.deepEqual(createBoardLayout([],null,viewport).snapshot().positions,{});
});
