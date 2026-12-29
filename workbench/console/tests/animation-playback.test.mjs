import test from 'node:test';
import assert from 'node:assert/strict';
import {createSession} from '../public/animation-session.mjs';

// Run the real preview sampler with deterministic browser callback times.
async function playback(t,fps,limits){
  let now=0,next=0;
  const frames=new Map(),timers=new Map(),events=[];
  const globals={
    window:new EventTarget(),document:{hidden:false},
    requestAnimationFrame:fn=>{frames.set(++next,fn);return next;},
    cancelAnimationFrame:id=>frames.delete(id),
    setTimeout:(fn,delay)=>{timers.set(++next,{fn,delay});return next;},
    clearTimeout:id=>timers.delete(id)
  };
  for(const [key,value] of Object.entries(globals)){
    const prior=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
    t.after(()=>{if(prior)Object.defineProperty(globalThis,key,prior);else delete globalThis[key];});
  }
  t.mock.method(performance,'now',()=>now);
  const clip={start:1,end:5,fps,tracks:[{kind:'object',target:'*',limits,keys:[1,5].map(frame=>({
    frame,interpolation:'linear',values:[frame,0,0,0,0,0,1,1,1]
  }))}]};
  let notify;
  const project={document:{id:'test',revision:1,paint:{animation:clip}},subscribe:fn=>{notify=fn;return ()=>{};}};
  const view={
    animationFrame(pose,playing){this.pose=pose;if(playing)events.push(pose[0].values[0]);},
    setAnimationPaint(){},flushPlayback(){events.push('draw');}
  };
  const session=createSession(project,()=>view,assert.fail);
  const detach=session.attach(reason=>{if(reason==='frame')events.push('ui');});
  await Promise.resolve();
  events.length=0;
  if(!session.loop)session.toggleLoop();
  session.play();
  return {session,view,detach,events,frames,timers,open(id){
    project.document={...project.document,id};notify({kind:'project'});
  },async refresh(time){
    assert.equal(frames.size,1);
    const [id,fn]=frames.entries().next().value;
    frames.delete(id);now=time;await fn(time);
  },async wake(time){
    assert.equal(timers.size,1);
    const [id,{fn}]=timers.entries().next().value;
    timers.delete(id);now=time;fn();await Promise.resolve();
  }};
}

test('early high-rate refresh wakes at the next pose and pause cancels pending work',async t=>{
  const p=await playback(t,120);
  await p.refresh(4);
  assert.equal(p.frames.size,0);
  assert.equal(p.timers.values().next().value.delay,5);
  await p.wake(9);
  assert.deepEqual(p.events,[2,'draw','ui']);
  await p.refresh(12);
  const stale=p.timers.values().next().value.fn;
  p.session.stop();
  assert.equal(p.timers.size,0);
  p.session.play();
  stale();
  assert.deepEqual(p.events,[2,'draw','ui']);
  await p.refresh(54);
  assert.equal(p.session.frame,2); // One full loop has elapsed.
  p.detach();
  assert.equal(p.frames.size+p.timers.size,0);
});

test('ordinary refresh keeps the display clock and hidden previews never poll',async t=>{
  const p=await playback(t,60);
  await p.refresh(6);
  assert.equal(p.timers.size,0);
  await p.refresh(17);
  assert.deepEqual(p.events,[2,'draw','ui']);
  await p.refresh(84);
  assert.equal(p.session.frame,1);
  p.detach();
});

test('background transition defers a pending deadline to the next visible refresh',async t=>{
  const p=await playback(t,120);
  await p.refresh(3);
  document.hidden=true;
  await p.wake(9);
  assert.equal(p.timers.size,0);
  assert.deepEqual(p.events,[]);
  document.hidden=false;
  await p.refresh(18);
  assert.deepEqual(p.events,[3,'draw','ui']);
  p.detach();
});

test('object rotation limits apply to live viewport drafts without mutating the input',async t=>{
  const p=await playback(t,24,[[-15,15],[-45,45],[-30,30]]);
  try{
    const draft=[2,0,0,120,-90,20,1,1,1];
    p.session.edit(draft,[3,4,5],false);
    assert.deepEqual(p.view.pose[0].values,[2,0,0,15,-45,20,1,1,1]);
    assert.deepEqual(p.session.values(),p.view.pose[0].values);
    assert.deepEqual(draft,[2,0,0,120,-90,20,1,1,1]);
  }finally{p.detach();}
});

test('export setup failures unlock the timeline and concurrent requests cannot clear cancellation',async t=>{
  const p=await playback(t,24);
  const {view,session}=p;
  const render=()=>session.output('png',64,64,()=>{});
  try{
    session.seek(3);
    view.readCamera=()=>{throw Error('camera unavailable');};
    await assert.rejects(render(),/camera unavailable/);
    assert.equal(session.exporting,false);
    session.seek(4);
    assert.equal(session.frame,4);
    view.readCamera=()=>null;
    view.beginAnimationExport=()=>{throw Error('unexpected capture');};
    const active=render();
    session.cancel();
    const [first,second]=await Promise.allSettled([active,render()]);
    assert.match(first.reason.message,/已停止导出/);
    assert.match(second.reason.message,/正在导出/);
    assert.equal(session.exporting,false);
    assert.equal(session.frame,4);
  }finally{p.detach();}
  await assert.rejects(render(),/关闭/);
});

test('switching projects while preparing an export keeps the new timeline at its start',async t=>{
  const p=await playback(t,24);
  try{
    p.session.seek(4);
    p.view.readCamera=()=>null;
    const render=p.session.output('png',64,64,()=>{});
    p.open('next-project');
    await assert.rejects(render,/已停止导出/);
    assert.equal(p.session.frame,1);
    assert.equal(p.session.exporting,false);
  }finally{p.detach();}
});
