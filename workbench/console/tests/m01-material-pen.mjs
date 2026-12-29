// Short pen gestures should keep the release location and last contact pressure.
import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project,read=async()=>await (await fetch(url)).json();
  const edit={op:'add',kind:'paint',patch:{name:'金属刻线',maskEnabled:true,maskBase:.4,channels:{color:true,metallic:true,roughness:true},values:{color:'#123456',metallic:.82,roughness:.34}}};
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'textureSet',name:'Elastomer',edit}]})});
  if(!prepare.ok)throw Error(await prepare.text());
  const prepared=await read(),layer=doc=>doc.paint.textureSets.Elastomer.layers.at(-1);
  await page.setViewportSize({width:1570,height:1160});
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  await page.locator('.texture-set-row[aria-label="Elastomer"]:visible').click();
  const row=page.locator('#layers [data-layer-id="'+layer(prepared).id+'"]');
  await row.locator('.layer-mask').click();
  await page.getByRole('button',{name:'二维材质绘制',exact:true}).first().click();
  const flat=page.locator('[data-editor=texturePaint]');
  const canvas=flat.locator('canvas[aria-label=材质贴图画布]');
  await canvas.waitFor();
  await until(async()=>+(await canvas.getAttribute('width'))>=512,'贴图预览');
  const writes=[];
  page.on('request',req=>{if(req.url()===url+'/paint/commands')writes.push(req.postDataJSON());});
  const snapshot=async name=>{
    if(process.env.ARACHNE_LAYER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_LAYER_PROOFS,name+'.png')});
  };
  const radius=flat.locator('[data-brush-setting=brush-uv-radius]').first();
  await radius.dblclick();
  const editor=flat.locator('.workspace-range-editor');
  await editor.fill('256');await editor.press('Enter');
  const client=await page.context().newCDPSession(page);
  const rect=await canvas.boundingBox(),x=Math.round(rect.x+rect.width/2),y=Math.round(rect.y+rect.height/2);
  const pen=(type,dx,force)=>client.send('Input.dispatchMouseEvent',{
    type,x:x+dx,y,pointerType:'pen',force,buttons:type==='mouseReleased'?0:1,button:'left',clickCount:1
  });
  await pen('mousePressed',0,.42);
  await pen('mouseMoved',8,.43);
  await snapshot('material-mask-pen');
  await pen('mouseReleased',8,0);
  await until(()=>writes.length,'短笔触');
  const stroke=writes[0].operations[0].edit.stroke;
  await page.locator('[data-pending-material-strokes="0"]').waitFor({state:'attached'});
  const view=page.locator('.editor-viewport[data-state=ready][data-tool=mask]:visible').first();
  const worldRadius=page.locator('[data-editor=viewport] [data-brush-setting=brush-radius]:visible').first();
  await worldRadius.dblclick();
  const worldEditor=page.locator('[data-editor=viewport] .workspace-range-editor');
  await worldEditor.fill('0.65');await worldEditor.press('Enter');
  const box=await view.boundingBox();
  const world=(type,dx,force)=>client.send('Input.dispatchMouseEvent',{
    type,x:Math.round(box.x+box.width/2)+dx,y:Math.round(box.y+box.height/2),pointerType:'pen',
    force,buttons:type==='mouseReleased'?0:1,button:'left',clickCount:1
  });
  await world('mousePressed',0,.42);
  await world('mouseMoved',2,.43);
  await world('mouseReleased',2,0);
  await until(()=>writes.length===2,'三维短笔触');
  const spatial=writes[1].operations[0].edit.stroke;
  assert.equal(spatial.stamps.length,2);
  assert.notDeepEqual(spatial.stamps[0].slice(0,3),spatial.stamps[1].slice(0,3));
  assert.equal(spatial.stamps[1][6],.43);
  assert.equal(stroke.stamps.length,2);
  const [first,last]=stroke.stamps;
  assert.ok(Math.abs((last[0]-first[0])*rect.width-8)<.01);
  assert.ok(last[2]>first[2]&&last[2]<first[2]+.03);
  const accepted=await until(async()=>{const d=await read();return layer(d).maskStrokes?.length===2&&d;},'保存压感笔触');
  assert.deepEqual(layer(accepted).maskStrokes[0].stamps,stroke.stamps);
  assert.deepEqual(layer(accepted).maskStrokes[1].stamps,spatial.stamps);
  assert.deepEqual(accepted.paint.layers,prepared.paint.layers);
  await page.locator('[data-pending-material-strokes="0"]').waitFor({state:'attached'});
  await pen('mousePressed',0,.42);
  await pen('mouseMoved',8,.43);
  await canvas.locator('..').press('Escape');
  await pen('mouseReleased',8,0);
  await canvas.click();
  await until(()=>writes.length>=3,'取消后单击');
  const click=writes[2].operations[0].edit.stroke;
  assert.equal(click.stamps.length,1);
  assert.equal(click.stamps[0].length,2,'a mouse click must not inherit pen pressure');
  await page.locator('[data-pending-material-strokes="0"]').waitFor({state:'attached'});
  assert.equal((await read()).revision,accepted.revision+1);
  assert.equal(writes.length,3);
  console.log('PASS M-01 pen mask stroke preserves final short motion and contact pressure');
});
