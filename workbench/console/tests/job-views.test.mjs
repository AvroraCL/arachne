import test from 'node:test';
import assert from 'node:assert/strict';
import {jobViews,jobViewOutput} from '../public/job-views.mjs';
import {taskProgress} from '../public/render-progress-ui.mjs';

test('task meters report only real, bounded progress in the running phase',()=>{
  const meter=progress=>taskProgress({status:'running',progress});
  assert.equal(meter({phase:'bake',completed:0,total:4}).value,0);
  assert.equal(meter({phase:'sample',sample:5,total:20}).value,5);
  assert.equal(meter({phase:'sample',sample:5,total:0}),null);
  assert.equal(meter({phase:'stage'}),null);
  assert.equal(taskProgress({status:'cancelled',progress:{phase:'sample',sample:3,total:4}}),null);
});
import {renderSamplePercent} from '../public/uv-selection-geometry.mjs';

test('monitor filters damaged and unfinished jobs and only offers valid actions',()=>{
  const jobs=[
    {id:'broken',status:'corrupt'},
    {id:'previous',type:'paint-backup',status:'failed',revision:4},
    {id:'bake',type:'paint-preview',status:'running',revision:5,progress:{phase:'sample',sample:5,total:13}},
    {id:'render',type:'paint-render',status:'cancelled',revision:4},
    {id:'export',type:'paint-export',status:'completed',revision:5,packageUrl:'/delivery.zip',renderUrl:'/preview.png'},
  ];
  const show=(filter,selected)=>jobViews(jobs,{view:'monitor',filter,selected,revision:5});
  assert.deepEqual(show('active','render'),{visible:[2],selected:2,active:true,retry:false,sampling:true,output:null});
  assert.deepEqual(show('stopped','bake'),{visible:[0,1,3],selected:0,active:false,retry:false,sampling:false,output:null});
  assert.equal(show('stopped','previous').retry,false);
  assert.equal(show('stopped','render').retry,true);
  const output=show('completed','render').output;
  assert.equal(jobViewOutput(jobs[4],output),'/delivery.zip');
  assert.equal(jobViewOutput(jobs[0],show('stopped','broken').output),undefined);
});

test('monitor and render results agree about plugin authorization and pending retries',()=>{
  const jobs=[
    {id:'plugin',type:'paint-render',status:'failed',extensionRenderer:{id:'third-party'}},
    {id:'old',type:'paint-render',status:'interrupted'},
    {id:'retry',type:'paint-render',status:'queued',retryOf:'old'},
  ];
  for(const options of [{view:'monitor',filter:'stopped'},{view:'render',details:true,project:true}]){
    const select=selected=>jobViews(jobs,{...options,selected});
    assert.equal(select('plugin').retry,false);
    assert.match(select('plugin').retryNotice,/授权/);
    assert.equal(select('old').retry,false);
    assert.match(select('old').retryNotice,/正在重试/);
  }
});

test('render queue announces the running job without displaying an unrelated image after failure',()=>{
  const jobs=[
    {id:'queued',type:'paint-render',status:'queued'},
    {id:'running',type:'paint-export',status:'running',progress:{phase:'sample',sample:2,total:3}},
    ...Array.from({length:12},(_,index)=>({id:'ok-'+index,type:'paint-render',status:'completed',renderUrl:'/preview.png'})),
    {id:'failed',type:'paint-render',status:'failed'},
  ];
  const plan=jobViews(jobs,{view:'render',project:true,details:true,selected:'failed'});
  assert.deepEqual(plan.background,{index:1,percent:67,others:1});
  assert.equal(renderSamplePercent(2,3),plan.background.percent);
  assert.equal(renderSamplePercent(3,0),null);
  assert.equal(renderSamplePercent(undefined,3),null);
  assert.equal(renderSamplePercent(4,3),100);
  assert.equal(plan.selected,14);
  assert.equal(plan.result,null);
  jobs[1].type='paint-render';
  const live=jobViews(jobs,{view:'render',project:true,details:true});
  assert.equal(live.selected,1);
  assert.equal(live.result,null);
  assert.equal(jobViews(jobs,{view:'render',project:true,details:true,selected:'ok-0'}).result,2);
  assert.equal(plan.visible.length,13);
  assert.equal(plan.visible.at(-1),14);
  assert.equal(plan.retry,true);
  assert.equal(plan.pending,true);
  assert.equal(plan.active,false);
});

