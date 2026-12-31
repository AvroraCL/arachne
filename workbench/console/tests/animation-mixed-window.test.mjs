import test from 'node:test';
import assert from 'node:assert/strict';
import {animationFrames,liveMotion,motionChannels,motionWindow,sampleAnimation} from '../public/paint-delivery-options.mjs';

const key=(frame,x,rz=0)=>({frame,values:[x,0,0,0,0,rz,1,1,1],interpolation:'linear'});
const object=(target,keys)=>({kind:'object',target,keys});
const dense=object('source',Array.from({length:8192},(_,i)=>key(1+2*i,i/100)));
const target=object('target',[key(1,1)]);
const action=object('source',[key(0,0),key(17,4),key(99,12)]);
const strip={name:'Repeat',start:20,lane:1,length:30,repeat:3,fadeIn:2,fadeOut:3,
  influence:.7,add:true,muted:false,action};
const drive=(source,target,index,expression)=>({kind:'object',target,index,expression,
  sourceKind:'object',source,sourceIndex:0,muted:false});
const clip={start:1,end:17000,fps:24,tracks:[dense,{...target,limits:[[-20,20],[-20,20],[-20,20]]}],
  strips:[strip],drivers:[drive('source','target',0,'x * 2'),drive('source','target',5,'x * 50'),
    drive('target','source',1,'x + 1'),drive('target','target',6,'-1')]};

test('windowed main keys retain repeated action time, driver snapshots, limits and valid scale',()=>{
  const windowAt=motionWindow(clip),live=liveMotion(clip,windowAt);
  try{
    for(const frame of [1,20,21.5,49.75,50,51,78.5,109,110,25,16999]){
      const part=windowAt(frame,1);
      assert.ok(part.tracks[0].keys.length<=2);
      assert.equal(part.strips[0].action,action);
      const full=sampleAnimation(clip,frame);
      assert.deepEqual(live.sample(frame,null,true),full);
      assert.equal(full[0].values[1],2);
      assert.equal(full[1].values[6],1);
      assert.ok(full[1].values[5]<=20);
    }
  }finally{live.close();}
  const part=windowAt(46,10);
  assert.deepEqual(animationFrames(part,46,10),Array.from({length:10},(_,i)=>sampleAnimation(clip,46+i)));
  const group=motionChannels(part,46,10);
  for(let i=0;i<10;i++){
    const single=motionChannels(clip,46+i,1);
    assert.deepEqual(group.map(c=>({...c,values:c.values.slice(i*c.stride,(i+1)*c.stride)})),single);
  }
});

test('main interpolation and remapped strip curves retain independent key domains',()=>{
  const curves=[{mode:'auto'},{mode:'step'},{mode:'bezier',right:[.3,.8]}];
  const keys=dense.keys.map((k,i)=>({...k,curves:{0:curves[i%3]}}));
  const nonlinear=object('target',[
    {...key(22,1),interpolation:'smooth'},{...key(72,6),interpolation:'step'},key(99,3)
  ]);
  const repeating={...strip,action:object('source',[
    {...key(7,1),interpolation:'bezier',ease:[.15,.85]},
    {...key(12,6),interpolation:'step'},key(150,3)
  ])};
  const mixed={...clip,tracks:[{...dense,keys},nonlinear],
    strips:[repeating,{...strip,start:31,lane:2,influence:.2,add:false}]};
  const at=motionWindow(mixed);
  for(const [first,step] of [[0,.75],[44.5,.75],[81.5,-.75],[108.5,.75],[16999,.75]]){
    const part=at(first,10,step);
    assert.ok(part.tracks[0].keys.length<=8);
    assert.equal(part.tracks[1],nonlinear);
    assert.deepEqual(animationFrames(part,first,10,step),animationFrames(mixed,first,10,step));
  }
});

test('one sampler bakes overlapping ranges in either order and can resume playback',()=>{
  const live=liveMotion(clip);
  try{
    assert.deepEqual(live.sample(45.5,null,true),sampleAnimation(clip,45.5));
    for(const [start,count] of [[46,64],[110,16],[49,5],[48,16],[16999,2],[1,32]]){
      assert.deepEqual(live.bake(start,count),motionChannels(clip,start,count));
    }
    assert.throws(()=>live.bake(17000,2),/烘焙帧范围无效/);
    assert.deepEqual(live.sample(30.5),sampleAnimation(clip,30.5));
  }finally{live.close();}
  assert.throws(()=>live.bake(10,1),/采样已关闭/);
});

test('a bad key in a later window reports the original error instead of coercing null to zero',()=>{
  const keys=dense.keys.slice();
  keys[100]=key(201,null);
  const live=liveMotion({...clip,tracks:[{...dense,keys},target]});
  try{
    live.bake(1,8);
    assert.throws(()=>live.bake(201,8),/动画数据格式无效/);
    assert.equal(live.bake(1,8).length,2);
  }finally{live.close();}
});
