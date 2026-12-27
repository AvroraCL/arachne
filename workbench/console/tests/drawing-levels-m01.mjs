// node tests/workspace-appearance-integration.mjs --drawing-levels-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';

export async function checkDrawingLevels({browser,origin,api,id,evidence,until}){
  const route='/api/projects/'+id,documentId='levels16',layerId='base';
  const base=await api(route);
  const ink=base.paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const add=(action,patch)=>({op:'image',documentId,action,...patch});
  const field=(rect,color)=>add('stroke',{layerId,target:'pixels',stroke:{rect,uv:true,color,opacity:1,erase:false}});
  const initial=await api(route+'/paint/commands',{revision:base.revision,operations:[
    add('create',{patch:{width:4096,height:4096,name:'M-01 色阶',bitDepth:16}}),
    add('addLayer',{layerId,kind:'pixel',patch:{name:'涂装底色'}}),
    // Outside the centered 2048×1536 canvas, retain both extremes.
    // They must not dictate black/white points for the visible artwork.
    field([0,0,.2,1],'#000000'),field([.8,0,1,1],'#ffffff'),
    field([.25,0,.5,1],'#406080'),field([.5,0,.75,1],'#c0b0a0'),
    add('addLayer',{layerId:'details',kind:'pixel',patch:{name:'机身丝印',maskEnabled:true,maskBase:0,
      maskRaster:{asset:ink,rect:[0,0,1,1]}}}),
    add('stroke',{layerId:'details',target:'pixels',stroke:{rect:[0,0,1,1],uv:true,color:'#808080',opacity:1,erase:false}}),
    add('cropCanvas',{patch:{width:2048,height:1536,left:1024,top:1280}})
  ]});
  const read=()=>api(route),layers=p=>p.paint.imageDocuments[documentId].layers;
  const settings=p=>layers(p).find(l=>l.kind==='adjustment').adjustment;
  const page=await browser.newPage({viewport:{width:1600,height:980}});
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const graph=page.locator('.document-levels[data-ready]');
  const slider=label=>graph.getByRole('slider',{name:label+'手柄'});
  const undo=async()=>{
    const before=await read();
    await editor.getByLabel('图像文档画布',{exact:true}).focus();
    await page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z');
    return until(async()=>{const p=await read();return p.revision>before.revision&&p;},'撤销色阶');
  };
  page.setDefaultTimeout(12000);
  const packets=[];
  page.on('request',req=>{
    if(req.url().endsWith('/paint/image-live')&&req.postDataJSON()?.histogram)packets.push(req.postDataJSON());
  });
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click();
    await editor.getByRole('tab',{name:'M-01 色阶'}).click();
    await page.locator('[data-image-layer-id=details] .document-layer-select').click();
    await page.getByRole('button',{name:'新建调整图层',exact:true}).click();
    await page.getByRole('menuitem',{name:'色阶',exact:true}).click();
    await graph.waitFor();
    const first=await read();
    assert.equal(first.revision,initial.revision+1);
    const properties=page.locator('.document-adjustment-properties');
    await properties.screenshot({path:path.join(evidence,'levels-input.png')});
    const auto=properties.getByRole('button',{name:'自动色阶'});
    assert.equal(await auto.isEnabled(),true,'off-canvas values polluted the histogram');
    await auto.click();
    const applied=await until(async()=>{const p=await read();return p.revision>first.revision&&p;},'自动色阶');
    assert.deepEqual(settings(applied),{...settings(first),inputBlack:64,inputWhite:192});
    assert.deepEqual(layers(applied).filter(l=>l.kind!=='adjustment'),layers(initial));
    await graph.locator('[aria-label=输入黑场手柄][aria-valuenow="64"]:enabled').waitFor();
    await slider('中间调').hover();
    const n=packets.length;
    const handle=slider('中间调');
    const {x,y,width,height}=await handle.boundingBox();
    const start=x+width/2;
    await page.mouse.move(start,y+height/2);
    await page.mouse.down();
    await page.mouse.move(start-22,y+height/2,{steps:8});
    assert.ok(Number(await handle.getAttribute('aria-valuenow'))>1);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await handle.getAttribute('aria-valuenow'),'1');
    assert.equal((await read()).revision,applied.revision);
    assert.equal(packets.length,n);
    await slider('输入黑场').press('Shift+ArrowRight');
    const moved=await until(async()=>{const p=await read();return p.revision>applied.revision&&p;},'调整黑场');
    assert.equal(moved.revision,applied.revision+1);
    assert.equal(settings(moved).inputBlack,74);
    assert.deepEqual(settings(await undo()),settings(applied));
    const p=await read();
    const response=await fetch(origin+route+'/paint/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({documentId,revision:p.revision,pngDepth:16})});
    assert.equal(response.status,200);
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.equal(bytes[24],16);
    const rgba=await sharp(bytes,{ignoreIcc:true}).toColourspace('rgb16').extract({left:10,top:10,width:1,height:1}).raw({depth:'ushort'}).toBuffer();
    assert.ok(rgba.readUInt16LE(0)<10);
    assert.equal(rgba.readUInt16LE(6),65535);
    await graph.locator('[aria-label=输入黑场手柄][aria-valuenow="64"]:enabled').waitFor();
    await properties.locator('select[aria-label=通道]').selectOption('green',{force:true});
    await page.locator('.document-levels[data-ready][data-channel=green]').waitFor();
    await auto.click();
    const green=await until(async()=>{const p=await read();return settings(p).inputBlack===96&&p;},'绿色通道自动色阶',10000);
    assert.deepEqual(settings(green),{...settings(applied),channel:'green',inputBlack:96,inputWhite:176});
    const white=slider('输入白场');
    await graph.locator('[aria-label=输入白场手柄][aria-valuenow="176"]:enabled').waitFor();
    await white.hover();
    const box=await white.boundingBox();
    await page.mouse.down();
    await page.mouse.move(box.x+box.width/2+18,box.y+box.height/2,{steps:8});
    await page.mouse.up();
    const dragged=await until(async()=>{const p=await read();return p.revision>green.revision&&p;},'拖动白场');
    assert.equal(dragged.revision,green.revision+1);
    assert.ok(settings(dragged).inputWhite>176);
    assert.deepEqual(settings(await undo()),settings(green));
    console.log('PASS M-01 16-bit levels, RGB 64–192, green 96–176, drag cancel, keyboard commit, undo, input unchanged');
  }finally{await page.close();}
}
