// node tests/workspace-appearance-integration.mjs --drawing-alpha-mask-m01
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';

export async function checkLargeSelection({browser,origin,api,until,id,evidence}){
  const url='/api/projects/'+id;
  const marks=(await api(url)).paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const documentId='alpha8k',width=8192,height=512,top=(1-height/width)/2;
  const cmd=process.platform==='darwin'?'Meta':'Control',x=777;
  const operation=(action,fields)=>({op:'image',documentId,action,...fields});
  const add=(layerId,kind,patch)=>operation('addLayer',{layerId,kind,patch});
  const post=async(...operations)=>api(url+'/paint/commands',{revision:(await api(url)).revision,operations});
  const write=async options=>{
    const response=await fetch(origin+url+'/paint/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await api(url)).revision,documentId,...options})});
    if(!response.ok)throw Error(await response.text());
    return Buffer.from(await response.arrayBuffer());
  };
  const fill=(layerId,rect,erase=false)=>operation('stroke',{layerId,target:'pixels',
    stroke:{rect,uv:true,color:'#f56322',opacity:1,erase}});
  // Render a true 1 px line alongside M-01's reduced serials in Arachne.
  const span=height/width;
  await post(operation('create',{patch:{name:'细线校验',width,height,bitDepth:16}}),
    add('ink8','pixel',{name:'丝印',maskEnabled:true,maskBase:0,
      maskRaster:{asset:marks,rect:[top,top,top+span,top+span]}}),
    fill('ink8',[0,top,1,1-top]),
    add('line8','pixel',{name:'细线'}),fill('line8',[x/width,top,(x+4)/width,1-top]),
    fill('line8',[(x+1)/width,top,(x+5)/width,1-top],true));
  const bytes=await write({pngDepth:8});
  const alpha=await sharp(bytes).extractChannel('alpha').raw().toBuffer();
  const at=width*height/2+x;
  const probe=a=>Array.from(a.subarray(at-1,at+3));
  console.log('M-01 calibrated alpha',probe(alpha));
  assert.deepEqual(probe(alpha),[0,255,0,0]);
  assert.ok(alpha.filter(v=>v>0).length>height+300);
  const {asset}=await api(url+'/paint/assets',{revision:(await api(url)).revision,name:'丝印样张.png',data:bytes.toString('base64')});
  assert.equal(asset.width,width);
  await post(add('src8','image',{name:'透明度来源',asset:asset.id}),add('dst8','pixel',{name:'接收图层'}));
  const page=await browser.newPage({viewport:{width:1570,height:970}});
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'});
  await page.goto(origin+'/paint.html?project='+id);
  await page.locator('[data-area-mode=drawing]').click({timeout:35000});
  await editor.getByRole('tab',{name:'细线校验'}).click();
  const row=key=>page.locator('[data-image-layer-id='+key+']');
  const target=async()=> (await api(url)).paint.imageDocuments[documentId].layers.find(l=>l.id==='dst8');
  await row('dst8').locator('.document-layer-select').click();
  await row('src8').locator('.document-layer-thumb').click({modifiers:[cmd]});
  const button=page.getByRole('button',{name:'添加蒙版',exact:true});
  await button.click();
  await until(async()=>(await target()).maskEnabled,'高分辨率透明度创建蒙版',12000);
  const mask=async()=>sharp(await write({maskLayerId:'dst8'})).greyscale().raw().toBuffer();
  const gray=await mask();
  let bad=0,max=0;
  for(let i=0;i<alpha.length;i++){
    const delta=Math.abs(alpha[i]-gray[i]);
    if(delta){bad++;max=Math.max(max,delta);}
  }
  console.log('8K selection mask',probe(gray),{bad,max});
  assert.equal(bad,0);
  assert.equal((await target()).maskRaster.asset,asset.id);
  await shot('mask-alpha-8k');
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>!(await target()).maskEnabled,'撤销高分辨率透明度蒙版');
  await page.getByRole('toolbar',{name:'选区操作栏'}).getByRole('button',{name:'创建蒙版',exact:true}).waitFor();
  await editor.getByRole('button',{name:'蒙版隐藏',exact:true}).click();
  await until(async()=>(await target()).maskRaster?.inverted,'从工具栏反向创建蒙版');
  const inverse=await mask();
  for(let i=0;i<alpha.length;i++)if(alpha[i]+inverse[i]!==255)assert.fail('反向透明度误差，位置 '+i);
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  assert.ok((await mask()).equals(inverse));
  console.log('PASS M-01 full-resolution 8K mask, inverse, undo and reload');
}
