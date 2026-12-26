import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {paintToolsExecutable} from '../paint-tools.mjs';

const base={kind:'image',visible:true,maskEnabled:false,opacity:1,x:.5,y:.5,scale:1,rotation:0,stretch:[1,1]};
const documentWith=layers=>({width:64,height:64,colorSpace:'srgb',layers});
const embedded={...base,id:'linked',embedded:{documentId:'child',width:64,height:64}};
const paper={...base,id:'sheet',kind:'shape',shape:{kind:'rectangle',width:64,height:64,
  strokeWidth:0,cornerRadius:0,fill:'#af2c63'}};
const preview=(config,command='image-preview')=>execFileSync(paintToolsExecutable(),[command],
  {input:JSON.stringify(config),stdio:'pipe',maxBuffer:4*1024*1024});

test('drawing resolves embedded content only for participating layers, keeping graph validation',()=>{
  // The unassigned image gives a deterministic error if the child is actually evaluated.
  const cfg={assets:{},imageDocumentId:'main',liveResolution:256,
    paint:{imageDocuments:{main:documentWith([paper]),child:documentWith([{...base,id:'missing',asset:'absent'}])}}};
  const doc=cfg.paint.imageDocuments.main;
  const expected=preview(cfg);
  const png=preview({...cfg,pngDepth:16},'image-export');
  const hidden={...base,id:'off',visible:false};
  for(const stack of [[{...embedded,opacity:0}],[{...embedded,visible:false}],
    [{...hidden,kind:'group'},{...embedded,parentId:'off'}],[hidden,{...embedded,clipped:true}]]){
    doc.layers=[paper,...stack];
    assert.deepEqual(preview(cfg),expected);
    assert.deepEqual(preview({...cfg,pngDepth:16},'image-export'),png);
    const hit=preview({...cfg,imageLayoutProbe:{point:[.5,.5]}});
    assert.equal(JSON.parse(hit).hit,paper.id);
    assert.throws(()=>preview({...cfg,imageLayoutProbe:{layerIds:[embedded.id]}}));
  }
  doc.layers=[paper,embedded];
  assert.throws(()=>preview(cfg));
  doc.layers=[paper,{...embedded,visible:false}];
  cfg.paint.imageDocuments.child.layers=[{...embedded,embedded:{...embedded.embedded,documentId:'main'}}];
  assert.throws(()=>preview(cfg),/循环引用/);
});
