import assert from 'node:assert/strict';
import sharp from 'sharp';
import {uvTopology} from '../public/uv-topology.mjs';
import {uvSelectionCommand} from '../public/uv-drawing-selection.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page})=>{
  const root=base+'/api/projects/'+project,documentId='thin';
  const read=async()=>(await fetch(root)).json();
  const send=async (path,body)=>{
    const r=await fetch(root+'/paint/'+path,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!r.ok)throw Error((await r.text()).slice(0,300));
    return r;
  };
  const backing=process.argv.includes('--backing');
  const width=8192,height=128,patch={name:'细线',width,height,bitDepth:16};
  const col=4088,x=col/width,r=x+1/width;
  const strip={node:0,primitive:0,vertices:[[x,0],[r,0],[r,1],[x,1]],
    corners:[0,1,2,0,3,2],faces:[0,1],islands:[0,0]};
  const selection=uvSelectionCommand(uvTopology([strip]),
    {slot:'Porcelain',page:1001,set:0,mode:3,ids:new Set([0])},documentId,patch);
  assert.equal(selection.action,'saveSelection');
  await send('commands',{operations:[{op:'image',documentId,action:'create',patch},
    {op:'image',documentId,action:'addLayer',layerId:'ink',kind:'pixel'},
    ...(backing?[{op:'image',action:'stroke',documentId,layerId:'ink',target:'pixels',
      stroke:{uv:true,rect:[0,0.5-height/(2*width),1,0.5+height/(2*width)],color:'#eec933',opacity:0.5,erase:false}}]:[]),
    selection]});
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click();
  page.setDefaultTimeout(14000);
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const cv=editor.getByLabel('图像文档画布',{exact:true});
  await cv.waitFor();
  await page.locator('[data-flow="image.select.ink"]').click();
  await editor.getByRole('button',{name:'矩形选区',exact:true}).click();
  await editor.locator('.document-selection-library>summary',{hasText:'已存选区'}).click();
  await editor.getByRole('button',{name:'载入选区 '+selection.patch.name,exact:true}).click();
  const metrics=()=>editor.locator('output:visible').allTextContents();
  assert.ok((await metrics()).includes('1 × 128 px'));
  const sample=async(key,column)=>{
    await cv.focus();
    const result=page.waitForResponse(r=>r.url().includes('/paint/commands')||r.url().includes('/paint/undo'));
    await page.keyboard.press(key);
    assert.ok((await result).ok());
    const doc=await read();
    const expected=x=>x===column?255:x===col?0:backing?128:0;
    const start=performance.now();
    const bytes=await (await send('image-export',{documentId,pngDepth:8})).arrayBuffer();
    const alpha=await sharp(Buffer.from(bytes)).extractChannel('alpha').raw().toBuffer();
    assert.ok(alpha.every((v,i)=>v===expected(i%width)),key+' exported pixels');
    const {bounds}=await (await send('image-layout-probe',{documentId,layerIds:['ink']})).json();
    console.log('PNG',Math.round(performance.now()-start)+'ms');
    if(backing)assert.deepEqual(bounds.ink.map(n=>n*width),[0,(width-height)/2,width,(width+height)/2]);
    else if(column<0)assert.equal(bounds.ink,null);
    else assert.deepEqual(bounds.ink.map(n=>n*width),[column,(width-height)/2,column+1,(width+height)/2]);
    const nativeRegion=[col-3,0,10,height];
    const detail=await send('image-live',{documentId,nativeRegion});
    assert.equal(detail.headers.get('X-Paint-Native-Region'),nativeRegion.join(','));
    const data=new Uint8Array(await detail.arrayBuffer());
    assert.equal(data.length,10*height*4);
    assert.ok(data.every((v,i)=>i%4!==3||v===expected((i>>2)%10+col-3)),key+' magnified pixels');
    await editor.locator('.document-image-stage[data-preview-revision="'+doc.revision+'"][data-preview-phase="ready"]').waitFor();
    const px=await cv.evaluate((c,col)=>Array.from(
      c.getContext('2d').getImageData(col/2-2,c.height/2,6,1).data).filter((_,i)=>i%4===3),col);
    console.log(key,'8K column',column,'preview',px);
    const center=column<0?(backing?64:0):column===col&&backing?191:128;
    assert.deepEqual(px,new Array(6).fill(backing?128:0).with(2,center));
  };
  await sample('Alt+Backspace',col);
  await sample('Delete',-1);
  await cv.focus();await page.keyboard.press('ArrowRight');
  assert.ok((await metrics()).includes('1 × 128 px'));
  await sample('Alt+Backspace',col+1);
  await sample((process.platform==='darwin'?'Meta':'Control')+'+z',-1);
});
