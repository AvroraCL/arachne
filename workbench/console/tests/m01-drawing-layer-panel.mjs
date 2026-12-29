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
    body:JSON.stringify({revision:(await read()).revision,operations:boards.flatMap(fixture)})});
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
  const mask=row('ink').locator('.document-layer-mask');
  const input=page.locator('input.document-layer-rename');
  const fold=id=>row(id).locator('.document-group-disclosure');
  const layer=(doc,id,board='first')=>doc.paint.imageDocuments[board].layers.find(item=>item.id===id);
  await tab('原画板').click();
  await select('free').click();
  await fold('folder').click();
  assert.ok(await mask.isHidden());
  await tab('副画板').click();
  assert.equal(await fold('folder').getAttribute('aria-expanded'),'true');
  assert.ok(await mask.isVisible());
  await fold('inner').click();
  await tab('原画板').click();
  assert.equal(await fold('folder').getAttribute('aria-expanded'),'false');
  await fold('folder').click();
  assert.ok(await mask.isVisible());
  await page.reload();await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  await tab('副画板').click();
  assert.equal(await fold('inner').getAttribute('aria-expanded'),'false');
  await shot('drawing-layer-folds');
  await tab('原画板').click();
  assert.ok(await mask.isVisible());
  assert.equal((await read()).revision,initial.revision);
  console.log('PASS M-01 nested layer groups with identical IDs keep independent collapse states after switching and reload');
});
