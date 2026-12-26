// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {basis,decalMembers,decalFrame,groupUpdates} from '../public/chromove-decal-group.mjs';

const p={center:[-1,0,0],normal:[0,0,1],up:[0,1,0],size:1,depth:.4,rotation:0};
const a={id:'a',name:'A',kind:'decal',visible:true,projector:p,image:'x',parentId:'inner'};
const b={...a,id:'b',name:'B',parentId:'outer',projector:{...p,center:[1,0,.5]}};
const folder={id:'outer',kind:'group',visible:true};
const inner={...folder,id:'inner',parentId:'outer'};
const layers=[a,b,inner,folder,{...a,id:'outside',parentId:null}];
const pick=(items=layers,ids=['outer'])=>decalMembers({paint:{layers:items}},ids);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' != '+b);
test('nested folders keep paint order, skip unrelated layers and expand overlapping selections once',()=>{
  assert.deepEqual(pick(),[a,b]);
  assert.deepEqual(pick(layers,['outer','inner','a']),[a,b]);
  assert.deepEqual(pick(layers,['inner']),[a]);
});
test('mixed, hidden, missing, locked and outdated targets reject the whole transform',()=>{
  for(const patch of [{visible:false},{locked:true},{kind:'paint'},{projector:null}])
    assert.throws(()=>pick([{...a,...patch},...layers.slice(1)]));
  assert.throws(()=>pick([a,b,{...inner,locked:true},folder]));
  assert.throws(()=>pick([a,b,inner,{...folder,visible:false}]));
  assert.throws(()=>pick([folder]));
  assert.throws(()=>pick(layers,['a','missing']));
  assert.throws(()=>pick([{...a,surfaceBinding:'original'},...layers.slice(1)]),/重新绑定/);
});
test('combined rotation, translation and scale preserve each layer and its surface depth offset',()=>{
  const g=decalFrame(pick(),{}),before=JSON.stringify(layers);
  assert.deepEqual(g.projector.center,[0,0,.25]);near(g.projector.size,3);
  const updates=groupUpdates(g,{...g.projector,center:[3,4,.25],size:6,rotation:90});
  const [x,y]=updates.map(op=>op.patch.projector);
  near(x.center[0],3);near(y.center[0],3);near(x.center[1],2);near(y.center[1],6);
  near(x.center[2],0);near(y.center[2],.5);near(x.size,2);near(x.depth,.8);
  near(basis(y).right.y,1);assert.equal(JSON.stringify(layers),before);
});
test('frame includes rotation, original aspect, mirrored stretch and crop',()=>{
  const g=decalFrame([{...a,projector:{...p,rotation:90,stretch:[-3,1],crop:[0,0,.5,1]}}],{x:{width:100,height:50}});
  near(g.projector.size,1.5);near(g.aspect[0],1/3);
  const q=groupUpdates(g,{...g.projector,rotation:-90})[0].patch.projector;
  assert.deepEqual(q.stretch,[-3,1]);assert.deepEqual(q.crop,[0,0,.5,1]);near(basis(q).right.x,1);
});
test('scaling preserves independent depth ratios and per-layer receiver controls',()=>{
  const first={...a,projector:{...p,frontDepth:.1,maxAngle:42,occlusion:'volume'}};
  const g=decalFrame([first,b],{});
  const [x,y]=groupUpdates(g,{...g.projector,size:g.projector.size*2}).map(op=>op.patch.projector);
  near(x.frontDepth,.2);near(x.depth,.8);
  assert.equal(x.maxAngle,42);assert.equal(x.occlusion,'volume');
  assert.equal(y.frontDepth,undefined);
});

test('a common scale limit prevents individual projectors from drifting out of proportion',()=>{
  const g=decalFrame([a,{...b,projector:{...b.projector,size:20}}],{});
  near(g.high,2);near(g.low,.02);
  assert.deepEqual(groupUpdates(g,{...g.projector,size:999}).map(o=>o.patch.projector.size),[2,40]);
});
