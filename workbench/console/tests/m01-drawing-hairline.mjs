import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project,headers={Origin:base,'Content-Type':'application/json'};
  const post=(path,body)=>fetch(url+path,{method:'POST',headers,body:JSON.stringify(body)});
  const read=async()=> (await fetch(url)).json(),documentId='hairline';
  const op=(action,fields)=>({op:'image',documentId,action,...fields});
  const seed=await post('/paint/commands',{revision:(await read()).revision,operations:[
    op('create',{patch:{width:8192,height:512,bitDepth:16,name:'精细线稿'}}),
    op('addLayer',{kind:'pixel',layerId:'ink',patch:{name:'墨线'}})
  ]});
  assert.equal(seed.status,200);
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=editor.getByLabel('图像文档画布',{exact:true}),stage=editor.locator('.document-image-stage');
  const button=name=>editor.getByRole('button',{name,exact:true});
  const actions=editor.getByRole('toolbar',{name:'选区操作栏'});
  const action=name=>actions.getByRole('button',{name,exact:true});
  const size=text=>editor.getByText(text+' px',{exact:true}).first().waitFor({timeout:4000});
  const mod=process.platform==='darwin'?'Meta':'Control';
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  await button('矩形选区').click();await button('实际像素').click();
  const box=await canvas.boundingBox();
  assert.equal(box.width,8192);
  const x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height/2);
  async function line(left){
    await page.mouse.move(x+left,y-20);await page.mouse.down();
    await page.mouse.move(x+left+1,y+20);await size('1 × 40');await page.mouse.up();
  }
  async function boundary(key){
    await button('变换选区边界').click();
    const field=editor.locator('input[data-transform-field=x]').locator('..');
    await field.dblclick();
    const entry=field.getByLabel('输入数值',{exact:true});
    await entry.fill('3');await entry.press('Enter');
    if(key==='Escape'){
      await stage.focus();
      await page.keyboard.down(key);await page.keyboard.down(key);await page.keyboard.up(key);
    }else await stage.press(key);
    await size('1 × 40');
  }
  async function edit(trigger,columns){
    const revision=(await read()).revision;
    await trigger();
    const saved=await until(async()=>{const doc=await read();return doc.revision>revision&&doc;},'保存细线');
    assert.equal(saved.revision,revision+1);
    const png=await post('/paint/image-export',{revision:saved.revision,documentId});
    assert.equal(png.status,200);
    const bytes=Buffer.from(await png.arrayBuffer());
    assert.equal(bytes[24],16);
    const row=await sharp(bytes,{ignoreIcc:true}).extract({left:4088,top:255,width:32,height:1})
      .ensureAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    const values=new Uint16Array(row.buffer,row.byteOffset,row.byteLength/2);
    const start=Math.ceil(x-box.x-.5)-4088;
    for(let i=0;i<32;i++)assert.equal(values[4*i+3],columns.includes(i-start)?65535:0,'column '+i);
  }
  const fill=()=>action('填充').click();
  await line(0);await size('1 × 40');
  await boundary('Escape');
  assert.ok(await actions.isVisible());
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-selection-escape.png')});
  await edit(()=>stage.press('Alt+Backspace'),[0]);
  await stage.press('Escape');
  assert.ok(await actions.isHidden(),'a fresh Esc can still deselect');
  // Press keys on the real focused element. locator.press would refocus
  // the stage, hiding a toggle which traps Enter or Escape.
  await canvas.press(mod+'+t');
  await button('锁定宽高比').click();
  await page.keyboard.press('Enter');
  assert.ok(await button('锁定宽高比').isHidden());
  await canvas.press(mod+'+t');
  await button('参考点 左上').click();
  await page.keyboard.press('Enter');
  assert.ok(await button('参考点 左上').isHidden());
  await stage.press(mod+'+Shift+d');await size('1 × 40');
  console.log('PASS M-01 a held Escape preserves the restored marquee and limits the shortcut fill to one column');
  // The command still needs a padded culling rectangle. Its center can be
  // a full column away from the selected sample at a fractional canvas origin.
  await button('变换选区内容').click();
  const keep=editor.getByRole('checkbox',{name:'保留原件'});
  await keep.check();
  await page.keyboard.press('Escape');
  assert.ok(await keep.isHidden());
  await button('变换选区内容').click();
  const flip=button('水平翻转');
  await flip.press('Enter');
  assert.equal(await flip.getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Enter');
  assert.equal(await flip.getAttribute('aria-pressed'),'false');
  await flip.click();
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-hairline-flip.png')});
  await edit(()=>page.keyboard.press('Enter'),[0]);
  console.log('PASS M-01 pointer toggles return transform shortcuts to canvas, keyboard toggles retain focus');
  await line(0);await size('1 × 40');
  await boundary('Enter');await edit(fill,[0,3]);
  await canvas.press('ArrowRight');
  await page.keyboard.down('Shift');await line(10);await page.keyboard.up('Shift');
  await size('7 × 40');
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-hairline.png')});
  await edit(fill,[0,3,4,10]);
  await edit(()=>action('蒙版隐藏').click(),[0,3]);
  const marquee=button('矩形选区');
  assert.equal(await marquee.getAttribute('aria-pressed'),'true');
  await edit(()=>canvas.press(mod+'+z'),[0,3,4,10]);
  assert.equal(await marquee.getAttribute('aria-pressed'),'true');
  const commands=[];
  const observe=req=>{if(req.url().endsWith('/paint/commands'))commands.push(req.postDataJSON().operations);};
  page.on('request',observe);
  await line(30);await size('1 × 40');
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-after-mask-undo.png')});
  page.off('request',observe);
  assert.deepEqual(commands,[],'dragging after mask undo must not paint over the active pixel layer');
  await edit(()=>canvas.press(mod+'+Shift+z'),[0,3]);
  console.log('PASS M-01 native 8K marquee, single-column flip, numeric edits, nudge, Shift union, 16-bit mask and undo/redo');
});
