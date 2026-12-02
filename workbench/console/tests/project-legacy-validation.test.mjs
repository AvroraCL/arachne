import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Rust validates old layer records before committing or creating a project copy',t=>{
  const data=mkdtempSync(path.join(os.tmpdir(),'arachne-legacy-validation-'));
  t.after(()=>rmSync(data,{recursive:true,force:true}));
  const store=new URL('../store.mjs',import.meta.url).href;
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {atomic,commit,forkProject,projectDir,projectHistory,read,travel} from ${JSON.stringify(store)};

    const id='historical',folder=projectDir(id),filename=path.join(folder,'project.json');
    const layer={name:'原始图层\\ud83d',type:'group',x:0,y:0,width:100,height:70,rotation:0,
      scaleX:1,scaleY:1,opacity:1,strokeWidth:0,visible:true,locked:false,parentId:null,fill:'#9ae8',stroke:'none'};
    const rect={...layer,id:'main',type:'rect',parentId:'group',mask:{kind:'clip',type:'rect',x:0,y:0,width:25,height:23},
      surfaceRegions:[{id:'outline',name:'待对照',points:[[0,0],[1,0],[.7,.75],[0,1]]}]};
    const design={version:1,space:{id:'top',name:'顶面',purpose:''},brief:'说明\\ud83d',masterAssetId:null,
      policy:'draft',roles:{main:'geometry'},assets:{},reviews:{},rules:[{
        id:'coverage',kind:'mask',name:'保留蒙版',priority:'must',maskKind:'clip',targets:['main'],
        source:{kind:'user_request',note:'保持原形状'}
      }]};
    atomic(filename,{id,name:'旧工程',revision:0,schemaVersion:1,canvas:{width:256,height:512},
      layers:[{...layer,id:'group'},rect],assets:{},fonts:{},source:{format:'glb'},design});
    const before=fs.readFileSync(filename);
    const invalid=[
      [/画布尺寸无效/,doc=>{doc.canvas.width=255;}],
      [/父组无效/,doc=>{doc.layers[0].parentId='group';}],
      [/蒙版矩形无效/,doc=>{doc.layers[1].mask.width=0;}],
      [/多边形不能自交/,doc=>{doc.layers[1].surfaceRegions[0].points=[[0,0],[1,1],[0,1],[.8,0]];}],
      [/蒙版和文字条目需要一个目标/,doc=>{doc.design.rules[0].targets=[];}]
    ];
    for(const [reason,change] of invalid)
      assert.throws(()=>commit(id,0,doc=>{change(doc);return doc;},'无效修改'),reason);
    assert.deepEqual(fs.readFileSync(filename),before);
    assert.equal(projectHistory(id).undoCount,0);
    assert.equal(fs.existsSync(path.join(folder,'history-snapshots')),false);

    const saved=commit(id,0,doc=>{doc.layers[1].x=12;return doc;},'移动旧图层');
    assert.equal(read(id).layers[1].name,rect.name);
    assert.equal(saved.design.brief,design.brief);
    const undo=travel(id,1,'undo');
    assert.equal(undo.layers[1].x,0);
    assert.equal(travel(id,2,'redo').layers[1].x,12);

    const snapshot=read(id);
    const invalidCopy=structuredClone(snapshot);
    invalidCopy.layers[1].fill='invalid';
    await assert.rejects(forkProject(id,invalidCopy,'错误副本'),/十六进制颜色/);
    assert.deepEqual(fs.readdirSync(path.dirname(folder)),[id]);
    const copy=await forkProject(id,snapshot,'有效副本');
    assert.notEqual(copy.id,id);
    assert.deepEqual(read(copy.id).layers,snapshot.layers);
    assert.deepEqual(read(copy.id).design,design);
  `],{encoding:'utf8',env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  assert.equal(run.status,0,run.stderr);
});
