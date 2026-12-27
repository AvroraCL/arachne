import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {playFlow,validateFlow,readPath,until} from '../public/ui-flow.mjs';
import {controls,waitForViewportDraws} from '../public/ui-controls.mjs';

const flow=(...steps)=>({version:1,steps});

test('shipped M-01 workflow is valid, including state readback',async()=>{
  const file=new URL('../../../examples/ui/m01.json',import.meta.url);
  const script=validateFlow(JSON.parse(await readFile(file,'utf8')));
  assert.ok(script.steps.some(s=>s.op==='assert'&&s.path.startsWith('paint.')));
  assert.ok(script.steps.some(s=>s.op==='checkpoint'));
  const ready=script.steps.findIndex(s=>s.op==='wait'&&s.path==='viewport.previewReady'&&s.equals===true);
  const reveal=script.steps.findIndex(s=>s.target==='texture.diameter');
  assert.ok(ready>0&&ready<reveal);
});

test('a slow workspace switch is delivered once without extending other clicks or explicit timeouts',async t=>{
  // Advance past the old 15 s deadline after delivery, without sleeping in CI.
  let timer,limit;
  t.mock.method(AbortSignal,'timeout',ms=>{
    timer=new AbortController();
    limit=ms;
    return timer.signal;
  });
  const clicks=[];
  const host={
    snapshot:()=>({project:'m01',revision:0}),idle(){},locate(){},
    perform(step,control,signal,issue){
      issue();
      clicks.push(step.target);
      if(limit<=16000)timer.abort(Error('deadline'));
    }
  };
  const run=step=>playFlow(flow(step),host,{signal:new AbortController().signal});
  const workspace={op:'click',target:'workspace.material'};
  assert.equal((await run(workspace)).passed,true);
  const short=await run({...workspace,timeout:1000});
  assert.equal(limit,1000);
  assert.equal(short.error,'deadline');
  assert.equal(short.canResume,false);
  assert.equal((await run({op:'click',target:'history.undo'})).error,'deadline');
  assert.equal(limit,15000);
  assert.deepEqual(clicks,['workspace.material','workspace.material','history.undo']);
});

test('preview wait covers the live 4K frame and all visible slots without blocking camera readiness',t=>{
  const face={isConnected:true,closest:()=>null,getClientRects:()=>[{}]};
  let views=[],moving=false,busy=false,live=true,slot=true;
  const editor={viewport:{viewMoving:()=>moving,slotPreviewPending:()=>slot}};
  const host=controls({areas:{editorFor:()=>editor},busy:()=>busy,previewPending:()=>live});
  const ready=()=>host.read(null,'viewport.previewReady');
  const saved={document:globalThis.document,getComputedStyle:globalThis.getComputedStyle};
  t.after(()=>{for(const [key,value] of Object.entries(saved)){
    if(value===undefined)delete globalThis[key];else globalThis[key]=value;
  }});
  globalThis.document={querySelectorAll:()=>views};
  globalThis.getComputedStyle=()=>({visibility:'visible'});
  assert.equal(ready(),false);
  views=[face];
  assert.equal(host.view(),editor);
  assert.equal(ready(),false);
  live=false;assert.equal(ready(),false);
  slot=false;assert.equal(ready(),true);
  moving=true;assert.equal(ready(),false);
  moving=false;busy=true;assert.equal(ready(),false);
  busy=false;live=true;assert.equal(ready(),false);
  live=false;views=[face,face];assert.equal(ready(),false);
});

test('capture waits for both submitted draws and frees fences on success, cancellation and loss',async t=>{
  const saved={document:globalThis.document,getComputedStyle:globalThis.getComputedStyle};
  t.after(()=>{for(const [key,value] of Object.entries(saved)){
    if(value===undefined)delete globalThis[key];else globalThis[key]=value;
  }});
  const events=[];
  const pane=(name,status)=>{
    const gl={SYNC_GPU_COMMANDS_COMPLETE:1,TIMEOUT_EXPIRED:2,WAIT_FAILED:3,
      fenceSync:()=>name,flush:()=>events.push('flush '+name),
      clientWaitSync:()=>status(),isContextLost:()=>false,
      deleteSync:key=>events.push('delete '+key)};
    return {isConnected:true,closest:()=>null,getClientRects:()=>[{}],
      querySelector:()=>({getContext:()=>gl})};
  };
  const signal=new AbortController(),left=pane('left',()=>1),hidden=pane('hidden',()=>3);
  let polls=0,right=pane('right',()=>++polls===1?2:1);
  globalThis.document={querySelectorAll:()=>[left,right,hidden]};
  globalThis.getComputedStyle=e=>({visibility:e===hidden?'hidden':'visible'});
  assert.equal(await waitForViewportDraws(signal.signal),2);
  assert.equal(polls,2);
  const complete=['flush left','flush right','delete left','delete right'];
  assert.deepEqual(events.splice(0),complete);
  right=pane('right',()=>3);
  await assert.rejects(waitForViewportDraws(signal.signal),/图形设备/);
  assert.deepEqual(events.splice(0),complete);
  right=pane('right',()=>2);
  const pending=waitForViewportDraws(signal.signal);
  signal.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.deepEqual(events,complete);
});

