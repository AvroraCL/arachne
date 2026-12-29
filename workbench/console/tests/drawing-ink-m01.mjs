// node tests/workspace-appearance-integration.mjs --drawing-ink-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import {importProjectFile} from '../release-support/windows/project-file.mjs';


export async function checkDrawingInk({browser,origin,api,id,evidence,data}){
  const route='/api/projects/'+id,original=await api(route);
  const op=(action,args)=>({op:'image',action,documentId:'doc',...args});
  await api(route+'/paint/commands',{revision:original.revision,operations:[
    op('create',{patch:{width:4096,height:4096}}),
    ...['bottom','top'].flatMap((layerId,i)=>[
      op('addLayer',{layerId,kind:'pixel',patch:{name:i?'上层':'下层'}}),
      op('stroke',{layerId,target:'pixels',stroke:{uv:true,rect:[.25,.25,.6,.6],opacity:1,color:i?'#2277dd':'#000000',erase:false}})
    ])
  ]});
  const page=await browser.newPage({viewport:{width:1440,height:940}}),errors=[];
  page.setDefaultTimeout(8500);page.on('pageerror',e=>errors.push(e.message));
  const mod=process.platform==='darwin'?'Meta':'Control';
  const ed=page.locator('.editor-area[data-editor=image]:visible').first(),cv=ed.getByLabel('图像文档画布',{exact:true});
  const ctl=n=>ed.getByRole('button',{name:n,exact:true});
  const key=k=>page.keyboard.press(k);
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png')});
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click();
    await cv.waitFor();
    await page.locator('[data-flow="image.select.bottom"]').click();
    const front=ed.getByLabel('图像前景色',{exact:true});
    const waitFor=async predicate=>{
      for(let i=0;i<80;i++){if(await predicate())return;await page.waitForTimeout(100);}
      throw Error('State did not converge');
    };
    const choose=async(label,value)=>{
      await ctl(label).click();
      await page.getByRole('option',{name:value,exact:true}).click();
    };
    await cv.focus();await key('b');
    const size=ed.locator('input[aria-label="像素半径"]').first();
    await size.fill('320');await size.press('Enter');
    await choose('画笔混合模式','滤色');
    await ctl('笔尖参数').click();
    await choose('对称绘制','双轴');
    await shot('drawing-ink');
    await key('Escape');
    const bounds=await cv.boundingBox();
    const at=(x,y)=>[bounds.x+bounds.width*x,bounds.y+bounds.height*y];
    const strokes=async()=>(await api(route)).paint.imageDocuments.doc.layers.find(l=>l.id==='bottom').strokes;
    await page.mouse.click(...at(.35,.35));
    await waitFor(async()=>(await strokes()).length===2);
    const last=(await strokes()).at(-1);
    assert.equal(last.brushBlend,'screen');
    assert.equal(last.symmetry.mode,'dual');
    assert.equal(last.radius,320/4096);
    console.log('PASS M-01 blend, symmetry and radius >256');
    await ctl('笔尖参数').click();
    await ed.getByLabel('包含前景色').check();
    await ed.getByLabel('包含混合模式').check();
    await ed.getByLabel('笔刷名称',{exact:true}).fill('测试滤色笔');
    await ctl('保存预设').click();
    const saved=async()=>Object.values((await api(route)).paint.brushes??{}).find(b=>b.name==='测试滤色笔');
    await waitFor(saved);
    const params=(await saved()).graph.nodes.find(n=>n.type==='brush').params;
    assert.equal(params.inkColor,await front.inputValue());
    assert.equal(params.brushBlend,'screen');
    console.log('PASS M-01 preset');
    await ed.getByRole('dialog',{name:'笔尖参数'}).waitFor({state:'hidden'});
    await ctl('仿制图章').click();
    const altClick=async(x,y)=>{
      await page.keyboard.down('Alt');await page.mouse.click(...at(x,y));await page.keyboard.up('Alt');
      await ed.locator('.document-clone-source').waitFor({state:'visible'});
    };
    await altClick(.4,.4);
    const set=async(name,value)=>{
      const field=ed.locator('input[aria-label="'+name+'"]');
      await field.fill(value);await field.press('Tab');
    };
    await ctl('笔尖参数').click();
    await set('源旋转 °','90');await set('源缩放 %','150');
    await key('Escape');
    await ctl('仿制源 2').click();
    await altClick(.36,.36);
    await ctl('仿制源 1').click();
    await page.mouse.move(...at(.7,.6));
    const overlay=ed.locator('.document-clone-preview');
    await overlay.waitFor({state:'visible'});
    assert.ok(await overlay.evaluate(c=>c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data[3]));
    await shot('drawing-clone');
    await page.mouse.click(...at(.7,.6));
    await waitFor(async()=>(await strokes()).length===3);
    assert.deepEqual((await strokes()).at(-1).clone.transform.slice(2),[1.5,90]);
    console.log('PASS M-01 transformed clone source, preview and slots');
    await ctl('图层复合').click();
    const names=ed.getByLabel('复合名称');
    await names.fill('全部显示');await ctl('新建图层复合').click();
    await ctl('应用复合 全部显示').waitFor();
    const visible=async()=>(await api(route)).paint.imageDocuments.doc.layers.find(l=>l.id==='top').visible;
    await page.getByRole('button',{name:'隐藏 上层',exact:true}).click();
    await waitFor(async()=>!await visible());
    await names.fill('仅底纹');await ctl('新建图层复合').click();
    await ctl('应用复合 仅底纹').waitFor();
    const beforeCompare=await api(route),comparison=page.getByRole('dialog',{name:'图层复合对比'});
    await ctl('对比图层复合').click();
    await comparison.getByText(/拖动分界线对比/).waitFor();
    await comparison.locator('select').last().selectOption('全部显示',{force:true});
    await comparison.getByText(/拖动分界线对比/).waitFor();
    const sides=await comparison.locator('canvas').evaluateAll(items=>items.map(c=>
      Array.from(c.getContext('2d').getImageData(Math.floor(.55*c.width),Math.floor(.55*c.height),1,1).data)));
    assert.deepEqual(sides,[[0,0,0,255],[34,119,221,255]]);
    await comparison.getByLabel('对比分界').press('ArrowLeft');
    await shot('drawing-comps-compare');
    await key('Escape');await comparison.waitFor({state:'hidden'});
    assert.equal((await api(route)).revision,beforeCompare.revision);
    assert.equal(await visible(),false);
    console.log('PASS M-01 read-only split layer comp comparison');
    await ctl('应用复合 全部显示').click();
    await waitFor(visible);
    await cv.focus();await key(mod+'+z');
    await waitFor(async()=>!await visible());
    await key(mod+'+Shift+z');await waitFor(visible);
    await shot('drawing-comps');
    assert.equal((await strokes()).length,3);
    console.log('PASS M-01 layer comps, undo and redo');
    const fileMenu=page.locator('.paint-menu').filter({has:page.locator('#create-paint-backup')}).locator('summary').first();
    await fileMenu.click();
    const downloading=page.waitForEvent('download',{timeout:60000});
    await page.locator('#create-paint-backup').click();
    const archive=path.join(data,'M01-drawing.arcd');
    await (await downloading).saveAs(archive);
    const restored=await importProjectFile(archive,origin);
    const restoredDoc=await api('/api/projects/'+restored);
    assert.deepEqual(restoredDoc.paint.imageDocuments,(await api(route)).paint.imageDocuments);
    const now=await api(route);
    await api(route+'/paint/commands',{revision:now.revision,operations:[
      op('resizeImage',{patch:{width:8192,height:8192}})
    ]});
    await page.reload();await cv.waitFor();
    await page.locator('[data-flow="image.select.bottom"]').click();
    await cv.focus();await key('i');
    await choose('取样大小','101 × 101 平均');
    const box=await cv.boundingBox();
    for(const [source,color] of [['当前及下方（忽略调整层）','#000000'],['可见合成（忽略调整层）','#2277dd']]){
      await choose('取样来源',source);
      const reply=page.waitForResponse(r=>r.url().endsWith('/image-live')&&r.request().postData()?.includes('exactSample'));
      await page.mouse.click(box.x+box.width*.5,box.y+box.height*.5);
      const res=await reply;
      assert.equal(res.status(),200);
      assert.equal((await res.body()).length,101*101*4);
      await waitFor(async()=>await front.inputValue()===color);
    }
    console.log('PASS M-01 8K 101x101 local sampling and scope selection');
    const large=await api(route);
    await api(route+'/paint/commands',{revision:large.revision,operations:[
      op('resizeImage',{patch:{width:1107,height:731}}),
      op('cropCanvas',{patch:{width:1057,height:650,left:13,top:27}})
    ]});
    await page.reload();await cv.waitFor();
    await page.locator('[data-flow="image.select.bottom"]').click();
    await cv.focus();await key('i');
    await choose('取样大小','101 × 101 平均');
    await choose('取样来源','当前及下方（忽略调整层）');
    const cropped=await cv.boundingBox();
    const sampled=page.waitForResponse(r=>r.url().endsWith('/image-live')&&r.request().postData()?.includes('exactSample'));
    await page.mouse.click(cropped.x+cropped.width*.5,cropped.y+cropped.height*.5);
    const result=await sampled;
    assert.equal(result.status(),200);
    assert.deepEqual(result.request().postDataJSON().nativeRegion.slice(2),[101,101]);
    assert.equal((await result.body()).length,101*101*4);
    await waitFor(async()=>await front.inputValue()==='#000000');
    console.log('PASS M-01 resized and fractionally cropped 101x101 sampling in output pixels');
    assert.deepEqual(errors,[]);
  }catch(err){
    console.error(errors,await ed.locator('.document-status-bar').innerText({timeout:500}).catch(()=>''));await shot('drawing-ink-error');throw err;
  }finally{await page.close();}
}
