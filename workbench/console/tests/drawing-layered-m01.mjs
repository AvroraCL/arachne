// node tests/workspace-appearance-integration.mjs --drawing-layered-m01
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {unzipSync,zipSync,strToU8} from 'three/addons/libs/fflate.module.js';

// Deliberately omit all Arachne metadata. Half-opacity white over black is
// 128 in code values, versus 188 when the board is blended in linear light.
async function referenceOra(){
  const solid=background=>sharp({create:{width:128,height:64,channels:4,background}}).png().toBuffer();
  return Buffer.from(zipSync({
    mimetype:strToU8('image/openraster'),
    'stack.xml':strToU8('<image w="128" h="64"><stack><layer name="白色" opacity="0.5" src="data/white.png"/><layer name="黑色" src="data/black.png"/></stack></image>'),
    'data/white.png':await solid('#fff'),
    'data/black.png':await solid('#000')
  },{level:0}));
}

// Use the real M-01 ink as a color reference, then vary the low bits
// continuously. Simply expanding 8-bit channels to 16 must not pass.
async function wideStencil(reference){
  const samples=Uint16Array.from(reference,(color,i)=>{
    const x=(i>>2)%512;
    if(i%4===3)return 0xc000+x;
    return 0x1200+color*160+x;
  });
  const png=await sharp(samples,{raw:{width:512,height:256,channels:4}}).toColourspace('rgb16').png().toBuffer();
  assert.equal(png[24],16);
  const ora=Buffer.from(zipSync({
    mimetype:strToU8('image/openraster'),
    'stack.xml':strToU8('<image w="512" h="256"><stack><layer name="M-01 丝印" src="data/stencil.png"/></stack></image>'),
    'data/stencil.png':png
  },{level:0}));
  return {samples,ora};
}

