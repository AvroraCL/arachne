import assert from 'node:assert/strict';
import path from 'node:path';
import {createWriteStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {importProjectFile} from '../release-support/windows/project-file.mjs';
import sharp from 'sharp';
import {uvTopology} from '../public/uv-topology.mjs';
import {uvSelectionCommand} from '../public/uv-drawing-selection.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';

// Independent triangle scan conversion at final pixel centers. No selection
// or image-mask implementation code is used to generate the reference.
function reference(layout,size){
  const pixels=new Uint8Array(size*size);
  for(const {vertices,corners} of layout){
    for(let i=0;i<corners.length;i+=3){
      const points=corners.slice(i,i+3).map(idx=>vertices[idx].map(x=>x*size));
      const y0=Math.ceil(Math.min(...points.map(p=>p[1]))-.5);
      const y1=Math.ceil(Math.max(...points.map(p=>p[1]))-.5);
      for(let y=Math.max(0,y0);y<Math.min(y1,size);y++){
        const xs=[];
        for(let j=0;j<3;j++){
          const [a,b]=points[j],[c,d]=points[(j+1)%3];
          if((b>y+.5)!==(d>y+.5))xs.push(a+(y+.5-b)*(c-a)/(d-b));
        }
        if(xs.length!==2)continue;
        const start=Math.max(0,Math.ceil(Math.min(...xs)-.5));
        const end=Math.min(size,Math.ceil(Math.max(...xs)-.5));
        pixels.fill(255,y*size+start,y*size+end);
      }
    }
  }
  return pixels;
}

await withUVBrowser(async({base,project,page,a,until,data})=>{
  const root=base+'/api/projects/'+project;
  const read=async()=>(await fetch(root)).json();
  const send=async operations=>{
    const r=await fetch(root+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,operations})});
    if(!r.ok)throw Error((await r.text()).slice(0,300));
    return r.json();
  };
  const board=page.locator('.editor-area[data-editor=image]:visible').first();
  const menu=name=>page.getByRole('menuitem',{name,exact:true}).click({timeout:6000});
  const archive=async(revision,id,saved)=>{
    const job=await (await fetch(root+'/paint/backup',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision,requestId:'uv-selection-archive'})})).json();
    const done=await until(async()=>{
      const r=await (await fetch(root+'/jobs/'+job.id)).json();
      if(r.status==='failed')throw Error(r.error);
      return r.status==='completed'&&r;
    },'归档 UV 选区');
    const zip=await fetch(new URL(done.archiveUrl,base));
    const file=path.join(data,'uv-selection.arcd');
    await pipeline(zip.body,createWriteStream(file));
    const copy=await importProjectFile(file,base);
    const reopened=await (await fetch(base+'/api/projects/'+copy)).json();
    assert.deepEqual(reopened.paint.imageDocuments[id].selections,[saved]);
    for(const hash of [saved.coverage,saved.outline.nativeMask.asset]){
      const load=project=>readFile(path.join(data,'projects',project,'assets','paint-'+hash+'.png'));
      assert.deepEqual(await load(project),await load(copy));
    }
    console.log('PASS 8K archive reopen and both selection assets');
  };
  let started,submitted,reload;
  page.on('request',r=>{
    if(started&&r.url().endsWith('/paint/image-select'))reload=performance.now();
    if(started&&r.url().endsWith('/paint/commands')&&r.postData()?.includes('saveUVSelection')){
      submitted=r;
      console.log('UV command sent',Math.round(performance.now()-started),'ms after acceptance');
    }
  });
  page.on('response',r=>{
    if(started&&reload&&r.url().endsWith('/paint/image-select'))console.log('Reload saved mask',r.status(),Math.round(performance.now()-reload),'ms');
    if(r.request()===submitted)console.log('UV command response',r.status(),Math.round(performance.now()-started),'ms after acceptance');
  });
  const create=async accept=>{
    await a.menu('所选 UV 转绘制选区');
    const prompt=page.waitForEvent('dialog',{timeout:15000}).then(async dialog=>{
      console.log('Confirm',accept,dialog.message());
      if(accept){started=performance.now();await dialog.accept();}else await dialog.dismiss();
    });
    await Promise.all([menu('按所选 UV 新建画板'),prompt]);
  };
  for(const size of [4096,8192]){
    if(size!==4096)await send([{op:'textureLayout',layout:{Porcelain:{size,tiles:[{number:1001,size}]}}}]);
    const before=await read();
    const request={op:'image',documentId:'fresh',action:'saveUVSelection',parts:[{rect:[0,0,1,1],
      regions:[[[[0,0],[1,0],[1,1]]]]}],patch:{name:'安全'}};
    const setup=[{op:'image',documentId:'fresh',action:'create',patch:{name:'临时',width:512,height:512}},
      {op:'image',documentId:'fresh',action:'addLayer',kind:'pixel',layerId:'a'}];
    await assert.rejects(()=>send([...setup,{...request,parts:[{rect:[0,0,1,1],regions:[],coverage:'a'.repeat(64)}]}]),/不支持的属性/);
    await assert.rejects(()=>send([setup[0],{...setup[1],action:'remove'},request]),/空白像素层/);
    await assert.rejects(()=>send([...setup,{...request,parts:[{rect:[0,0,1,1],regions:[]}]}]),/选区轮廓无效/);
    assert.equal((await read()).revision,before.revision);
    const {layout}=await (await fetch(root+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:before.revision,preview:true,uvMaterial:'Porcelain',uvSet:0})})).json();
    await a.load(project);
    await a.key('4');await a.key('a');
    const count=await a.summary.textContent();
    console.log('Selected',size,count);
    assert.match(count,/岛 78 \/ 78/);
    await create(false);
    assert.equal((await read()).revision,before.revision);
    await create(true);
    try{await board.locator('img.document-uv-guide').waitFor({timeout:20000});}
    catch(e){console.log((await page.locator('body').innerText()).slice(-650));throw e;}
    console.log('UV board visible',Math.round(performance.now()-started),'ms after acceptance');
    const bar=board.getByRole('toolbar',{name:'选区操作栏'});
    await bar.waitFor({timeout:8000});
    console.log('Selection ready',Math.round(performance.now()-started),'ms after acceptance');
    started=0;
    const created=await read();
    assert.equal(created.revision,before.revision+1);
    const [[id,image]]=Object.entries(created.paint.imageDocuments);
    const [saved]=image.selections;
    assert.equal(image.width,size);
    assert.ok(saved.coverage);
    const file=asset=>path.join(data,'projects',project,'assets','paint-'+asset+'.png');
    console.log('Saved',size,saved.rect,saved.outline.nativeMask?.asset);
    const proxy=await sharp(file(saved.coverage)).metadata();
    assert.equal(proxy.width,4096);
    if(size===8192){
      const mask=await sharp(file(saved.outline.nativeMask.asset)).metadata();
      assert.equal(mask.width,8192);
      assert.equal(mask.height,8192);
      assert.equal(mask.depth,'ushort');
    }
    const img=sharp(file(saved.outline.nativeMask?.asset??saved.coverage),{ignoreIcc:true});
    const pixels=size===8192?await img.toColourspace('grey16').raw({depth:'ushort'}).toBuffer():
      await img.greyscale().raw().toBuffer();
    const raw=size===8192?new Uint16Array(pixels.buffer,pixels.byteOffset,pixels.byteLength/2):pixels;
    const factor=size===8192?257:1;
    const expected=reference(layout,size);
    let error=0,occupied=0,mixed=0;
    for(let i=0;i<expected.length;i++){
      if(expected[i])occupied++;
      if(expected[i]*factor!==raw[i])error++;
      if(i%2&&raw[i]!==raw[i-1])mixed++;
    }
    console.log('reference',size,{error,occupied,mixed});
    assert.equal(error,0);
    assert.ok(mixed>0&&occupied>size*size/2);
    const undo=async()=>{
      await board.getByLabel('图像文档画布').focus();
      await page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z');
    };
    if(size===8192){
      await archive(created.revision,id,saved);
      await bar.getByRole('button',{name:'创建蒙版',exact:true}).click();
      await until(async()=>(await read()).revision>created.revision,'创建蒙版');
      const masked=await read();
      assert.equal(masked.paint.imageDocuments[id].layers[0].maskRaster?.asset,saved.outline.nativeMask.asset);
      await undo();
      await until(async()=>(await read()).revision>masked.revision,'撤销蒙版');
      assert.deepEqual((await read()).paint.imageDocuments[id],image);
    }
    await undo();
    await until(async()=>!(await read()).paint.imageDocuments?.[id],'撤销画板');
    assert.deepEqual((await read()).paint.assets,before.paint.assets);
    console.log('PASS cancel, create, undo',size);
  }

  // Edge case on the same project: 100 independent one-native-pixel stripes.
  // All are entirely between ordinary 4K centers. A 4K-only preview used to
  // reject this transaction before its high-resolution snapshot was made.
  const strips=Array.from({length:100},(_,node)=>{
    const x=node*2/8192,r=x+1/8192;
    return {node,primitive:0,vertices:[[x,.25],[r,.25],[r,.75],[x,.75]],
      corners:[0,1,2,0,3,2],faces:[0,1],islands:[0,0]};
  });
  const documentId='thin',patch={width:8192,height:8192,name:'原像素细节'};
  const op=uvSelectionCommand(uvTopology(strips),
    {slot:'Porcelain',page:1001,set:0,mode:3,ids:new Set(strips.map(s=>s.node))},
    documentId,patch,()=>true);
  assert.equal(op.action,'saveUVSelection');
  await send([{op:'image',documentId,action:'create',patch},
    {op:'image',documentId,action:'addLayer',layerId:'ink',kind:'pixel'},op]);
  const [thin]=(await read()).paint.imageDocuments[documentId].selections;
  const file=id=>path.join(data,'projects',project,'assets','paint-'+id+'.png');
  const proxy=await sharp(file(thin.coverage)).greyscale().raw().toBuffer();
  assert.equal(proxy[1024*4096],128);
  let selected=0;
  for(const pixel of proxy)if(pixel)selected++;
  assert.equal(selected,204800);
  const raw=await sharp(file(thin.outline.nativeMask.asset)).toColourspace('grey16').raw({depth:'ushort'}).toBuffer();
  const codes=new Uint16Array(raw.buffer,raw.byteOffset,raw.byteLength/2);
  let mismatch=0;
  for(let y=0;y<8192;y++)for(let x=0;x<8192;x++)
    if(codes[y*8192+x]!==((y>=2048&&y<6144&&x<200&&!(x%2))?65535:0))mismatch++;
  assert.equal(mismatch,0);
  console.log('PASS 100 single-pixel 8K strips, half-coverage brush preview, exact native mask');
});
