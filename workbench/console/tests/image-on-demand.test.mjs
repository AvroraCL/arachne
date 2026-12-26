import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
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

test('windowed image layers match full PNG sampling under rotation, stretch and clipping',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'arachne-placed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const [width,height]=[301,175];
  const pixels=Buffer.alloc(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const p=(y*width+x)*4;
    pixels[p]=x*7+y;pixels[p+1]=x-y*13;pixels[p+2]=x*y;pixels[p+3]=y*9+x*2;
  }
  const asset=join(dir,'placed.png');
  const layer={...base,id:'placed',scale:width/4096,asset:'source'};
  const read=(x,y,size)=>{
    const bytes=preview({assets:{source:asset},liveResolution:256,imageDocumentId:'main',
      paint:{imageDocuments:{main:documentWith([layer])}},imageWindow:[x,y,size],imageWindowOnly:true});
    assert.equal(bytes[0],87);
    return bytes.subarray(1);
  };
  for(const depth of [8,16]){
    const png=await sharp(pixels,{raw:{width,height,channels:4}})
      .toColourspace(depth===16?'rgb16':'srgb').png().toFile(asset);
    assert.equal(png.width,width);
    assert.equal((await sharp(asset).metadata()).bitsPerSample,depth);
    for(const rotation of [0,31.45,90]){
      layer.rotation=rotation;
      layer.stretch=[1.25,.81];
      const full=read(1792,1792,512);
      assert.ok(full.some(v=>v!==0));
      for(const [x,y] of [[1,1],[103,189],[202,211],[344,201]]){
        const crop=read(1792+x,1792+y,77);
        for(let j=0;j<77;j++){
          const start=((y+j)*512+x)*4;
          assert.ok(full.subarray(start,start+77*4).equals(crop.subarray(j*77*4,(j+1)*77*4)));
        }
      }
    }
  }
});
