// Exercise the actual editor and inspect downloaded files. No screenshot
// matching: compare occupied pixels at original 4K image coordinates.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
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
  const vector=await save('仅轮廓 SVG',true),text=vector.bytes.toString();
  assert.equal(vector.name,'Porcelain-UV-outline.svg');
  assert.match(text,/viewBox="0 0 4096 4096"/);
  assert.equal(text.match(/<path /g).length,1);
  const svg=await png(vector);
  let overlap=0;
  for(let i=0;i<svg.length;i++)if(svg[i]&&outline[i])overlap++;
  console.log('SVG/PNG outline overlap',overlap/ring);
  assert.ok(overlap>ring*.98);
  const stroke=await save('线稿 SVG',true);
  const sheet=await save('导出 UV 布局 SVG');
  const plans=await page.evaluate(async inputs=>{
    const {svgPlan}=await import('/drawing-svg.mjs');
    const {uvWireSheet}=await import('/drawing-svg-wire.mjs');
    const sheet=uvWireSheet(inputs.at(-1));
    return [...inputs,sheet.materialize(true)].map(text=>{
      const {operations}=svgPlan(text,'layout.svg');
      const shapes=(operations[0].steps??operations).filter(o=>o.kind==='shape');
      const parts=shapes.flatMap(({patch:{shape:s}})=>[s.geometry,...s.contours??[]]);
      return {layers:shapes.length,paths:parts.length,anchors:parts.reduce((n,p)=>n+p.anchors.length,0),
        edges:parts.reduce((n,p)=>n+p.anchors.length-Number(!p.closed),0)};
    });
  },[text,stroke.bytes.toString(),sheet.bytes.toString()]);
  console.log('M-01 editable paths and anchors',plans);
  assert.equal(plans[0].paths,1);
  assert.ok(plans[2].paths>plans[1].paths);
  const source=sheet.bytes.toString();
  assert.equal(plans[2].paths,source.match(/<path /g).length);
  assert.equal(plans[2].edges,source.match(/[LZ]/g).length);
  assert.equal(plans[2].layers,78);
  assert.deepEqual(plans[3],{...plans[2],layers:1});
  assert.ok(plans[0].anchors>=4&&plans[1].anchors>plans[0].anchors);
  assert.equal(await a.summary.textContent(),summary);
  assert.equal((await (await fetch(base+'/api/projects/'+project)).json()).revision,doc.revision);
  await page.locator('[data-area-mode=drawing]:enabled').click();
  const editor=page.locator('.editor-area[data-editor=image]').first();
  await editor.locator('input[aria-label="选择图片作为新文档"]').setInputFiles({
    name:vector.name,mimeType:'image/svg+xml',buffer:vector.bytes
  });
  const read=async()=>await (await fetch(base+'/api/projects/'+project)).json();
  const find=d=>Object.values(d.paint.imageDocuments??{}).find(x=>x.name===vector.name);
  await until(async()=>find(await read()),'作为矢量形状打开 UV 轮廓');
  const opened=await read(),board=find(opened);
  assert.deepEqual([board.width,board.height,board.layers.length],[4096,4096,1]);
  assert.ok(board.layers[0].shape.geometry.closed);
  await editor.locator('[aria-label="钢笔工具"]').click();
  const node=editor.locator('[data-vector-nodes]:visible rect[data-anchor="0"]').first();
  const rect=await node.boundingBox();
  const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  await page.mouse.move(x,y);await page.mouse.down();
  await page.mouse.move(x+8,y+7,{steps:5});await page.mouse.up();
  await until(async()=>(await read()).revision>opened.revision,'拖动 UV 轮廓锚点');
  const after=find(await read());
  assert.notDeepEqual(after.layers[0].shape.geometry,board.layers[0].shape.geometry);
  console.log('PASS M-01: exported UV outline reopened and edited in Drawing');
  await editor.locator('button[title^="移动图层"]:visible').first().click();
  await editor.locator('[data-vector-nodes]:visible').waitFor({state:'hidden'});
  const input=editor.locator('input[aria-label="选择图片作为新文档"]');
  const dialog=page.getByRole('dialog',{name:'导入 UV 线稿'});
  const pick=async name=>{
    await editor.locator('button[title^="导出当前图像"]:enabled').first().waitFor();
    await input.setInputFiles({name,mimeType:'image/svg+xml',buffer:sheet.bytes});
    await dialog.waitFor({state:'visible',timeout:4000});
  };
  const rev=(await read()).revision;
  await pick('cancel.svg');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal((await read()).revision,rev);
  let separated;
  for(const single of [false,true]){
    const name=single?'merged.svg':sheet.name;
    await pick(name);
    const check=dialog.getByRole('checkbox',{name:'合并为单个矢量图层'});
    assert.equal(await check.isChecked(),false);
    if(single)await check.check();
    const start=performance.now();
    await dialog.getByRole('button',{name:'导入',exact:true}).click();
    const [documentId,current]=await until(async()=>{
      const d=await read();
      return Object.entries(d.paint.imageDocuments??{}).find(([,x])=>x.name===name);
    },'导入完整 UV 线稿');
    console.log(name,'import',Math.round(performance.now()-start),'ms',current.layers.length);
    assert.equal(current.layers.length,single?1:78);
    const roundtrip=await page.evaluate(async image=>{
      const {exportDrawingSVG}=await import('/drawing-svg-export.mjs');
      const {svgPlan}=await import('/drawing-svg.mjs');
      const {operations}=svgPlan(exportDrawingSVG(image),'copy.svg');
      const shapes=(operations[0].steps??operations).filter(o=>o.kind==='shape');
      return [shapes.length,shapes.reduce((n,s)=>n+1+(s.patch.shape.contours?.length??0),0)];
    },current);
    assert.deepEqual(roundtrip,[current.layers.length,plans[2].paths]);
    const before=performance.now();
    const response=await fetch(base+'/api/projects/'+project+'/paint/image-export',{
      method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,documentId})
    });
    if(!response.ok)throw Error(await response.text());
    const pixels=await png({bytes:Buffer.from(await response.arrayBuffer())});
    let common=0;
    for(let i=0;i<whole.length;i++)if(whole[i]&&pixels[i])common++;
    console.log(name,'4K pixel overlap',common/total,'reciprocal',common/count(pixels),'time',Math.round(performance.now()-before));
    assert.ok(common>total*.98&&common>count(pixels)*.88);
    if(!single)separated=pixels;
    else {
      let different=0;
      for(let i=0;i<pixels.length;i++)if(!!separated[i]!==!!pixels[i])different++;
      console.log('coverage difference between UV layouts',different);
      assert.ok(different<total*.001);
      const rev=(await read()).revision;
      await editor.locator('[aria-label="钢笔工具"]').click();
      const group=editor.locator('[data-vector-nodes]:visible');
      await group.locator('rect[data-contour="100"]').first().waitFor();
      assert.equal(await group.locator('rect[data-anchor]').count(),plans[3].anchors);
      const {x,y}=await group.evaluate(svg=>{
        const bounds=svg.getBoundingClientRect();
        for(const rect of svg.querySelectorAll('rect[data-anchor]')){
          const box=rect.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2;
          if(x>bounds.left+50&&x<bounds.right-50&&y>bounds.top+50&&y<bounds.bottom-50&&
             document.elementFromPoint(x,y)===rect&&Number(rect.dataset.contour)>0)return {x,y};
        }
        throw Error('没有可操作的可见锚点');
      });
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+6,y+4,{steps:4});await page.mouse.up();
      const edited=await until(async()=>{
        const d=await read();
        return d.revision>rev&&d.paint.imageDocuments[documentId].layers[0];
      },'在合并线稿中移动子路径锚点');
      assert.notDeepEqual(edited.shape.contours,current.layers[0].shape.contours);
      await editor.getByLabel('图像文档画布',{exact:true}).focus();
      await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+z');
      await until(async()=>{
        const d=await read();
        return d.revision>rev+1&&JSON.stringify(d.paint.imageDocuments[documentId].layers)===JSON.stringify(current.layers);
      },'撤销线稿节点编辑');
      console.log('PASS M-01: compound wire pen edit and exact undo');
    }
  }
});
