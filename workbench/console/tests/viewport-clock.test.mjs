import test from 'node:test';
import assert from 'node:assert/strict';
import {createViewportClock} from '../public/viewport-clock.mjs';
import {viewportCadence} from '../public/uv-selection-geometry.mjs';

function fixture(){
  const requests=[],frames=new Set(),timers=new Set(),errors=[];
  let now=1;
  const host={
    performance:{now:()=>now},document:{hidden:false},reportError:e=>errors.push(e),
    webkit:{messageHandlers:{arachneViewportFrame:{postMessage(){return new Promise(resolve=>requests.push(resolve));}}}},
    requestAnimationFrame:fn=>frames.add(fn)&&fn,cancelAnimationFrame:fn=>frames.delete(fn),
    setTimeout:fn=>timers.add(fn)&&fn,clearTimeout:fn=>timers.delete(fn)
  };
  return {host,requests,frames,timers,errors,elapsed:ms=>now+=ms,...createViewportClock(host)};
}
test('native display pulse is shared, cancellable and never runs idle',async()=>{
  const c=fixture(),drawn=[];
  c.request(()=>{drawn.push(1);c.request(()=>drawn.push(3),true);},true);
  const cancelled=c.request(()=>drawn.push(2),true);
  c.request(()=>{throw Error('view disposed');},true);
  c.request(()=>drawn.push(4),true);
  c.cancel(cancelled);
  assert.equal(c.requests.length,1);
  c.requests[0](144);await Promise.resolve();
  assert.deepEqual(drawn,[1,4]);
  assert.equal(c.errors.length,1);
  c.requests[1](144);await Promise.resolve();
  assert.deepEqual(drawn,[1,4,3]);
  assert.equal(c.timers.size+c.frames.size,0);
  assert.equal(c.requests.length,2);
});
test('ordinary frames, web browsers and hidden windows stay on browser scheduling',()=>{
  const c=fixture();
  c.request(()=>{},false);
  c.host.document.hidden=true;
  c.request(()=>{},true);
  c.host.document.hidden=false;
  delete c.host.webkit;
  c.request(()=>{},true);
  assert.equal(c.frames.size,3);
  assert.equal(c.requests.length,0);
});
test('power saving, 60 Hz or a missing native reply falls back once, then retries',async()=>{
  for(const mode of [0,60,'timeout']){
    const c=fixture();
    const ticket=c.request(()=>assert.fail('late native frame'),true);
    if(mode==='timeout')[...c.timers][0]();else c.requests[0](mode);
    await Promise.resolve();
    assert.equal(c.frames.size,1);
    c.cancel(ticket);
    assert.equal(c.frames.size,0);
    c.request(()=>{},true);
    assert.equal(c.requests.length,1);
    c.elapsed(2100);
    c.request(()=>{},true);
    c.requests[0](144);await Promise.resolve();
    assert.equal(c.timers.size,1);
    c.requests[1](120);await Promise.resolve();
    assert.equal(c.timers.size,0);
  }
});
test('Rust reports callback bursts separately from elapsed time',()=>{
  const samples=[10,0,10,20];
  assert.deepEqual(viewportCadence(samples,100),{samples:4,fps:100,mean:10,p50:10,p95:20,p99:20,max:20,late:1,zero:1});
  assert.equal(viewportCadence(samples).late,null);
  assert.deepEqual(samples,[10,0,10,20]);
  assert.throws(()=>viewportCadence([Infinity]));
});
