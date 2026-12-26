import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {callProjectStorage} from '../project-transaction.mjs';
import {commitProjectRevision,moveProjectHistory} from '../project-history-store.mjs';

function fixture(t){
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-projects-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const projects=path.join(data,'projects');
  const dir=path.join(projects,'paint');
  fs.mkdirSync(dir,{recursive:true});
  const doc={workflowType:'pbr_paint',id:'paint',source:{},name:'图稿',revision:1};
  const file=path.join(dir,'project.json');
  fs.writeFileSync(file,JSON.stringify(doc));
  const manage=(args,root=dir)=>callProjectStorage(root,'manage-project',{
    id:'paint',action:'rename',name:'新稿',revision:1,updated:'2026-12-20T00:00:00Z',...args
  });
  return {data,dir,file,projects,doc,manage};
}

test('rename affects only the working copy and preserves raw data, history and the last saved version',t=>{
  const {dir,file,doc,manage}=fixture(t);
  const draft=path.join(dir,'project-draft.json');
  const history=path.join(dir,'history.json');
  fs.writeFileSync(history,'{"undo":[],"redo":[]}');
  const content='{"big":9007199254740993,"pixels":[0.00100, 2]}';
  fs.writeFileSync(draft,JSON.stringify({...doc,revision:4,untitled:true}).slice(0,-1)+',"paint":'+content+'}');
  assert.deepEqual(manage({revision:3}),{conflict:4});
  assert.equal(manage({revision:4}).revision,5);
  assert.equal(manage({revision:5}).revision,5);
  const bytes=fs.readFileSync(draft,'utf8');
  assert.ok(bytes.includes(content));
  assert.equal(JSON.parse(bytes).name,'新稿');
  assert.equal(JSON.parse(bytes).untitled,undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),doc);
  assert.equal(fs.readFileSync(history,'utf8'),'{"undo":[],"redo":[]}');
});

test('renaming a project survives earlier undo states, multiple steps and a pending redo',t=>{
  const {dir,file,doc,manage}=fixture(t);
  const time='2026-12-20T00:00:00Z';
  const draft=path.join(dir,'project-draft.json');
  const saved=()=>JSON.parse(fs.readFileSync(fs.existsSync(draft)?draft:file));
  const edit=opacity=>{
    const current=saved();
    const next={...current,paint:{layers:[{id:'ink',kind:'fill',opacity}]}};
    return commitProjectRevision(dir,current.revision,next,time,{summary:'修改不透明度'}).revision;
  };
  const travel=(direction,steps=1)=>moveProjectHistory(dir,doc.id,saved().revision,direction,steps,time).restored;
  fs.writeFileSync(file,JSON.stringify({...doc,schemaVersion:1,canvas:{width:256,height:256},
    layers:[],assets:{},fonts:{},source:{format:'glb'},paint:{layers:[]}}));
  assert.equal(edit(.5),2);
  assert.equal(manage({revision:2}).revision,3);
  assert.equal(edit(.25),4);
  const first=travel('undo',2);
  assert.deepEqual(first.paint.layers,[]);
  assert.equal(first.name,'新稿');
  assert.equal(manage({revision:first.revision,name:'定稿'}).name,'定稿');
  const second=travel('redo');
  assert.equal(second.paint.layers[0].opacity,.5);
  assert.equal(second.name,'定稿');
  assert.equal(travel('redo').name,'定稿');
  assert.equal(travel('undo',2).name,'定稿');
});

test('sizes are scoped to the selected project, not linked resources or duplicate names',t=>{
  const {data,projects,dir,file,doc,manage}=fixture(t);
  const shared=path.join(data,'model-sources');
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared,'model.glb'),Buffer.alloc(5000));
  fs.symlinkSync(shared,path.join(dir,'source'),'junction');
  const second=path.join(projects,'second');
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second,'project.json'),JSON.stringify({...doc,id:'second'}));
  const list=()=>callProjectStorage(projects,'catalog-sized',null);
  assert.equal(list().find(x=>x.id==='paint').sizeBytes,fs.statSync(file).size);
  assert.equal(manage({}).name,'新稿');
  assert.equal(list().find(x=>x.id==='second').name,'图稿');
});

test('reject wrong paths, links, stale revisions, invalid names and mismatched IDs without a write',t=>{
  const {projects,dir,doc,file,manage}=fixture(t);
  for(const name of [' ','bad\nname','a'.repeat(101)])assert.equal(manage({name}).error,'name');
  assert.equal(manage({id:'..'}).error,'id');
  const link=path.join(projects,'alias');
  fs.symlinkSync(dir,link,'junction');
  assert.equal(manage({id:'alias'},link).error,'id');
  assert.deepEqual(manage({revision:0,action:'recycle'}),{conflict:1});
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),doc);
  fs.writeFileSync(file,JSON.stringify({...doc,id:'changed'}));
  assert.equal(manage({}).error,'document');
});
