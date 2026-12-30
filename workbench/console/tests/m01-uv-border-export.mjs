import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {uvTopology} from '../public/uv-topology.mjs';

await withUVBrowser(async({base,project,page,a})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const send=async(path,body)=>{
    const res=await fetch(url+'/paint/'+path,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!res.ok)throw Error((await res.text()).slice(0,200));return res.json();
  };
  await send('commands',{operations:[{op:'textureLayout',layout:{Porcelain:{size:1024,tiles:[{number:1011,size:512},{number:1012,size:2048}]}}}]});
  const layout=async()=> (await send('mesh-edit',{preview:true,uvMaterial:'Porcelain',uvSet:0})).layout;
  const [part]=await layout(),source=uvTopology([part]);
  // The first two adjacent triangles of the deck straddle U=1. The
  // entire island spans 1011/1012, but each triangle owns just one tile.
  const group=source.groups[3][0],line=source.points[2][0];
  const points=group.map(i=>{
    const [u,v]=source.points[i];
    return [i,u===line?1:u<line?0.7:1.1+u,v<.01?-.8:-.2];
  });
  await send('mesh-edit',{operation:{type:'uvEdit',material:'Porcelain',udim:true,changes:[{node:part.node,primitive:part.primitive,points}]}});
  const mesh=uvTopology(await layout()),before=await read();
  await a.load(project);
  await a.key('Home');await a.key('3');
  const box=await a.editor.getByLabel('UV 画布').boundingBox();
  const select=async(i,extend=false)=>{
    const face=mesh.triangles[i];
    const p=face.ids.map(id=>mesh.points[id]);
    const [u,v]=[0,1].map(k=>p.reduce((sum,xy)=>sum+xy[k],0)/3);
    if(extend)await page.keyboard.down('Shift');
    await page.mouse.click(box.x+u*box.width,box.y+v*box.height);
    if(extend)await page.keyboard.up('Shift');
    console.log('selected',await a.summary.textContent());
    assert.equal(await a.stage.getAttribute('data-uv-count'),extend?'2':'1');
  };
  const save=async label=>{
    await a.menu('导出所选 UV');
    const pending=page.waitForEvent('download');
    await page.getByRole('menuitem',{name:label,exact:true}).click();
    const file=await pending;
    return {name:file.suggestedFilename(),data:await readFile(await file.path())};
  };
  for(const [face,pageId,size,x] of [[1,1011,512,511],[2,1012,2048,0]]){
    await select(face);
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-border-'+pageId+'.png'});
    const svg=await save('仅轮廓 SVG');
    assert.equal(svg.name,'Porcelain-UV-outline.'+pageId+'.svg');
    const text=svg.data.toString();
    assert.equal(text.match(/<path /g).length,1);
    assert.equal(text.match(/[LZ]/g).length,3);
    assert.match(text,/Z"/);
    const png=await save('线稿 PNG');
    assert.equal(png.name,'Porcelain-UV-selection.'+pageId+'.png');
    const {data,info}=await sharp(png.data).extractChannel('alpha').raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([info.width,info.height],[size,size]);
    assert.ok(data[x+size*size/2]>0,'edge at U=1 on '+pageId);
  }
  await select(1,true);
  const both=await save('线稿 SVG');
  assert.equal(both.name,'Porcelain-UV-selection.zip');
  const sheets=unzipSync(both.data);
  assert.equal(Object.keys(sheets).length,2);
  for(const pageId of [1011,1012]){
    const svg=Buffer.from(sheets['Porcelain-UV-selection.'+pageId+'.svg']).toString();
    assert.equal(svg.match(/[LZ]/g).length,3);
    assert.match(svg,/Z"/);
  }
  const status=()=>a.editor.locator('.uv-notice').textContent();
  await a.key('ArrowRight');
  assert.match(await status(),/同一岛.*UV 单位/);
  for(const key of ['g','p','1','Enter'])await a.key(key);
  assert.match(await status(),/同一岛.*UV 单位/);
  if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-border-grid.png'});
  await a.key('p');assert.match(await status(),/移动 U .*1 UV/);
  await a.key('Escape');
  assert.equal((await read()).revision,before.revision);
  console.log('PASS M-01 grid-aligned shared edges stay on each selected face in single PNG/SVG and mixed tile ZIP');
});