test('reject malformed or unsafe steps before executing the first operation',()=>{
  for(const invalid of [
    {op:'eval',value:'alert(1)'},{op:'click',target:'material.fill',x:40},
    {op:'set',target:'texture.size',value:{}},{op:'pause',ms:-1},
    {op:'view',value:{eye:[1,2,3]}},{op:'checkpoint',name:'../foo'},
    {op:'assert',path:'paint.constructor.name',equals:'Object'},
    {op:'wait',path:'revision',equals:1,timeout:Infinity},
    {op:'click',target:'history.undo',writes:2}
  ])assert.throws(()=>validateFlow(flow({op:'click',target:'history.undo'},invalid)),/第 2 步/);
  const point={op:'checkpoint',name:'初始'};
  assert.throws(()=>validateFlow(flow(point,point)),/重名/);
  assert.throws(()=>validateFlow({version:2,steps:[point]}));
});

test('reads own properties and preserves zero, false and null',()=>{
  const state={layers:[{count:0,active:false,label:null}]};
  assert.equal(readPath(state,'layers.0.count'),0);
  assert.equal(readPath(state,'layers.0.active'),false);
  assert.equal(readPath(state,'layers.0.label'),null);
  assert.equal(readPath(state,'layers.0.toString'),undefined);
});

test('wait responds to cancellation and deadlines',async()=>{
  const controller=new AbortController();
  const pending=until(()=>false,controller.signal);
  controller.abort(Error('cancel'));
  await assert.rejects(pending,/cancel/);
  await assert.rejects(until(()=>false,AbortSignal.timeout(8)),{name:'TimeoutError'});
});

test('Rust preserves gesture endpoints, pressure and pen lifts while limiting preview work',async()=>{
  const {planUIGesture}=await import('../public/uv-selection-geometry.mjs');
  const step={op:'stroke',target:'image.brush',writes:1,value:{plane:'material',layer:'ink',document:'doc',
    duration:25000,brush:{uv:true,radius:.02,opacity:1,hardness:.5,breaks:[100],
      stamps:Array.from({length:1500},(_,i)=>[i/1500,.25,(i%5)/5])}}};
  const saved=structuredClone(step),frames=planUIGesture(step);
  assert.deepEqual(frames[0],[0,0]);
  assert.deepEqual(frames.at(-1),[1499,5000]);
  assert.ok(frames.length<160);
  assert.deepEqual(step,saved);
  step.value.brush.stamps[1][2]=1.1;
  assert.throws(()=>validateFlow(flow(step)),/轨迹/);
  step.value.brush.stamps[1][2]=0;
  step.value.brush.breaks=[99,1];
  assert.throws(()=>validateFlow(flow(step)),/轨迹/);
});

test('drawing transforms accept legacy scale and validate both recorded axes',()=>{
  const step={op:'drag',target:'image.transform',writes:1,value:{kind:'layout',document:'doc',ids:['a'],
    mask:false,path:[[0,.5,.5,0,0,1,0],[80,.5,.5,0,0,1.5,0]]}};
  assert.equal(validateFlow(flow(step)).steps[0],step);
  step.value.path[0].push(1);step.value.path[1].push(.75);
  assert.equal(validateFlow(flow(step)).steps[0],step);
  step.value.path[1][7]=0;
  assert.throws(()=>validateFlow(flow(step)));
});

