// Render a crop of M-01's real 4K markings through the UV canvas. A small
// shared material must not downsample a larger, independent texture at 1:1.
import {readFile} from 'node:fs/promises';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import sharp from 'sharp';
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const doc=await (await fetch(base+'/api/projects/'+project)).json();
  const asset=Object.values(doc.paint.assets).find(a=>a.name.includes('M-01'));
  assert.equal(asset.width,4096);
  const response=await fetch(base+'/api/projects/'+project+'/paint/commands',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,operations:[{op:'textureLayout',layout:{
      Porcelain:{size:1024,tiles:[{number:1001,size:512},{number:1012,size:4096,asset:asset.id}]}
    }}]})
  });
  assert.ok(response.ok);
  const update=async data=>{
    const revision=(await (await fetch(base+'/api/projects/'+project)).json()).revision;
    const response=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{
      method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({revision,...data})
    });
    assert.ok(response.ok);
    return response.json();
  };
  const {layout}=await update({preview:true,uvMaterial:'Porcelain',uvSet:0});
  const first=layout[0];
  await update({operation:{type:'uvEdit',material:'Porcelain',udim:true,changes:[{
    node:first.node,primitive:first.primitive,points:first.vertices.map(([u,v],i)=>[i,u+1,v-1])
  }]}});
  await a.load(project);
  const result=await page.evaluate(async({id,asset})=>{
    const {uvTexturePages}=await import('/uv-texture-pages.mjs');
    const {readTile}=await import('/texture-layout.mjs');
    const doc=await (await fetch('/api/projects/'+id)).json();
    const controller=new AbortController();
    const bitmap=await createImageBitmap(await readTile(id,asset,controller.signal));
    try{
      const canvas=document.createElement('canvas'),w=canvas.width=1280,h=canvas.height=768;
      const g=canvas.getContext('2d',{willReadFrequently:true});
      // Pick the densest part of the lettering from a low-cost thumbnail.
      g.drawImage(bitmap,0,0,256,256);
      const thumbnail=g.getImageData(0,0,256,256).data;
      let x=0,y=0,best=0;
      for(let j=0;j<=256-h/16;j+=8)for(let i=0;i<=256-w/16;i+=8){
        let count=0;
        for(let row=j;row<j+h/16;row++)for(let col=i;col<i+w/16;col++)count+=thumbnail[(256*row+col)*4];
        if(count>best){x=i*16;y=j*16;best=count;}
      }
      g.clearRect(0,0,w,h);g.drawImage(bitmap,-x,-y);
      const original=g.getImageData(0,0,w,h).data;
      const {promise,resolve}=Promise.withResolvers();
      const pages=uvTexturePages(controller.signal,resolve);
      const draw=()=>{
        g.clearRect(0,0,w,h);
        pages(g,doc,'Porcelain',{width:w,height:h,size:4096,left:-4096-x,top:4096-y},1,'color');
      };
      draw();
      let timeout;
      try{
        await Promise.race([promise,new Promise((_,reject)=>{
          timeout=setTimeout(()=>reject(Error('UV tiles timed out')),10000);
        })]);
      }finally{clearTimeout(timeout);}
      draw();
      const actual=g.getImageData(0,0,w,h).data;
      let different=0,ink=0;
      for(let i=w*28*4;i<actual.length;i+=4){
        if(original[i])ink++;
        if(original[i]!==actual[i]||original[i+1]!==actual[i+1]||original[i+2]!==actual[i+2]||original[i+3]!==actual[i+3])different++;
      }
      return {x,y,ink,different};
    }finally{bitmap.close();controller.abort();}
  },{id:project,asset:asset.id});
  console.log('M-01 4K decal at 1:1 over a 512 base',result);
  assert.ok(result.ink>1000);
  assert.equal(result.different,0);
  const guides=await page.evaluate(async id=>{
    const {uvTexturePages}=await import('/uv-texture-pages.mjs');
    const {drawUVOverlay}=await import('/uv-overlay.mjs');
    const doc=await (await fetch('/api/projects/'+id)).json();
    const view={width:256,height:176,size:192,sizeY:128,left:-172,top:148};
    const controller=new AbortController();
    try{
      const pages=uvTexturePages(controller.signal,()=>{});
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
      const draw=grid=>{
        drawUVOverlay(canvas,view,null,0,null,null,{grid,fixedGrid:true,divisions:8},null,null,null,null,512,
          g=>pages(g,doc,'Porcelain',view,0,null));
        const alpha=(x,y)=>ctx.getImageData(x,y,1,1).data[3];
        return [alpha(116,62),alpha(62,84),alpha(42,62),alpha(212,62),alpha(222,62)];
      };
      return {shown:draw(true),hidden:draw(false)};
    }finally{controller.abort();}
  },project);
  console.log('M-01 1012 fixed grid alpha',guides);
  const [u,v,empty,border,outside]=guides.shown;
  assert.ok(u>0&&v>0&&border>0);
  assert.equal(empty+outside,0);
  assert.deepEqual(guides.hidden,[0,0,0,0,0]);
  async function save(label,format='PNG'){
    await a.menu('导出 UV 布局 '+format);
    const pending=page.waitForEvent('download');
    await page.getByRole('menuitem',{name:label,exact:true}).click();
    const file=await pending;
    return {name:file.suggestedFilename(),bytes:await readFile(await file.path())};
  }
  const primary=await a.editor.locator('.editor-status-text').first().textContent();
  console.log('M-01 1001 independent resolution:',primary);
  assert.match(primary,/1001.*512 × 512/);
  await until(()=>a.editor.getByLabel('UV 画布').evaluate(c=>c.width>=1024),'1001 采用 512，保留共享贴图 1024 预览');
  const single=await save('UDIM 1012');
  assert.equal(single.name,'Porcelain-UV.1012.png');
  const archive=await save('全部有线稿的瓦片 (.zip)');
  const files=unzipSync(archive.bytes);
  assert.deepEqual(Object.keys(files),['Porcelain-UV.1001.png',single.name]);
  assert.ok(Buffer.from(files[single.name]).equals(single.bytes));
  const alpha=async(file,size)=>{
    const {data,info}=await sharp(file).extractChannel('alpha').raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([info.width,info.height],[size,size]);
    assert.ok(data.some(Boolean));
    return data;
  };
  await alpha(files['Porcelain-UV.1001.png'],512);
  const outline=await alpha(single.bytes,4096);
  const vertex=first.vertices[first.corners[0]];
  assert.ok(outline[Math.floor(vertex[1]*4096)*4096+Math.floor(vertex[0]*4096)]>0);
  console.log('PASS M-01: exported native-size 512 and 4K UV outlines, exact 1012 vertex location and ZIP round-trip');
  const vector=await save('全部有线稿的瓦片 (.zip)','SVG');
  const sheets=unzipSync(vector.bytes);
  assert.deepEqual(Object.keys(sheets),['Porcelain-UV.1001.svg','Porcelain-UV.1012.svg']);
  for(const [n,size] of [[1001,512],[1012,4096]]){
    const svg=Buffer.from(sheets['Porcelain-UV.'+n+'.svg']);
    assert.ok(svg.toString().includes('viewBox="0 0 '+size+' '+size+'"'));
    const ink=await alpha(svg,size);
    if(n===1012)assert.ok(ink[Math.floor(vertex[1]*size)*size+Math.floor(vertex[0]*size)]>0);
  }
  console.log('PASS M-01: SVG tiles retain each sheet size and use local drawing coordinates');
  // Place a real, isolated chart against the page's far edge. A point on
  // U=2 is owned by the triangles on 1012, not undeclared page 1013.
  const edge=Math.max(...first.vertices.map(p=>p[0]));
  const points=first.vertices.map(([u,v],i)=>[i,2+(u-edge)*.75,-.5+(v-.5)*.5]);
  await update({operation:{type:'uvEdit',material:'Porcelain',udim:true,changes:[{
    node:first.node,primitive:first.primitive,points
  }]}});
  const moved=await update({preview:true,uvMaterial:'Porcelain',uvSet:0});
  const right=moved.layout[0].vertices.find(([u])=>u===2);
  assert.ok(right);
  await a.load(project);await a.key('1');await a.key('Home');
  await a.menu('移动 UV 时保持涂装');
  await a.editor.locator('.uv-toolbar button:visible').filter({hasText:'视图'}).first().click();
  for(const name of ['定位瓦片','UDIM 1012'])await page.getByRole('menuitem',{name,exact:true}).click();
  const box=await a.editor.getByLabel('UV 画布').boundingBox();
  await page.mouse.click(box.x+2*box.width,box.y+right[1]*box.height);
  assert.match(await a.summary.textContent(),/顶点 1 \/ /);
  await a.key('n');
  const dims=a.editor.locator('.uv-panel-text').filter({hasText:/px$/}).first();
  console.log('M-01 U=2 boundary:',await dims.textContent());
  assert.match(await dims.textContent(),/1012.*4096 × 4096/);
  await a.key('n');
  const inspect=()=>update({preview:true,uvMaterial:'Porcelain',uvSet:0});
  page.once('dialog',dialog=>dialog.accept());
  const pending=page.waitForResponse(r=>r.url().endsWith('/paint/mesh-edit')&&r.request().postData().includes('changes'));
  await a.key('ArrowLeft');
  const saved=await pending;
  if(!saved.ok())throw Error((await saved.text()).slice(0,170));
  const after=await inspect();
  const id=moved.layout[0].vertices.findIndex(([u,v],i)=>u===2&&after.layout[0].vertices[i][0]!==u);
  assert.ok(id>=0);
  assert.equal(after.layout[0].vertices[id][0],2-1/4096);
  assert.deepEqual(after.layout.slice(1),moved.layout.slice(1));
  await until(async()=>/^UV 1/.test(await a.summary.textContent())&&!(await a.editor.locator('.uv-notice').textContent()).includes('正在更新'),'边界移动');
  await a.key('Control+z');
  await until(async()=>(await inspect()).layout[0].vertices[id][0]===2,'边界单步撤销');
  assert.deepEqual((await inspect()).layout,moved.layout);
  console.log('PASS M-01 U=2 belongs to 1012, one native pixel moved, neighbors unchanged, undo');
});
