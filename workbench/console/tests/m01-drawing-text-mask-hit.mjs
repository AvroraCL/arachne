import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project;
  const headers={Origin:base,'Content-Type':'application/json'};
  const post=(url,body)=>fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
  const read=async()=> (await fetch(url)).json();
  const edit=(documentId,action,fields)=>({op:'image',documentId,action,...fields});

  const documentId='text';
  const seed=await post(url+'/paint/commands',{revision:(await read()).revision,operations:[
    edit(documentId,'create',{patch:{name:'文字定位',width:1024,height:512,bitDepth:16}})
  ]});assert.equal(seed.status,200);
  const reply=await post(url+'/paint/text',{revision:(await read()).revision,documentId,patchStyle:true,
    placement:{x:.455,y:.49,anchor:'start'},text:{align:'right',fontSize:32,content:'M-01',color:'#ff1111'}});
  assert.equal(reply.status,201,reply.ok?'':await reply.text());
  const {layerId,document:initial}=await reply.json();
  const layer=initial.paint.imageDocuments[documentId].layers[0];

  const reply2=await post(url+'/paint/text',{revision:initial.revision,documentId,patchStyle:true,
    placement:{x:.455,y:.49,anchor:'start'},text:{align:'right',fontSize:32,content:'X-02',color:'#11ff11'}});
  assert.equal(reply2.status,201,reply2.ok?'':await reply2.text());
  const {layerId:hidden,document:stack}=await reply2.json();
  const grouped=await post(url+'/paint/commands',{revision:stack.revision,operations:[
    edit(documentId,'groupLayers',{layerId:'folder',layerIds:[hidden]}),
    edit(documentId,'createMask',{layerId:'folder',reveal:false}),
    edit(documentId,'groupLayers',{layerId:'parent',layerIds:['folder']})
  ]});assert.equal(grouped.status,200,grouped.ok?'':await grouped.text());
  const after=await read();
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  const input=ed.getByRole('textbox',{name:'画布文字',exact:true});
  await ed.locator('.document-image-stage[data-preview-revision="'+after.revision+'"]').waitFor();
  await canvas.press('t');

  async function click(dx=0){
    const b=await canvas.boundingBox();
    await page.mouse.click(b.x+b.width*(.5+(layer.x+dx-.5)*4),b.y+b.height*(.5+(layer.y-.5)*8));
  }
  async function hit(expected,shotName,dx=0){
    await click(dx);
    await input.waitFor({timeout:5000});
    assert.equal(await input.inputValue(),expected);
    if(shotName)await shot(shotName);
    await input.press('Escape');await input.waitFor({state:'hidden'});
  }
  async function apply(operations){
    const result=await post(url+'/paint/commands',{revision:(await read()).revision,operations});
    assert.equal(result.status,200,result.ok?'':await result.text());
    const revision=(await read()).revision;
    await page.reload();await page.locator('[data-area-mode=drawing]').click({timeout:45000});
    await ed.locator('.document-image-stage[data-preview-revision="'+revision+'"]').waitFor();
    await canvas.press('t');
  }
  const update=(...changes)=>apply(changes.map(([id,patch])=>edit(documentId,'updateLayer',{layerId:id,patch})));
  await hit('M-01','drawing-hidden-text-correct');
  assert.equal((await read()).revision,after.revision);
  await update(['folder',{maskDensity:.5}]);
  await hit('X-02');
  await update(['folder',{maskEnabled:false}],['parent',{opacity:0}]);
  await hit('M-01');
  await update(['parent',{opacity:1}]);
  await hit('X-02');
  console.log('PASS M-01 nested opacity and hide-all masks skip hidden text without blocking partial density or disabled masks');
  await apply([
    edit(documentId,'removeMask',{layerId:'folder'}),
    edit(documentId,'createMask',{layerId:'folder',reveal:true,rect:[layer.x+.002,.45,.6,.55]})
  ]);
  const reference=await read();
  await hit('M-01','drawing-partial-text-correct');
  await hit('X-02',null,.005);
  for(const cancel of [()=>page.keyboard.press('Escape'),()=>page.evaluate(()=>window.dispatchEvent(new Event('blur')))]){
    let fetched=false;
    const release=Promise.withResolvers(),done=Promise.withResolvers();
    await page.route('**/paint/image-layout-probe',async route=>{
      try{
        const response=await route.fetch();fetched=true;await release.promise;
        await route.fulfill({response});
      }finally{done.resolve();}
    },{times:1});
    try{
      await click();await until(()=>fetched,'延迟文字蒙版取样');
      assert.ok(await input.isHidden());
      await ed.getByText('正在检查文字蒙版…',{exact:true}).waitFor({timeout:2500});
      assert.ok((await ed.locator('.editor-shortcut-item:visible').allTextContents()).includes('Esc取消蒙版取样'));
      await cancel();
    }finally{release.resolve();}
    await done.promise;
    await page.evaluate(()=>new Promise(requestAnimationFrame));
    assert.ok(await input.isHidden());
  }
  await hit('M-01');
  assert.equal((await read()).revision,reference.revision);
  console.log('PASS M-01 partial group masks pick the correct text on each side and Esc or blur cancels a delayed hit');
});