test('invalid canvas geometry, wrong controls and unsafe transforms fail preflight',()=>{
  const stroke={op:'stroke',target:'texture.brush',writes:1,value:{ink:'#bb33cc',channel:'color',
    slot:'Porcelain',width:800,height:600,scale:1,diameter:16,path:[[0,.4,.45],[90,.5,.55]]}};
  assert.equal(validateFlow(flow(stroke)).steps[0],stroke);
  const ref={number:1011,index:0,asset:'b'.repeat(64),reveal:false};
  const mask=(patch={},extra={})=>validateFlow(flow({...stroke,value:{...stroke.value,maskTarget:{...ref,...patch},...extra}}));
  assert.deepEqual(mask().steps[0].value.maskTarget,ref);
  for(const bad of [{number:1000},{number:2000},{index:-1},{index:1.2},{reveal:'false'},{asset:'abc'},{extra:true}]){
    assert.throws(()=>mask(bad));
  }
  assert.throws(()=>mask({},{mode:'smear',channels:['color']}));
  const pen=(pressure,path=[[0,.4,.45,.2],[90,.5,.55,1]])=>
    validateFlow(flow({...stroke,value:{...stroke.value,pressure,path}}));
  for(const axes of ['size','opacity','both'])assert.equal(pen(axes).steps[0].value.pressure,axes);
  assert.throws(()=>pen('bad'));
  for(const path of [[[0,0,0]],[[0,0,0,-.001]],[[0,0,0,1.1]],[[0,0,0,.2],[50,.4,.4]],[[0,8.1,0,.8]]]){
    assert.throws(()=>pen('both',path));
  }
  for(const patch of [{width:1e6},{diameter:0},{path:[[0,0,0],[70,.5,.5],[1,0,0]]},
    {path:[]},{path:[[0,1e12,0]]}]){
    assert.throws(()=>validateFlow(flow({...stroke,value:{...stroke.value,...patch}})));
  }
  for(const bad of [
    {...stroke,writes:0},{...stroke,target:'history.undo'},
    {op:'drag',target:'viewport.transform',writes:1,value:{kind:'objects',ids:[2],model:'abc',path:[Array(17).fill(0)]}},
    {op:'drag',target:'material.select.foo',writes:1,value:{kind:'layer',to:'foo',placement:'below',duration:55}},
    {op:'drag',target:'image.transform',writes:1,value:{kind:'layout',document:'doc',ids:['a'],mask:false,path:[[0,.5,.5,0,0,-1,0]]}}
  ])assert.throws(()=>validateFlow(flow(bad)));
});

test('preflight checks the recorded clone donor, synchronized channels and path graph',()=>{
  const clone={ink:'#aabbcc',slot:'Porcelain',channel:'color',width:800,height:600,scale:1,
    diameter:12,path:[[0,.4,.5],[50,.45,.6]],mode:'clone',channels:['color','height'],offset:[-50,34]};
  const validate=patch=>validateFlow(flow({op:'stroke',target:'texture.brush',writes:1,value:{...clone,...patch}}));
  const smear={mode:'smear',offset:undefined};
  const pattern={shape:'rivet',seed:123,tint:'#cdcdcd',angle:90,spacing:85,spread:0,gravity:300,
    smooth:true,nodes:[{source:'random',target:'tint',gain:1,period:2}]};
  const path={mode:'path',offset:undefined,pattern};
  for(const patch of [{},smear,path,{opacity:1,hardness:0},{...smear,hardness:50},{...path,opacity:70}])
    assert.doesNotThrow(()=>validate(patch));
  for(const patch of [{opacity:0},{opacity:1.25},{opacity:101},{hardness:-1},{hardness:null},{...path,hardness:50}])
    assert.throws(()=>validate(patch));
  for(const patch of [{mode:'paint'},{mode:'eraser'}, {offset:[0,301]}, {offset:[-321,0]}, {offset:[11]},
      {channels:['color','color']},{channels:['roughness']},{channels:['color','other']},
      {...smear,path:[[0,.4,.5]]}, {mode:'smear'}, {...path,pattern:{...pattern,seed:-1}},
      {...path,pattern:{...pattern,nodes:[{...pattern.nodes[0],target:'unknown'}]}},
      {...path,pattern:{...pattern,shape:'unknown'}}])
    assert.throws(()=>validate(patch));
});

test('both agent manuals contain equivalent executable demos without project edits',async()=>{
  let previous;
  for(const lang of ['zh','en']){
    const source=await readFile(new URL('../../../manual/'+lang+'/teaching.md',import.meta.url),'utf8');
    const demo=validateFlow(JSON.parse(source.split('```json')[1].split('```')[0]));
    const steps=demo.steps.map(({caption,...s})=>s);
    assert.equal(steps.length,7);
    assert.deepEqual(steps.at(-1),{op:'checkpoint',name:'brush'});
    assert.ok(steps.every(s=>!s.writes));
    if(previous)assert.deepEqual(steps,previous);
    previous=steps;
  }
});

test('ordinary workbench has no recording menu, command or mounted recorder panel',async()=>{
  for(const name of ['paint.html','paint-command-picker.mjs','paint-ui.mjs','ui-session.mjs','ui-session.css']){
    const source=await readFile(new URL('../public/'+name,import.meta.url),'utf8');
    assert.doesNotMatch(source,/open-ui-flow|flow-dock|getDisplayMedia|data-rec\b|data-play\b/);
  }
});
