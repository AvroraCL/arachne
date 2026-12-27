// Merge the real M-01 layout at document resolutions both above and below
// the legacy editing grid. Assert actual stroke diameter, not the stored unit.
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {uvTopology} from '../public/uv-topology.mjs';
import {layoutSvg} from '../public/uv-layout-export.mjs';
import {documentFrame} from '../public/image-document-size.mjs';

await withUVBrowser(async ({base,project,page,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=>(await fetch(route)).json();
  const doc=await read();
  const response=await fetch(route+'/paint/mesh-edit',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,preview:true,uvMaterial:'Porcelain',uvSet:0})
  });
  assert.ok(response.ok);
  const mesh=uvTopology((await response.json()).layout);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=drawing]:enabled').click({timeout:48000});
  let wide;
  for(const [width,height] of [[4096,4096],[8192,8192],[8192,4096],[256,1024]]){
    const source=await (await layoutSvg(mesh.points,mesh.edges,1001,[width,height])).text();
    const units=await page.evaluate(async source=>{
      const {svgPlan}=await import('/drawing-svg.mjs');
      const {uvWireSheet}=await import('/drawing-svg-wire.mjs');
      const sheet=uvWireSheet(source);
      const added=svgPlan(sheet.materialize(true),'wide.svg').operations.at(-1).patch;
      const layers=svgPlan(source,'islands.svg').operations.slice(1).map(o=>o.patch);
      const diameter=l=>l.scale*l.shape.strokeWidth/Math.max(l.shape.width,l.shape.height)*4096;
      return [diameter(added),...layers.map(diameter)];
    },source);
    const frame=documentFrame({width,height});
    assert.equal(units.length,79);
    assert.ok(units.every(n=>Math.abs(n*width/frame[2]-1.5)<1e-6));
    if(width===8192&&height===4096)wide=source;
    console.log('M-01 UV',width,height,'1.5 px');
  }
  const editor=page.locator('.editor-area[data-editor=image]').first();
  await editor.locator('input[aria-label="选择图片作为新文档"]').setInputFiles({
    name:'wide.svg',mimeType:'image/svg+xml',buffer:Buffer.from(wide)
  });
  const dialog=page.getByRole('dialog',{name:'导入 UV 线稿'});
  await dialog.getByRole('checkbox',{name:'合并为单个矢量图层'}).check();
  await dialog.getByRole('button',{name:'导入',exact:true}).click();
  const current=async()=>Object.values((await read()).paint.imageDocuments??{}).find(x=>x.name==='wide.svg');
  const opened=await until(current,'8K 线稿完整导入');
  assert.equal(opened.width,8192);
  assert.equal(opened.layers.length,1);
  const control=page.locator('.document-shape-properties [aria-label="描边宽度"]:enabled');
  await control.waitFor({state:'visible'});
  assert.equal(await control.inputValue(),'1.5');
  await control.fill('1.25');
  await control.press('Enter');
  await until(async()=>{
    const {scale,shape}=(await current()).layers[0];
    return Math.abs(scale*shape.strokeWidth*8192/Math.max(shape.width,shape.height)-1.25)<1e-6;
  },'按实际像素编辑 8K 描边');
  console.log('PASS M-01: 8K stroke edit 1.5 → 1.25 px');
});
