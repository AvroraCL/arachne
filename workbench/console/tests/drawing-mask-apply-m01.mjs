// node tests/workspace-appearance-integration.mjs --drawing-mask-apply-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';

export async function checkDrawingMaskApply({browser,origin,api,id,evidence,until}){
  const url='/api/projects/'+id,base=await api(url),paint=url+'/paint';
  const marks=base.paint.layers.find(layer=>layer.name.includes('丝印与腿号')).mask;
  const layers=(doc,key)=>doc.paint.imageDocuments[key].layers;
  function fixture(documentId,depth){
    const op=(action,fields)=>({op:'image',documentId,action,...fields});
    return [
      op('create',{patch:{width:512,height:256,name:'蒙版 '+depth,bitDepth:depth}}),
      op('addLayer',{kind:'pixel',layerId:'ink',patch:{name:'橙色',opacity:.85,blend:'multiply'}}),
      op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.25,.25,.75,.75],opacity:.747,color:'#ff6633',erase:false}}),
      op('createMask',{layerId:'ink',reveal:true}),
      op('stroke',{layerId:'ink',target:'mask',stroke:{uv:true,rect:[.5,.49,.9,.75],opacity:.623,value:.148}}),
      op('updateLayer',{layerId:'ink',patch:{maskDensity:.875,maskFeather:1.5}}),
      op('addLayer',{kind:'image',layerId:'mark',patch:{
        asset:marks,name:'M-01 丝印',scale:.5,x:.25+246/4096,y:.25+1940/4096,blend:'screen',opacity:.79,clipped:true,
        maskEnabled:true,maskBase:.765,styles:{shadow:{enabled:true,color:'#080b17',opacity:66,x:24,y:18,blur:9}}
      }})
    ];
  }
  const page=await browser.newPage({viewport:{width:1570,height:970}}),errors=[];
  page.setDefaultTimeout(16000);page.on('pageerror',e=>errors.push(e.message));
  async function png(documentId,pngDepth){
    const {revision}=await api(url);
    const response=await fetch(origin+paint+'/image-export',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({revision,documentId,pngDepth})});
    assert.equal(response.status,200,response.ok?'':await response.text());
    const image=sharp(Buffer.from(await response.arrayBuffer()));
    assert.equal((await image.metadata()).depth,pngDepth===16?'ushort':'uchar');
    if(pngDepth===8)return image.raw().toBuffer();
    const bytes=await image.toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    const words=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
    assert.ok(words.some((v,i)=>i%4===3&&v%257!==0));
    return words;
  }
  async function compare(before,key,depth,label){
    const after=await png(key,depth);
    assert.equal(after.length,before.length);
    let max=0;
    for(let i=0;i<after.length;i++)max=Math.max(max,Math.abs(after[i]-before[i]));
    console.log('M-01',depth,label,'max channel difference',max);
    assert.ok(max<=1);
  }
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'});
  const menu=name=>page.getByRole('menuitem',{name,exact:true});
  const mask=name=>page.getByRole('button',{name:'选择蒙版 '+name,exact:true});
  async function undo(key,original){
    await editor.getByLabel('图像文档画布',{exact:true}).focus();
    await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+z');
    await until(async()=>layers(await api(url),key).every(l=>l.maskEnabled),'一次撤销恢复蒙版');
    assert.deepEqual(layers(await api(url),key),original);
  }
  try{
    const seed=await api(paint+'/commands',{revision:base.revision,operations:[
      ...fixture('eight',8),...fixture('sixteen',16)
    ]});
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    for(const [key,depth] of [['eight',8],['sixteen',16]]){
      const original=layers(seed,key);
      await editor.getByRole('tab',{name:'蒙版 '+depth,exact:true}).click();
      const before=await png(key,depth);
      await mask('橙色').click({button:'right'});
      await menu('应用到副本').click();
      await until(async()=>layers(await api(url),key).length===3,'保留可编辑的隐藏来源');
      const [saved,copy,mark]=layers(await api(url),key);
      assert.deepEqual(saved,{...original[0],visible:false});
      assert.ok(copy.raster&&copy.visible&&!copy.maskEnabled&&!copy.maskStrokes&&copy.name.includes('副本'));
      assert.equal(copy.kind,'pixel');assert.equal(copy.opacity,.85);assert.equal(copy.blend,'multiply');
      assert.deepEqual(mark,original[1]);
      await compare(before,key,depth,'copy');
      await undo(key,original);
      await mask('M-01 丝印').click({button:'right'});
      await menu('应用图层蒙版').click();
      await until(async()=>!layers(await api(url),key)[1].maskEnabled,'应用丝印图层蒙版');
      const result=layers(await api(url),key)[1];
      assert.equal(result.clipped,true);assert.deepEqual(result.styles,original[1].styles);
      assert.notEqual(result.asset,marks);assert.equal(result.id,'mark');
      await compare(before,key,depth,'apply');
      await shot('mask-apply-'+depth);
      await undo(key,original);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 mask application, hidden editable copy, clipped styles and undo');
  }catch(error){
    console.error(errors,(await page.locator('body').innerText()).slice(-500));
    await shot('mask-apply-failure');throw error;
  }finally{await page.close();}
}
