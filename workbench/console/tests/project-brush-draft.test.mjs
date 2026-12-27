import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {brushDraft,commitDraftBatch,draftDelta,moveProjectHistory,writeEditJournal,readEditJournal,extendBrushJournal} from '../project-history-store.mjs';

test('packed drafts recover exact brush and mask bytes across layer reordering and history travel',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-brush-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const block=()=>({strokeBlock:gzipSync(randomBytes(128*1024)).toString('base64'),count:64});
  const base={id:'work',name:'绘制',revision:0,schemaVersion:1,workflowType:'pbr_paint',source:{format:'glb'},
    canvas:{width:4096,height:4096},layers:[],assets:{},fonts:{},
    paint:{layers:[],imageDocuments:{sign:{width:8192,height:2048,name:'线条',layers:[
      {id:'ink',kind:'pixel',name:'画笔',maskStrokes:null,strokes:[block()]},
      {id:'shadow',kind:'pixel',name:'阴影',maskStrokes:[block()]}
    ]}}}};
  fs.writeFileSync(path.join(folder,'project.json'),JSON.stringify(base).replaceAll('/','\\/'));
  const draft=path.join(folder,'project-draft.json');
  const first=structuredClone(base);
  first.revision=1;first.updated=new Date(1).toISOString();
  const [mask,ink]=first.paint.imageDocuments.sign.layers.reverse();
  mask.maskStrokes[0].inverted=true;
  ink.strokes.push({rect:[0,0,1,1],color:'#770000',opacity:.2});
  const second=structuredClone(first);
  second.revision=2;second.updated=new Date(2).toISOString();
  second.paint.imageDocuments.sign.layers[1].opacity=.86;
  const batch=[base,first].map((before,i)=>({
    expected:i,limit:50,summary:'paint',delta:brushDraft(before,[first,second][i]).delta
  }));
  assert.ok(JSON.stringify(batch).length<4096);
  fs.mkdirSync(path.join(folder,'.edit-recovery'));
  const event={expected:0,operation:{},...batch[0].delta};
  assert.throws(()=>writeEditJournal(folder,'0'.repeat(46)+'.pending',event),/恢复日志/);
  assert.deepEqual(fs.readdirSync(path.join(folder,'.edit-recovery')),[]);
  const stale=structuredClone(batch);
  stale[0].delta.document.paint.imageDocuments.sign.layers[0].id='moved';
  assert.throws(()=>commitDraftBatch(folder,stale),/增量草稿/);
  const broken=structuredClone(batch);
  broken[1].delta.document.paint.imageDocuments.sign.layers[1].strokes[0].strokeBlock.sha256='broken';
  const key='0'.repeat(46)+'.pending';
  const current=path.join(folder,'.edit-recovery',key+'.json');
  assert.equal(extendBrushJournal(folder,key,event),null);
  const prior={expected:0,operation:{},retained:[],hdr:false,document:first};
  writeEditJournal(folder,key,prior);
  const unmodified=fs.readFileSync(current);
  assert.equal(extendBrushJournal(folder,key,{...event,...broken[1].delta}),null);
  assert.deepEqual(fs.readFileSync(current),unmodified);
  const valid={...event,...batch[1].delta};
  assert.deepEqual(extendBrushJournal(folder,key,valid),{base:null});
  assert.deepEqual(JSON.parse(fs.readFileSync(current))[2],{...prior,document:second});
  assert.deepEqual(readEditJournal(folder,key,'work'),second);
  fs.writeFileSync(current,'truncated');
  assert.equal(extendBrushJournal(folder,key,valid),null);
  assert.equal(fs.readFileSync(current,'utf8'),'truncated');
  assert.throws(()=>commitDraftBatch(folder,broken),/增量草稿/);
  assert.equal(fs.existsSync(draft),false);
  assert.equal(fs.existsSync(path.join(folder,'history.json')),false);
  assert.equal(commitDraftBatch(folder,batch).revision,2);
  assert.deepEqual(JSON.parse(fs.readFileSync(draft)),second);
  const travel=(rev,action)=>moveProjectHistory(folder,'work',rev,action,1,new Date().toISOString()).restored.paint;
  assert.deepEqual(travel(2,'undo'),first.paint);
  assert.deepEqual(travel(3,'undo'),base.paint);
  assert.deepEqual(travel(4,'redo'),first.paint);
  assert.deepEqual(travel(5,'redo'),second.paint);
  assert.throws(()=>commitDraftBatch(folder,batch),{status:409,currentRevision:6});
  const third={...second,revision:7,updated:new Date(7).toISOString(),name:'换机位'};
  const fourth={...structuredClone(third),revision:8,updated:new Date(8).toISOString()};
  fourth.paint.imageDocuments.sign.layers[0].maskStrokes[0].opacity=.4;
  assert.equal(commitDraftBatch(folder,[
    {expected:6,limit:50,summary:'scene',delta:draftDelta(second,third)},
    {expected:7,limit:50,summary:'paint',delta:brushDraft(third,fourth).delta}
  ]).revision,8);
  assert.deepEqual(JSON.parse(fs.readFileSync(draft)),fourth);
});