test('render history includes delivered images and cannot redirect stale selections to other jobs',()=>{
  const jobs=[
    {id:'fresh',type:'paint-render',status:'running'},
    {id:'old',type:'paint-render',status:'completed',renderUrl:'/still.png'},
    {id:'delivery',type:'paint-export',status:'completed',renderUrl:'/delivery.png'},
    {id:'building',type:'paint-export',status:'running'},
    {id:'failed',type:'paint-export',status:'failed'},
    {id:'no-image',type:'paint-export',status:'completed',packageUrl:'/package.zip'},
  ];
  const inspect=selected=>jobViews(jobs,{view:'render',project:true,details:true,selected});
  assert.equal(inspect().selected,0);
  const ready=inspect('delivery');
  assert.deepEqual(ready.visible,[0,1,2]);
  assert.equal(ready.selected,2);
  assert.equal(ready.result,2);
  assert.equal(ready.active,false);
  assert.equal(ready.retry,false);
  for(const id of ['deleted','building','failed','no-image']){
    const missing=inspect(id);
    assert.equal(missing.selected,null);
    assert.equal(missing.result,null);
    assert.equal(missing.active,false);
    assert.equal(missing.retry,false);
  }
});

test('retired render jobs keep their history and no longer offer frozen retry',()=>{
  const jobs=[
    {id:'old-failed',type:'paint-render',status:'failed',revision:4,paintSettings:{textureJobId:null}},
    {id:'latest-failed',type:'paint-render',status:'cancelled',revision:4,paintSettings:{width:160,height:128}},
    {id:'old-completed',type:'paint-render',status:'completed',revision:4,cycles:{},renderUrl:'/legacy.png'},
    {id:'old-export',type:'paint-export',status:'interrupted',revision:4,paintSettings:{renderPasses:['depth']}},
  ];
  const stopped=selected=>jobViews(jobs,{view:'monitor',filter:'stopped',revision:4,selected});
  const old=jobViews(jobs,{view:'render',project:true,details:true,selected:'old-failed'});
  assert.equal(old.selected,0);
  assert.equal(old.result,null);
  assert.equal(old.retry,false);
  assert.match(old.retryNotice,/旧版渲染器/);
  assert.equal(stopped('old-export').retry,false);
  assert.equal(stopped('old-export').retryNotice,old.retryNotice);
  assert.equal(stopped('latest-failed').retry,true);
  assert.equal(stopped('latest-failed').retryNotice,undefined);
});

test('result comparison uses matching resolution and crop across path tracer and legacy reports',()=>{
  const crop={crop:true,frame:[800,600],pixels:[64,32,464,332]};
  const jobs=[
    {id:'pending',type:'paint-export',status:'queued'},
    {id:'native',type:'paint-render',status:'completed',renderUrl:'/native.png',render:{resolution:[400,300],region:crop}},
    {id:'full',type:'paint-export',status:'completed',renderUrl:'/full.png',paintSettings:{width:400,height:300}},
    {id:'legacy',type:'paint-render',status:'completed',renderUrl:'/legacy.png',cycles:{resolution:[400,300],render_region:crop}},
    {id:'shifted',type:'paint-render',status:'completed',renderUrl:'/shifted.png',
      render:{resolution:[400,300],region:{...crop,pixels:[65,32,465,332]}}},
  ];
  assert.deepEqual(jobViews(jobs,{view:'result',selected:'pending',reference:'full'}),{
    visible:[1,2,3,4],selected:null,current:1,pending:0,references:[3],reference:3,pixels:[400,300],
  });
});

test('pinned renders resolve past the history menu and cannot wipe against another crop',()=>{
  const jobs=Array.from({length:24},(_,i)=>({id:String(i),type:'paint-render',status:'completed',
    renderUrl:'/out'+i,render:{resolution:[320,240]}}));
  jobs[1].render.region={crop:true,frame:[640,480],pixels:[0,0,320,240]};
  jobs[2].status='failed';
  const plan=jobViews(jobs,{view:'result',slots:['22','1','2','removed']});
  assert.deepEqual(plan.slots,[[22,true],[1,false],null,null]);
  assert.equal(plan.visible.length,20);
});
