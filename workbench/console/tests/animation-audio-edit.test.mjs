import test from 'node:test';
import assert from 'node:assert/strict';
import {aacPriming} from '../public/animation-aac.mjs';
import {filmAudioPlan,mixBlock,rate,dragSound,soundEdit,soundWindow,scheduleGain} from '../public/animation-audio.mjs';

test('cut and fades are sample-accurate over seeks, stereo, block boundaries and silence',()=>{
  const buffer={length:12,numberOfChannels:2,getChannelData:c=>new Float32Array(12).fill(c?-.5:1)};
  const audio={duration:12/rate,cut:{head:2,tail:2,fadeIn:4,fadeOut:2}};
  const layer={buffer,offset:1,volume:.5,...soundWindow(audio)};
  const expected=[0,0,.125,.25,.375,.5,.5,.5,.25,0,0,0];
  const stereo=values=>[...values,...values.map(x=>x?x*-.5:0)];
  assert.deepEqual([...mixBlock([layer],0,12)],stereo(expected));
  for(let i=0;i<12;i++){
    const n=12-i;
    assert.deepEqual([...mixBlock([layer],i,n)],stereo(expected.slice(i)));
    assert.deepEqual([...mixBlock([{...layer,offset:1-i}],0,n)],stereo(expected.slice(i)));
  }
  assert.deepEqual([...mixBlock([{...layer,offset:-12}],0,2)],[0,0,0,0]);
  const ramp=Float32Array.from({length:12},(_,i)=>i/16);
  const mono={...buffer,numberOfChannels:1,getChannelData:()=>ramp};
  const trimmed={...layer,buffer:mono,fadeIn:0,fadeOut:0,offset:-3,volume:1};
  assert.deepEqual([...mixBlock([trimmed],0,2)],[5/16,6/16,5/16,6/16]);
});
test('Web Audio gain automation starts inside each fade with no jump on restart',()=>{
  const samples=[];
  const gain={setValueAtTime:(v,t)=>samples.push(['set',v,Math.round(t*rate)]),
    linearRampToValueAtTime:(v,t)=>samples.push(['ramp',v,Math.round(t*rate)])};
  const layer={length:100,fadeIn:20,fadeOut:40,volume:.5};
  scheduleGain(gain,layer,10,0);
  assert.deepEqual(samples.splice(0),[['set',.25,0],['ramp',.5,10],['set',.5,50],['ramp',0,90]]);
  scheduleGain(gain,layer,80,0);
  assert.deepEqual(samples.splice(0),[['set',.25,0],['ramp',0,20]]);
  scheduleGain(gain,{...layer,fadeIn:60},0,0);
  assert.deepEqual(samples.splice(0),[['set',0,0],['ramp',.5,60],['ramp',0,100]]);
});
test('a non-destructive edit preserves the source and clips a fade at a new edge',()=>{
  const a={duration:1,cut:{head:0,tail:0,fadeIn:8000,fadeOut:8000}};
  const cut=soundEdit(a,{head:40000});
  assert.deepEqual(cut,{head:40000,tail:0,fadeIn:0,fadeOut:8000});
  assert.equal(a.cut.head,0);
  assert.throws(()=>soundEdit(a,{head:rate}));
  assert.throws(()=>soundEdit(a,{tail:-1}));
});

test('reversing an edge drag recovers every sample including at odd frame rates',()=>{
  for(const fps of [23,24,25,29,30,50,59,60,120,239]){
    for(const part of ['head','tail'])for(const frames of [1,2,7,19]){
      const a={duration:4,start:1,cut:undefined};
      const change=part==='head'?frames:-frames;
      const cut=dragSound(a,part,change,fps);
      assert.equal(cut.cut[part],Math.round(frames*rate/fps));
      assert.deepEqual(dragSound(cut,part,-change,fps),a);
    }
  }
  const short={start:99999,duration:1/48000};
  assert.equal(dragSound(short,'move',2,24).start,100000);
  assert.equal(dragSound(short,'head',1,24),short);
  assert.equal(dragSound(short,'tail',-1,24),short);
});

test('CLI selects just the audible project sources, missing local files never cause unannounced mixes',()=>{
  const source={start:1,duration:1,volume:1,packed:true};
  const local={...source,packed:false};
  const clip={fps:24,sounds:[source,local,{...local,muted:true},{...local,volume:0},{...local,start:6}]};
  const range={start:1,end:5};
  assert.deepEqual(filmAudioPlan(clip,range),{tracks:[source],skippedLocal:1});
  assert.throws(()=>filmAudioPlan(clip,range,'on'),/收集到工程/);
  assert.deepEqual(filmAudioPlan(clip,range,'off'),{tracks:[],skippedLocal:0});
  const partial={...source,start:-3,cut:{head:0,tail:40000,fadeIn:0,fadeOut:0}};
  assert.throws(()=>filmAudioPlan({...clip,sounds:[partial]},range,'on'),/所选帧/);
  assert.deepEqual(filmAudioPlan({...clip,sounds:[source,partial]},range,'on'),{tracks:[source],skippedLocal:0});
});

test('AAC explicit timestamps take precedence, and missing end packets fail closed',()=>{
  const packets=Array(6).fill({time:0});
  assert.equal(aacPriming({delay:2112},packets,4000,rate),2112);
  assert.equal(aacPriming(null,packets,4000,rate),0);
  assert.throws(()=>aacPriming({delay:2112},packets,4033,rate),/AAC/);
  packets[0]={time:-21333};
  assert.equal(aacPriming({delay:2112},packets,4000,rate),1024);
});