export async function checkDrawingLayered({browser,origin,api,id,evidence,until}){
  const url='/api/projects/'+id,original=await api(url);
  const markings=original.paint.layers.find(layer=>layer.name.includes('丝印与腿号')).mask;
  const image=(action,fields)=>({op:'image',action,documentId:'trade',...fields});
  const initial=await api(url+'/paint/commands',{revision:original.revision,operations:[
    image('create',{patch:{name:'分层交付',width:512,height:256,colorSpace:'srgb'}}),
    image('addLayer',{kind:'pixel',layerId:'ink',patch:{name:'橙色'}}),
    image('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.25,.25,.75,.75],opacity:1,color:'#ff6633',erase:false}}),
    image('createMask',{layerId:'ink',reveal:true}),
    image('updateLayer',{layerId:'ink',patch:{maskLinked:false}}),
    // Hide exactly the left quarter of the board. ORA bakes it into the ink
    // but PSD must retain the underlying pixels and the editable mask.
    image('stroke',{layerId:'ink',target:'mask',stroke:{uv:true,rect:[.4375,.46875,.46875,.53125],opacity:1,value:0}}),
    image('groupLayers',{layerId:'badge',layerIds:['ink'],patch:{name:'标志组'}}),
    // Frame the actual M-01 shoulder stencil on its 4096² sheet at 1:1.
    image('addLayer',{kind:'image',layerId:'mark',patch:{
      asset:markings,name:'M-01 丝印',scale:1,x:492/4096,y:3880/4096,blend:'screen'}}),
    image('addLayer',{kind:'pixel',layerId:'hidden',patch:{name:'隐藏备用'}}),
    image('stroke',{layerId:'hidden',target:'pixels',stroke:{uv:true,rect:[.1,.1,.9,.9],opacity:1,color:'#001122',erase:false}}),
    image('updateLayer',{layerId:'hidden',patch:{opacity:.6,blend:'multiply',visible:false}})
  ]});
  const page=await browser.newPage({viewport:{width:1570,height:970}}),errors=[];
  page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  let thumbs=0;
  page.on('request',request=>{
    if(request.method()!=='POST'||!request.url().endsWith('/paint/image-live'))return;
    const body=request.postDataJSON();
    if(body.resolution===64&&body.isolatedImageLayer&&!body.inspectMask)thumbs++;
  });
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const tab=name=>editor.getByRole('tab',{name,exact:true});
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const canvas=editor.getByLabel('图像文档画布',{exact:true});
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png')});
  const pixels=async bytes=>sharp(bytes).ensureAlpha().raw().toBuffer();
  async function thumbnailColors(board){
    const rows=page.locator('.document-layer-row:visible canvas.document-layer-thumb:visible');
    let samples=[];
    const names=['隐藏备用','M-01 丝印','橙色'];
    const ids=names.map(name=>board.layers.find(layer=>layer.name===name).id);
    await until(async()=>{
      samples=await rows.evaluateAll((canvases,ids)=>ids.map(id=>{
        const c=canvases.find(c=>c.closest('[data-image-layer-id]').dataset.imageLayerId===id);
        if(!c||c.width===300)return null;
        const ctx=c.getContext('2d');
        return [c.width,c.height,...ctx.getImageData(c.width>>1,c.height>>1,1,1).data];
      }),ids);
      return samples.every(p=>p?.[5]>0);
    },'等待可见层和隐藏层的实际缩略图',8500).catch(e=>{throw Error(e.message+' '+JSON.stringify(samples));});
    assert.equal(samples[0][5],255);
    assert.ok(samples[0][4]>samples[0][3]&&samples[0][3]>samples[0][2]);
    assert.ok(samples[2][2]>samples[2][3]&&samples[2][3]>samples[2][4]);
    return samples;
  }
  const readPng=async()=>{
    const saved=page.waitForEvent('download');
    await button(editor,'导出当前图像 PNG').click();
    return pixels(await fs.readFile(await (await saved).path()));
  };
  const undo=async()=>{
    await canvas.focus();
    await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+z');
  };
  const maskButton=button(page,'选择蒙版 橙色');
  async function waitMask(inverted=false){
    const expected=inverted?[255,0]:[0,255];
    let samples;
    await until(async()=>{
      samples=await maskButton.locator('canvas').evaluate(c=>{
        if(c.width!==64||c.height!==32)return [];
        const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        return [8,48].map(x=>pixels[(16*c.width+x)*4]);
      });
      return expected.every((v,i)=>samples[i]===v);
    },'核对蒙版缩略图的左右覆盖度',8500).catch(e=>{throw Error(e.message+' '+JSON.stringify(samples));});
  }
  const deliver=async(label,action,ext,title='分层交付',depth=8)=>{
    await button(editor,'图像导出选项').click();
    await page.getByRole('menuitem',{name:'分层 '+label,exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'导出分层 '+label});
    assert.ok((await dialog.innerText()).includes(depth+' 位 sRGB'));
    if(title==='分层交付'){
      const extent=button(dialog,'画板外像素');
      assert.match(await extent.innerText(),/裁切到画板/);
      if(ext==='psd'){
        await extent.click();
        await page.getByRole('option',{name:'保留原尺寸置入图层',exact:true}).click();
        await shot('layered-keep');
      }
    }
    if(ext==='png')await shot('layered-options');
    const ready=page.waitForEvent('download');
    await button(dialog,'导出 '+action).click();
    const download=await ready;
    assert.equal(download.suggestedFilename(),title+'.'+ext);
    return fs.readFile(await download.path());
  };
  const open=async(name,bytes,method)=>{
    const ready=page.waitForResponse(r=>r.url().includes('/paint/image-layered?'));
    if(method==='drop'){
      const dt=await page.evaluateHandle(({name,base64})=>{
        const data=new DataTransfer();
        const file=new File([Uint8Array.from(atob(base64),ch=>ch.charCodeAt(0))],name,{type:'application/octet-stream'});
        data.items.add(file);
        return data;
      },{name,base64:bytes.toString('base64')});
      try{await canvas.dispatchEvent('drop',{dataTransfer:dt});}
      finally{await dt.dispose();}
    }else{
      if(method!=='blank')await page.locator('.app-menus summary').filter({hasText:'文件'}).click();
      const choose=page.waitForEvent('filechooser');
      if(method==='blank')await button(editor,'从图片打开图像文档').click();
      else await page.locator('#open-image-file').click();
      const picker=await choose;
      assert.match(await picker.element().getAttribute('accept'),/\.psd,\.ora/);
      await picker.setFiles({name,mimeType:'application/octet-stream',buffer:bytes});
    }
    const response=await ready;
    assert.equal(response.request().headers()['content-type'],'application/octet-stream');
    return response;
  };
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    await tab('分层交付').click();
    const sourceThumbs=await thumbnailColors(initial.paint.imageDocuments.trade);
    await waitMask();
    const reference=await pixels(await deliver('OpenRaster','PNG','png'));
    assert.equal(reference.length,512*256*4);
    assert.equal(reference[(128*512+256)*4+3],255);
    let white=0,orange=0;
    for(let i=0;i<reference.length;i+=4){
      if(reference[i+1]>235&&reference[i+2]>235)white++;
      if(reference[i]>210&&reference[i+1]<145&&reference[i+2]<98)orange++;
    }
    assert.ok(white>5000&&orange>5000,'the real identification stencil and ink must both be visible, got '+white+' / '+orange);
    console.log('PASS M-01 layered copy options and PNG fallback');
    let ora;
    for(const [ext,label] of [['ora','OpenRaster'],['psd','PSD']]){
      const before=await api(url);
      const bytes=await deliver(label,label,ext);
      if(ext==='ora'){
        ora=bytes;
        const zip=unzipSync(bytes);
        assert.equal(Buffer.from(zip.mimetype).toString(),'image/openraster');
        assert.ok(zip['Thumbnails/thumbnail.png']);
        assert.ok((await pixels(zip['mergedimage.png'])).equals(reference));
      }else assert.equal(bytes.toString('ascii',0,4),'8BPS');
      assert.equal((await api(url)).revision,before.revision);
      const response=await open('重开-'+ext+'.'+ext,bytes,ext==='psd'?'drop':'file');
      if(!response.ok())assert.fail((await response.text()).slice(0,280));
      const result=await response.json(),doc=await api(url);
      assert.equal(doc.revision,before.revision+1);
      const board=doc.paint.imageDocuments[result.documentId];
      assert.deepEqual([board.width,board.height],[512,256]);
      const named=name=>board.layers.find(l=>l.name===name);
      assert.ok(board.layers.every(l=>l.blendSpace!=='srgb'),'native linear mixing must survive a round trip');
      assert.equal(named('标志组').kind,'group');
      assert.equal(named('橙色').parentId,named('标志组').id);
      assert.ok(named('M-01 丝印').asset);
      assert.equal(named('M-01 丝印').blend,'screen');
      const placed=doc.paint.assets[named('M-01 丝印').asset];
      assert.deepEqual([placed.width,placed.height],ext==='psd'?[4096,4096]:[512,256]);
      assert.equal(named('隐藏备用').visible,false);
      assert.equal(named('隐藏备用').blend,'multiply');
      assert.ok(Math.abs(named('隐藏备用').opacity-.6)<=1/255);
      if(result.warnings?.length)await button(page,'知道了').click();
      await editor.getByRole('tab',{name:board.name,selected:true,exact:true}).waitFor();
      const loaded=await thumbnailColors(board),requests=thumbs;
      await tab('分层交付').click();
      assert.deepEqual(await thumbnailColors(initial.paint.imageDocuments.trade),sourceThumbs);
      await tab(board.name).click();
      assert.deepEqual(await thumbnailColors(board),loaded);
      assert.equal(thumbs,requests,'board switching should reuse non-embedded layer thumbnails');
      console.log('PASS '+label+' thumbnails on board switch, hidden + M-01 stencil + group child',loaded);
      const ink=named('橙色');
      if(ext==='psd'){
        assert.ok(ink.maskEnabled&&doc.paint.assets[ink.maskRaster.asset]);
        assert.equal(ink.maskLinked,false,'PSD mask must remain independent after re-opening');
        await waitMask();
      }else assert.equal(ink.maskRaster,undefined);
      await shot('reopened-'+ext);
      const view=await readPng();
      assert.ok(view.equals(reference),ext+' composited pixels changed after reopening');
      if(ext==='psd'){
        const current=async()=>(await api(url)).paint.imageDocuments[result.documentId].layers.find(l=>l.id===ink.id);
        await maskButton.click();
        await button(page,'反相蒙版').click();
        await until(async()=>(await current()).maskRaster.inverted,'反相 PSD 位图蒙版');
        await waitMask(true);
        const inverted=await readPng();
        const orange=(buf,x)=>{const i=(128*512+x)*4;return buf[i]-buf[i+1]>60;};
        assert.deepEqual([orange(view,16),orange(view,496),orange(inverted,16),orange(inverted,496)],
          [false,true,true,false],'inverting the mask must expose the original pixels');
        await shot('psd-mask-inverted');
        await undo();
        await until(async()=>!(await current()).maskRaster.inverted,'撤销蒙版反相');
        await waitMask();
        assert.ok((await readPng()).equals(reference),'undo should restore the masked output');
        console.log('PASS M-01 editable PSD mask, thumbnail invalidation, hidden pixels and undo');
      }
      await undo();
      await until(async()=>!(await api(url)).paint.imageDocuments[result.documentId],'撤销分层导入');
      await tab('分层交付').click();
      console.log('PASS M-01 '+label+' layered export, import, group, hidden blend, PNG equality and undo');
    }
    const externalZip=unzipSync(ora);
    const stackXml=Buffer.from(externalZip['stack.xml']).toString().replace(/composite-op="[^"]+"/,'composite-op="svg:plus"');
    assert.match(stackXml,/svg:plus/);
    externalZip['stack.xml']=strToU8(stackXml);
    const unsupported=Buffer.from(zipSync(externalZip,{level:0}));
    const dialog=page.getByRole('dialog',{name:'打开合成副本'});
    const attempt=async()=>{
      const response=await open('带特殊混合.ora',unsupported,'drop');
      assert.equal(response.status(),422);
      assert.equal((await response.json()).code,'unsupported_layers');
      await dialog.waitFor();
      assert.match(await dialog.innerText(),/svg:plus/);
      assert.equal(await button(dialog,'取消').evaluate(b=>b===document.activeElement),true);
    };
    const previous=await api(url);
    await attempt();
    await shot('layered-unsupported');
    await button(dialog,'取消').click();
    // The accessible role disappears on close(), before the browser
    // dispatches the close event and the import transaction is released.
    await page.locator('dialog[aria-label="打开合成副本"]').waitFor({state:'detached'});
    assert.equal((await api(url)).revision,previous.revision);
    await attempt();
    const ready=page.waitForResponse(r=>r.url().includes('/paint/image-layered?'));
    await button(dialog,'打开合成副本').click();
    const response=await ready;
    if(!response.ok())assert.fail(await response.text());
    const copy=await response.json(),board=copy.document.paint.imageDocuments[copy.documentId];
    assert.equal(copy.composite,true);
    assert.equal(copy.document.revision,previous.revision+1);
    assert.equal(board.layers.length,1);
    assert.match(board.name,/合成副本/);
    await editor.getByRole('tab',{name:board.name,selected:true,exact:true}).waitFor();
    assert.ok((await readPng()).equals(reference),'merged image must be read from the file at full resolution');
    await undo();
    await until(async()=>!(await api(url)).paint.imageDocuments[copy.documentId],'撤销合成副本');
    await tab('分层交付').click();
    console.log('PASS M-01 unsupported ORA prompts, cancel is a no-op, merged copy matches reference and undoes in one step');
    const before=await api(url);
    const bad=await open('损坏.ORA',Buffer.from('PK incomplete'),'drop');
    assert.ok(!bad.ok());
    assert.match((await bad.json()).error,/OpenRaster ZIP 文件损坏/);
    const after=await api(url);
    assert.equal(after.revision,before.revision);
    assert.deepEqual(after.paint.imageDocuments,initial.paint.imageDocuments);
    console.log('PASS M-01 malformed drop leaves the project and revision unchanged');
    await button(page,'删除图像文档').click();
    const reopened=await open('从空白页打开.ORA',ora,'blank');
    assert.ok(reopened.ok());
    await editor.getByRole('tab',{name:'从空白页打开',selected:true,exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 empty editor file chooser opens a layered board');
    const external=await open('外部叠色.ora',await referenceOra(),'drop');
    if(!external.ok())assert.fail(await external.text());
    const {documentId}=await external.json();
    await editor.getByRole('tab',{name:'外部叠色',selected:true,exact:true}).waitFor();
    const layers=async()=>(await api(url)).paint.imageDocuments[documentId].layers;
    const whiteLayer=(await layers()).find(l=>l.name==='白色');
    assert.equal(whiteLayer.blendSpace,'srgb');
    const red=async()=>(await readPng())[0];
    assert.ok(Math.abs(await red()-128)<=1);
    await page.locator('[data-image-layer-id="'+whiteLayer.id+'"] .document-layer-select').click();
    await button(page,'图层混合空间').click();
    await page.getByRole('option',{name:'线性光',exact:true}).click();
    const space=async()=>(await layers()).find(l=>l.name==='白色').blendSpace;
    await until(async()=>await space()==='linear','切换线性光混合');
    assert.equal(await red(),188);
    await undo();
    await until(async()=>await space()==='srgb','撤销混合空间');
    assert.ok(Math.abs(await red()-128)<=1);
    await shot('foreign-blend');
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 external untagged ORA, encoded blending, manual linear toggle and undo');
    const wide=await wideStencil(reference);
    const imported=await open('精度检查.ora',wide.ora,'file');
    if(!imported.ok())assert.fail(await imported.text());
    const newBoard=(await imported.json()).documentId;
    await editor.getByRole('tab',{name:'精度检查',selected:true,exact:true}).waitFor();
    assert.equal((await api(url)).paint.imageDocuments[newBoard].bitDepth,16);
    const result=unzipSync(await deliver('OpenRaster','OpenRaster','ora','精度检查',16));
    for(const key of ['mergedimage.png','data/layer0000.png']){
      assert.equal(result[key][24],16);
      const decoded=await sharp(result[key]).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
      const samples=new Uint16Array(decoded.buffer,decoded.byteOffset,decoded.byteLength/2);
      assert.equal(samples.length,wide.samples.length);
      let max=0;
      for(let i=0;i<samples.length;i++)max=Math.max(max,Math.abs(samples[i]-wide.samples[i]));
      assert.ok(max<=1,key+' maximum sample error was '+max);
      console.log('PASS M-01 ORA16',key,'max sample difference',max);
    }
    await shot('wide-ora');
    const psd16=await deliver('PSD','PSD','psd','精度检查',16);
    assert.equal(psd16.readUInt16BE(22),16);
    assert.ok(psd16.includes('8BIMLr16'));
    const reopened16=await open('重开高精度.psd',psd16,'drop');
    if(!reopened16.ok())assert.fail(await reopened16.text());
    const copyId=(await reopened16.json()).documentId;
    await editor.getByRole('tab',{name:'重开高精度',selected:true,exact:true}).waitFor();
    const copyBoard=(await api(url)).paint.imageDocuments[copyId];
    assert.equal(copyBoard.bitDepth,16);
    assert.equal(copyBoard.layers[0].name,'M-01 丝印');
    const roundtrip=unzipSync(await deliver('OpenRaster','OpenRaster','ora','重开高精度',16));
    for(const key of ['mergedimage.png','data/layer0000.png']){
      const decoded=await sharp(roundtrip[key]).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
      assert.ok(decoded.equals(Buffer.from(wide.samples.buffer)),'PSD16 changed ink or alpha in '+key);
    }
    await shot('wide-psd');
    console.log('PASS M-01 PSD16 ink, alpha and PNG16 post-export samples');

    // An isolated channel write cannot be handed off as an RGBA layer.
    // Offer the real composited PNG, without silently exporting another type.
    const channelBoard=await api(url+'/paint/commands',{revision:(await api(url)).revision,operations:[
      image('create',{patch:{name:'单通道丝印',width:512,height:256,colorSpace:'srgb',bitDepth:16}}),
      image('addLayer',{kind:'pixel',layerId:'ink'}),
      image('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.44,.47,.56,.53],color:'#5080cc',opacity:1,erase:false}}),
      image('addLayer',{kind:'image',layerId:'mark',patch:{
        asset:copyBoard.layers[0].asset,name:'M-01 丝印',scale:.125,x:.5,y:.5,writeChannel:'r'}})
    ]});
    await page.reload();
    await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    await tab('单通道丝印').click();
    const referenceChannel=await readPng();
    for(const label of ['PSD','OpenRaster']){
      await button(editor,'图像导出选项').click();
      await page.getByRole('menuitem',{name:'分层 '+label,exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'导出分层 '+label});
      assert.match(await dialog.innerText(),/M-01 丝印.*R 通道/);
      assert.equal(await button(dialog,'导出 '+label).count(),0);
      if(label==='PSD'){
        await shot('layered-channel');
        await button(dialog,'取消').click();
      }else{
        const ready=page.waitForEvent('download');
        await button(dialog,'导出 PNG').click();
        const file=await ready;
        assert.equal(file.suggestedFilename(),'单通道丝印.png');
        assert.ok(referenceChannel.equals(await pixels(await fs.readFile(await file.path()))));
      }
    }
    assert.equal((await api(url)).revision,channelBoard.revision);
    console.log('PASS M-01 isolated channel warnings, cancel and explicit composite PNG');

    const p3=await api('/api/projects',{workflowType:'pbr_paint',sourceProjectId:id,name:'M-01 P3',workingColorSpace:'display-p3'});
    await api('/api/projects/'+p3.id+'/paint/commands',{revision:p3.revision,operations:[
      image('create',{patch:{name:'P3 色板',width:512,height:256,colorSpace:'display-p3',bitDepth:16}}),
      image('addLayer',{kind:'pixel',layerId:'ink'}),
      image('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.47,.48,.53,.52],color:'#00ff00',opacity:1,erase:false}})
    ]});
    await page.goto(origin+'/paint.html?project='+p3.id);
    await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    await tab('P3 色板').click();
    await button(editor,'图像导出选项').click();
    await page.getByRole('menuitem',{name:'分层 PSD',exact:true}).click();
    const colorDialog=page.getByRole('dialog',{name:'导出分层 PSD'});
    const spacePicker=button(colorDialog,'分层副本颜色空间');
    assert.match(await spacePicker.innerText(),/sRGB/);
    await spacePicker.click();
    await colorDialog.getByRole('option',{name:/保留.*P3/}).click();
    await shot('layered-p3');
    const downloaded=page.waitForEvent('download');
    await button(colorDialog,'导出 PSD').click();
    const originalSpace=await fs.readFile(await (await downloaded).path());
    const p3Profile=await fs.readFile(path.join(import.meta.dirname,'../public/color-profiles/DisplayP3-v4.icc'));
    assert.ok(originalSpace.includes(p3Profile));
    console.log('PASS M-01 layered RGB space selector, default sRGB and embedded Display P3');
    assert.deepEqual(errors,[]);
  }catch(error){
    console.error(errors,(await page.locator('body').innerText()).slice(-500));await shot('layered-failure');throw error;
  }finally{await page.close();}
}
