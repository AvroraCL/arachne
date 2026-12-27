// Exercise the actual editor and inspect downloaded files. No screenshot
// matching: compare occupied pixels at original 4K image coordinates.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a})=>{
  const doc=await (await fetch(base+'/api/projects/'+project)).json();
  const request=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,preview:true,uvMaterial:'Porcelain',uvSet:0})
  });
  assert.ok(request.ok);
  const {layout}=await request.json();
  const first=layout[0];
  const centers=[];
  for(let i=0;i<first.corners.length;i+=3){
    const [a,b,c]=first.corners.slice(i,i+3).map(j=>first.vertices[j]);
    const area=Math.abs((a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0]));
    centers.push({area,u:(a[0]+b[0]+c[0])/3,v:(a[1]+b[1]+c[1])/3});
  }
  const {u,v}=centers.sort((a,b)=>b.area-a.area)[0];
  await a.load(project);
  await a.key('4');await a.key('Home');
  const box=await a.editor.getByLabel('UV 画布').boundingBox();
  await page.mouse.click(box.x+u*box.width,box.y+v*box.height);
  const summary=await a.summary.textContent();
  console.log('M-01 selected',summary);
  assert.match(summary,/岛 1 \/ /);
  async function save(label,selected=false){
    if(selected)await a.menu('导出所选 UV');
    const pending=page.waitForEvent('download');
    if(selected)await page.getByRole('menuitem',{name:label,exact:true}).click();
    else await a.menu(label);
    const file=await pending;
    return {name:file.suggestedFilename(),bytes:await readFile(await file.path())};
  }
  const png=async file=>{
    const {info,data}=await sharp(file.bytes).extractChannel('alpha').raw().toBuffer({resolveWithObject:true});
    assert.equal(info.width,4096);assert.equal(info.height,4096);
    return data;
  };
  const whole=await png(await save('导出 UV 布局 PNG'));
  const count=pixels=>pixels.reduce((n,v)=>n+Number(v>0),0);
  console.log('M-01 whole PNG pixels for one selected chart',count(whole));
  const saved=await save('线稿 PNG',true);
  assert.equal(saved.name,'Porcelain-UV-selection.png');
  const wire=await png(saved);
  const outline=await png(await save('仅轮廓 PNG',true));
  const [total,lines,ring]=[whole,wire,outline].map(count);
  assert.ok(ring>0&&ring<=lines&&lines<total/2);
  console.log('M-01 selected island pixels', {total,lines,ring});
  let shared=0;
  for(let i=0;i<whole.length;i++)if(outline[i]&&wire[i]&&whole[i])shared++;
  assert.ok(shared>=ring*.999,'outline stays at the exact source position');
  assert.equal(await a.summary.textContent(),summary);
  assert.equal((await (await fetch(base+'/api/projects/'+project)).json()).revision,doc.revision);
});
