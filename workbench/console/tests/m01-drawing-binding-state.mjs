import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project,headers={Origin:base,'Content-Type':'application/json'};
  const read=async()=> (await fetch(url)).json();
  const boards=['first','second'];
  function fixture(documentId){
    const op=(action,args)=>({op:'image',action,documentId,...args});
    return [
      op('create',{patch:{name:documentId==='first'?'原画板':'副画板',width:512,height:512,bitDepth:16}}),
      op('addLayer',{layerId:'ink',kind:'pixel',patch:{name:'蒙版图层'}}),
      op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.44,.44,.56,.56],opacity:.5,color:'#3366cc',erase:false}}),
      op('createMask',{layerId:'ink',reveal:true,rect:[.44,.44,.5,.56]}),
      op('addLayer',{layerId:'line',kind:'pixel',patch:{name:'前景轮廓'}}),
      op('groupLayers',{layerId:'inner',layerIds:['ink','line']}),
      op('groupLayers',{layerId:'folder',layerIds:['inner']}),
      op('addLayer',{layerId:'free',kind:'pixel',patch:{name:'背景图层'}})
    ];
  }
  const seed=await fetch(url+'/paint/commands',{method:'POST',headers,
    body:JSON.stringify({revision:(await read()).revision,operations:[...boards.flatMap(fixture),{op:'image',documentId:'first',action:'bind',newLayerId:'testink',channel:'color'}]})});
  assert.equal(seed.status,200,seed.ok?'':await seed.text());
  const initial=await read(),mod=process.platform==='darwin'?'Meta':'Control';
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  const tab=name=>ed.getByRole('tab',{name,exact:true});
  const row=id=>page.locator('[data-image-layer-id="'+id+'"]');
  const select=id=>row(id).locator('.document-layer-select');
  await tab('原画板').click();

  const txt=ed.locator('textarea[aria-label="画布文字"]');
  await select('free').click();await canvas.press('t');await canvas.click();await txt.fill('原画板草稿',{timeout:3000});

  const ref=page.locator('.document-reference:visible').first();
  const duplicate=page.getByRole('button',{name:'复制图像',exact:true}),remove=page.getByRole('button',{name:'删除图像文档',exact:true});
  const warning=page.getByText('请先完成或取消当前画布操作',{exact:true}).first();
  const edits=[];
  page.on('request',req=>{if(req.url().endsWith('/paint/commands'))edits.push(req.postDataJSON());});
  await txt.dispatchEvent('compositionstart',{data:'稿'});
  for(const control of [ref.getByText('独立'),ref.getByText('解除'),ref.getByText('定位'),duplicate]){
    await control.click();await warning.waitFor({timeout:3500});
    assert.equal(await txt.inputValue(),'原画板草稿');
    assert.equal(await tab('原画板').getAttribute('aria-selected'),'true');
  }
  assert.deepEqual(edits,[]);assert.equal((await read()).revision,initial.revision);
  await shot('drawing-binding-pending');
  await txt.dispatchEvent('compositionend',{data:'稿'});
  await txt.press(mod+'+Enter');await txt.waitFor({state:'hidden',timeout:5000});
  const saved=await read();
  assert.equal(saved.paint.imageDocuments.first.layers.at(-1).text.content,'原画板草稿');
  assert.equal(saved.paint.layers.find(item=>item.id==='testink').documentMaps.color,'first');
  assert.equal(saved.revision,initial.revision+1);
  await tab('副画板').click();await canvas.press('t');await canvas.click();await txt.fill('副画板草稿');
  await remove.click();await warning.waitFor({timeout:3500});
  assert.equal(await txt.inputValue(),'副画板草稿');
  assert.equal((await read()).revision,saved.revision);assert.deepEqual(edits,[]);
  await txt.press('Escape');await txt.waitFor({state:'hidden'});
  await remove.click();
  const removed=await until(async()=>{const value=await read();return !value.paint.imageDocuments.second&&value;},'删除未绑定画板');
  assert.deepEqual(removed.paint.imageDocuments.first,saved.paint.imageDocuments.first);
  await tab('原画板').click();await ref.getByText('独立').click();
  const forked=await until(async()=>{const value=await read();return value.revision===removed.revision+1&&value;},'独立材质引用');
  const id=forked.paint.layers.find(item=>item.id==='testink').documentMaps.color;
  assert.notEqual(id,'first');assert.deepEqual(forked.paint.imageDocuments[id].layers,saved.paint.imageDocuments.first.layers);
  console.log('PASS M-01 board delete and binding actions preserve IME drafts, resume after cancel or save and fork the saved text');
});
