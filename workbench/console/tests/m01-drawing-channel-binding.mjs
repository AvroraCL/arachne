import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project;
  const headers={Origin:base,'Content-Type':'application/json'};
  const post=(url,body)=>fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
  const read=async()=> (await fetch(url)).json();
  const edit=(documentId,action,fields)=>({op:'image',documentId,action,...fields});

  const before=await read(),asset=before.paint.layers.find(l=>l.name.includes('砂砾划痕')).mask;
  const seed=await post(url+'/paint/commands',{revision:before.revision,operations:[
    edit('first','create',{patch:{name:'引用测试',width:512,height:512}}),
    edit('first','addLayer',{layerId:'ink',kind:'shape',patch:{name:'色标',shape:{kind:'rectangle',width:300,height:120,fill:'#ff5500',stroke:null,strokeWidth:0,cornerRadius:0}}}),
    edit('first','bind',{channel:'color',newLayerId:'disabled'}),
    {op:'update',id:'disabled',patch:{name:'已禁用参考图',channels:{color:false,metallic:false,roughness:true}}},
    {op:'add',kind:'fill',patch:{name:'原始贴图',maps:{color:asset},mask:asset}}
  ]});
  assert.equal(seed.status,200,seed.ok?'':await seed.text());
  const initial=await read();
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  await page.goto(base+'/paint.html?project='+project);
  const show=mode=>page.locator('[data-area-mode='+mode+']').click({timeout:45000});
  await show('drawing');
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  await canvas.waitFor();
  const picker=ed.locator('select[aria-label="材质引用图层"]');
  const bind=ed.getByRole('button',{name:/^(应用至材质|已应用|替换贴图|启用通道)$/});
  const select=async name=>{
    await ed.getByRole('button',{name:'材质引用图层',exact:true}).click({timeout:3500});
    await page.getByRole('option',{name,exact:true}).click({timeout:3500});
  };

  const live=async revision=>{
    const response=await post(url+'/paint/live',{revision,resolution:256,format:'legacy'});
    assert.ok(response.ok,response.ok?'':await response.text());
    return Buffer.from(await response.arrayBuffer());
  };
  const updated=revision=>until(async()=>{const value=await read();return value.revision===revision+1&&value;},'更新材质引用');
  const undo=async revision=>{
    await canvas.press((process.platform==='darwin'?'Meta':'Control')+'+z');
    const restored=await updated(revision);
    assert.deepEqual(restored.paint.layers,initial.paint.layers);
    return restored;
  };
  const disabled=await live(initial.revision);
  assert.equal(await picker.inputValue(),'disabled');
  assert.equal(await bind.textContent(),'启用通道');assert.ok(await bind.isEnabled());
  await shot('drawing-bind-enable');
  await bind.click();
  const enabled=await updated(initial.revision),layer=enabled.paint.layers.find(l=>l.id==='disabled');
  assert.deepEqual(layer.channels,{color:true,metallic:false,roughness:true});
  assert.deepEqual(layer.documentMaps,{color:'first'});
  assert.ok(!(await live(enabled.revision)).equals(disabled));
  await until(async()=>await bind.textContent()==='已应用'&&await bind.isDisabled(),'材质绑定状态同步');
  const original=await undo(enabled.revision);
  assert.ok((await live(original.revision)).equals(disabled));

  await select('原始贴图');
  assert.equal(await bind.textContent(),'替换贴图');assert.ok(await bind.isEnabled());
  await shot('drawing-bind-replace');
  await page.locator('[data-image-layer-id="ink"] .document-layer-select').click();
  await canvas.hover();
  await canvas.press((process.platform==='darwin'?'Meta':'Control')+'+t');
  await ed.locator('.document-parameter-strip').getByRole('button',{name:'应用',exact:true}).waitFor({timeout:5000});
  assert.ok(await bind.isDisabled(),'不能用自由变换前的旧图覆盖材质');
  assert.equal((await read()).revision,original.revision);
  await canvas.press('Escape');
  await bind.click();
  const applied=await updated(original.revision),replaced=applied.paint.layers.find(l=>l.name==='原始贴图');
  assert.deepEqual(replaced.documentMaps,{color:'first'});
  assert.ok(!replaced.maps.color);assert.equal(replaced.mask,asset);
  await undo(applied.revision);
  console.log('PASS M-01 re-enable a linked channel, signal replacement of a PNG map and undo both');
});
