// Run with node tests/workspace-appearance-integration.mjs --drawing-bitmap-mask-m01
import assert from 'node:assert/strict';
import sharp from 'sharp';

export async function checkMaskSelection({page,editor,url,api,until,asset,marks,rect,shot}){
  const id='selectmask',cmd=process.platform==='darwin'?'Meta':'Control';
  const op=(action,layerId,fields)=>({op:'image',documentId:id,action,layerId,...fields});
  const add=(layerId,name,patch={})=>op('addLayer',layerId,{kind:'pixel',patch:{name,...patch}});
  const fill=(layerId,rect,opacity)=>op('stroke',layerId,{target:'pixels',
    stroke:{rect,uv:true,color:'#f56322',opacity,erase:false}});
  const [l,t,r,b]=rect,m=(l+r)/2;
  const masked=channel=>({maskRaster:{asset,rect,channel},maskBase:0,maskEnabled:true});
  const initial=await api(url);
  await api(url+'/paint/commands',{revision:initial.revision,operations:[
    op('create',undefined,{patch:{width:512,height:256,name:'选区组合'}}),
    add('left','左侧',masked('gray')),fill('left',[l,t,m,b],1),
    add('right','右侧',masked('alpha')),fill('right',[m,t,r,b],.78),
    op('addLayer','logo',{kind:'image',patch:{asset:marks,name:'丝印目标',x:.5,y:.5,scale:1}})
  ]});
  await page.reload();
  await editor.getByRole('tab',{name:'选区组合'}).click();
  const row=key=>page.locator('[data-image-layer-id='+key+']');
  const target=()=>api(url).then(doc=>doc.paint.imageDocuments[id].layers.at(-1));
  const sample=async()=>{
    const doc=await api(url);
    const origin=new URL(page.url()).origin;
    const response=await fetch(origin+url+'/paint/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,documentId:id,maskLayerId:'logo'})});
    assert.ok(response.ok);
    const gray=await sharp(Buffer.from(await response.arrayBuffer())).greyscale().raw().toBuffer();
    return [gray[128*512+64],gray[128*512+448]];
  };
  await row('logo').locator('.document-layer-select').click();
  // Delay only the first real request. The four operations must stay ordered,
  // and requesting the mask immediately must not create a full-board mask.
  const calls=[],gate=Promise.withResolvers();
  const onSelect=async route=>{
    const body=route.request().postDataJSON();
    calls.push([body.layerId,body.source,body.operation]);
    if(calls.length===1)await gate.promise;
    await route.continue();
  };
  const path='**/paint/image-select';
  const button=page.getByRole('button',{name:'添加蒙版',exact:true});
  const load=(layer,mask,...modifiers)=>row(layer).locator(mask?'.document-layer-mask':'.document-layer-thumb')
    .click({modifiers:[cmd,...modifiers]});
  // Switching the active row while waiting must not write to either layer.
  let held=false;
  const released=Promise.withResolvers();
  const rev=(await api(url)).revision;
  await page.route(path,async route=>{
    held=true;
    await released.promise;
    await route.continue();
  },{times:1});
  try{
    await load('left',false);
    await until(()=>held,'待取消的选区请求');
    await button.click();
    await row('right').locator('.document-layer-select').click();
  }finally{released.resolve();}
  await page.getByText(/选区为空、已取消或编辑目标已变化/).first().waitFor();
  assert.equal((await api(url)).revision,rev);
  await row('logo').locator('.document-layer-select').click();
  await page.route(path,onSelect);
  try{
    await load('left',false);
    await until(()=>calls.length,'首个透明度请求');
    await load('right',false,'Shift');
    await load('left',true,'Alt');
    await load('right',true,'Alt','Shift');
    await button.click({modifiers:['Alt']});
    assert.equal((await target()).maskEnabled,false);
  }finally{gate.resolve();}
  await until(async()=>(await target()).maskEnabled,'从排队的选区创建反向蒙版',9000);
  await page.unroute(path,onSelect);
  assert.deepEqual(calls,[
    ['left','alpha','replace'],['right','alpha','add'],['left','mask','subtract'],['right','mask','intersect']
  ]);
  const original=await target();
  assert.equal(original.maskBase,1);
  assert.equal(original.maskStrokes[0].value,0);
  assert.ok(original.maskStrokes[0].coverage);
  // Combine results [179,128] become [76,127] on the inverted mask.
  assert.deepEqual(await sample(),[76,127]);
  await shot('mask-combined-selection');
  console.log('PASS queued thumbnail masks, modifier combinations, partial coverage, cancellation and inverse');
}
