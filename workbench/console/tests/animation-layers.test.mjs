import test from 'node:test';
import assert from 'node:assert/strict';
import {liveMotion,sampleAnimation} from '../public/paint-delivery-options.mjs';

const key=values=>({frame:1,interpolation:'linear',values});
const object=(target,x=0)=>({kind:'object',target,keys:[key([x,0,0,0,0,0,1,1,1])]});
const strip=(x,lane=0)=>({name:'Move',lane,start:1,length:10,repeat:1,influence:1,
  muted:false,add:false,action:object('a',x)});
const driver=(source,target)=>({kind:'object',target,index:0,sourceKind:'object',source,
  sourceIndex:0,expression:'x * 2',muted:false});
const base={start:1,end:12,fps:30};

test('layers bind only active kind-target pairs, keep lane ties and read one driver snapshot',()=>{
  const c={...base,tracks:[{...object('hidden',8),muted:true},object('b',3),
    {kind:'opacity',target:'a',keys:[key([.5])]},object('a',1),object('c')],
    strips:[strip(5,2),strip(7,2),strip(2,1),{...strip(8,3),muted:true}],
    drivers:[driver('a','b'),driver('b','c'),driver('hidden','c'),driver('missing','b'),
      {...driver('a','c'),muted:true}]};
  const values=clip=>sampleAnimation(clip,1).map(p=>p.values[0]);
  assert.deepEqual(values(c),[14,.5,7,6]);
  assert.deepEqual(values({...c,tracks:c.tracks.map(t=>({...t,solo:t.target!=='a'}))}),[3,6]);
});

test('marker-only camera rows can appear and disappear during layer evaluation',()=>{
  const camera=[3,1,3,0,0,0,0,1,0,40,2,1];
  const clip={...base,tracks:[object('a',1)],markers:[{name:'Cut',frame:4,camera}],
    drivers:[{...driver('view','a'),sourceKind:'camera'},{...driver('a','view'),kind:'camera'}]};
  const live=liveMotion(clip);
  try{
    for(const frame of [1,4,9,2,6]){
      const expected=frame<4?[1]:[6,2];
      assert.deepEqual(live.sample(frame).map(p=>p.values[0]),expected);
    }
  }finally{live.close();}
  clip.tracks.push({kind:'camera',target:'view',muted:true,keys:[key(camera)]});
  assert.deepEqual(sampleAnimation(clip,4).map(p=>p.values[0]),[1]);
});

test('shared parent paths can terminate at external objects but must reject interior cycles',()=>{
  const tracks=Array.from({length:128},(_,i)=>({...object('child'+i),parent:'child'+(i+1)}));
  tracks.push({...object('sibling'),parent:'child44'});
  assert.equal(sampleAnimation({...base,tracks},1).length,129);
  tracks[90].parent='child70';
  assert.throws(()=>sampleAnimation({...base,tracks},1),/循环/);
});
