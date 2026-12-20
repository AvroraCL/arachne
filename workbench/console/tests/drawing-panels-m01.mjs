// node tests/workspace-appearance-integration.mjs --drawing-panels-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import {importProjectFile} from '../release-support/windows/project-file.mjs';


export async function checkDrawingPanels({browser,origin,api,id,evidence,data}){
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
    const sideButton=name=>page.getByRole('button',{name,exact:true});
    const layers=page.locator('[data-editor=imageLayers]'),properties=page.locator('[data-editor=imageProperties]');
    const divider=page.getByRole('separator',{name:'调整区域宽度',exact:true});
    const savedRevision=(await api(route)).revision;
    await divider.press('ArrowLeft');
    const sideWidth=(await layers.boundingBox()).width;
    const beforeWidth=(await ed.boundingBox()).width;
    await ctl('实际像素').click();
    const names=['颜色面板','图层复合','画布导航器'];
    const visiblePanels=()=>ed.locator('.drawing-panel:visible').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
    const original=await cv.boundingBox();
    for(const name of names.slice(0,2))await ctl(name).click();
    assert.deepEqual(await visiblePanels(),names.slice(0,2));
    await ctl('收起画布面板').click();
    assert.deepEqual(await visiblePanels(),[]);
    assert.equal(await layers.isVisible(),true);
    assert.deepEqual(await cv.boundingBox(),original);
    await ctl('画布导航器').click();
    assert.deepEqual(await visiblePanels(),['画布导航器']);
    assert.equal(await ctl('展开画布面板').isVisible(),false);
    await key('Escape');
    assert.deepEqual(await visiblePanels(),[]);
    await ctl('展开画布面板').click();
    assert.deepEqual(await visiblePanels(),names.slice(0,2));
    await ctl('画布导航器').click();
    await sideButton('收起右侧面板').click();
    assert.deepEqual(await visiblePanels(),[]);
    assert.equal(await ctl('展开画布面板').isVisible(),false);
    await sideButton('展开右侧面板').waitFor();
    assert.equal(await layers.isVisible(),false);
    assert.equal(await properties.isVisible(),false);
    assert.ok((await ed.boundingBox()).width>beforeWidth+200);
    const folded=await cv.boundingBox();
    assert.ok(Math.abs(folded.width-4096)<1);
    for(const name of names){
      await sideButton('临时显示'+name).click();
      assert.deepEqual(await visiblePanels(),[name]);
    }
    await sideButton('临时显示图像图层').click();
    assert.deepEqual(await visiblePanels(),[]);
    await layers.waitFor({state:'visible'});
    await page.locator('[data-flow="image.select.top"]').click();
    assert.deepEqual(await cv.boundingBox(),folded);
    await shot('drawing-side-layers');
    await sideButton('临时显示图像属性').click();
    await properties.waitFor({state:'visible'});
    assert.equal(await layers.isVisible(),false);
    await key('Escape');
    assert.equal(await properties.isVisible(),false);
    await sideButton('临时显示图像属性').click();
    await sideButton('临时显示颜色面板').click();
    assert.equal(await properties.isVisible(),false);
    assert.deepEqual(await visiblePanels(),['颜色面板']);
    await key('Escape');
    assert.deepEqual(await visiblePanels(),[]);
    await sideButton('临时显示图像图层').click();
    await page.locator('[data-flow="image.select.bottom"]').click();
    await cv.click();
    assert.equal(await layers.isVisible(),false);
    await ctl('适应画布').click();
    await shot('drawing-side-rail');
    await page.reload();await cv.waitFor();
    assert.deepEqual(await visiblePanels(),[]);
    await sideButton('展开右侧面板').click();
    assert.deepEqual(await visiblePanels(),names);
    for(const name of names)await ctl(name).click();
    assert.equal((await layers.boundingBox()).width,sideWidth);
    assert.equal(await properties.isVisible(),true);
    await cv.focus();await key('Shift+Tab');
    await sideButton('展开右侧面板').waitFor();
    await key('Shift+Tab');await layers.waitFor({state:'visible'});
    await divider.press('Home');
    assert.equal((await api(route)).revision,savedRevision);
    console.log('PASS M-01 folding rail, canvas panel group, five flyouts, manual scale, shortcuts and saved split width');
    const front=ed.getByLabel('图像前景色',{exact:true});
    const initial=await cv.boundingBox();
    await ctl('颜色面板').click();
    const hex=ed.getByLabel('前景色十六进制');
    await hex.fill('#11cc88');await key('Enter');
    assert.equal(await front.inputValue(),'#11cc88');
    await ctl('收藏前景色').click();
    await ctl('工程配色').click();
    await hex.fill('#dc6722');await key('Enter');
    await ctl('收藏前景色').click();
    const stored=async()=>(await api(route)).paint.drawingPalette;
    const waitFor=async predicate=>{
      for(let i=0;i<80;i++){if(await predicate())return;await page.waitForTimeout(100);}
      throw Error('State did not converge');
    };
    await waitFor(async()=> (await stored())?.includes('#dc6722'));
    assert.deepEqual(await cv.boundingBox(),initial);
    await shot('drawing-colors');
    await cv.focus();await key(mod+'+z');
    await waitFor(async()=>!(await stored())?.length);
    await key(mod+'+Shift+z');
    await waitFor(async()=> (await stored())?.includes('#dc6722'));
    console.log('PASS engineering palette, undo and redo without changing pose');
    await page.reload();
    await cv.waitFor();
    if(!await hex.isVisible())await ctl('颜色面板').click();
    await ctl('个人色板').click();await ctl('#11cc88').click();
    assert.equal(await front.inputValue(),'#11cc88');
    await ctl('工程配色').click();await ctl('#dc6722').click();
    assert.equal(await front.inputValue(),'#dc6722');
    await ed.locator('.drawing-wheel').click({position:{x:79,y:22}});
    assert.notEqual(await front.inputValue(),'#dc6722');
    console.log('PASS reopen personal and project colors and pick from wheel');
    const popup=page.getByRole('dialog',{name:'快捷笔刷'});
    const manager=page.getByRole('dialog',{name:'管理笔刷分组'});
    const manage=()=>popup.getByRole('button',{name:'管理笔刷分组'}).click();
    const brush=label=>manager.getByRole('checkbox',{name:label,exact:true});
    const group=()=>popup.getByLabel('笔刷分组',{exact:true});
    await cv.focus();await key('b');await cv.click({button:'right'});await manage();
    await manager.getByLabel('分组名称').fill('线稿');await key('Enter');
    await brush('硬笔').check();await brush('柔笔').check();
    await manager.getByRole('button',{name:'移入 线稿'}).click();
    const row=text=>manager.locator('label').filter({hasText:text});
    await row('柔笔').dragTo(row('硬笔'),{targetPosition:{x:80,y:6}});
    await shot('drawing-folders');
    await manager.getByText('完成').click();
    await page.reload();await cv.waitFor();await cv.focus();await key('b');await cv.click({button:'right'});
    await group().selectOption({index:2});
    const ordered=()=>popup.locator('.drawing-brush-picker>div:last-child button span').allTextContents();
    assert.deepEqual(await ordered(),['柔笔','硬笔']);
    await manage();await manager.getByRole('button',{name:'重命名 线稿'}).click();
    await manager.getByLabel('分组名称').fill('墨线');await key('Enter');
    await manager.getByRole('button',{name:'解散 墨线'}).click();
    await manager.getByText('完成').click();
    await cv.click({button:'right'});
    const ids=await ordered();
    assert.ok(['柔笔','硬笔','磨损'].every(id=>ids.includes(id)));
    await key('Escape');
    console.log('PASS batch brush move, drag order, reload, rename and non-destructive ungroup');
    const revision=(await api(route)).revision;
    await ctl('画布导航器').click();
    const map=ed.locator('.drawing-map'),box=map.locator('polygon');
    await map.waitFor();
    await ctl('实际像素').click();
    await waitFor(async()=>await ed.locator('.drawing-map-controls span').innerText()==='100.0%');
    await page.waitForFunction(()=>{
      const c=document.querySelector('.drawing-map canvas');
      return c?.getContext('2d').getImageData(Math.round(.35*c.width),Math.round(.35*c.height),1,1).data[2]===221;
    },null,{timeout:8000});
    const bounds=await map.boundingBox();
    const dragView=async(distance=bounds.width*.1)=>{
      const a=await cv.boundingBox();
      const frame=await box.boundingBox(),x=frame.x+frame.width*.46,y=frame.y+frame.height*.5;
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+distance,y,{steps:5});await page.mouse.up();
      const b=await cv.boundingBox();return [b.x-a.x,b.y-a.y];
    };
    const [dx,dy]=await dragView();
    assert.ok(Math.abs(dx+409.6)<2&&Math.abs(dy)<2,[dx,dy].join());
    await ctl('实际像素').click();
    await ctl('画布视图').click();
    const angle=ed.locator('.document-orientation-popup input[type=number]');
    await angle.evaluate(input=>{input.value='90';input.dispatchEvent(new Event('input',{bubbles:true}));});
    await ctl('水平镜像视图').click();await ctl('画布视图').click();
    await waitFor(async()=> (await box.boundingBox()).height>(await box.boundingBox()).width);
    const [mx,my]=await dragView();
    assert.ok(Math.abs(mx)<2&&Math.abs(my-409.6)<2,[mx,my].join());
    await map.click({position:{x:Math.round(.35*bounds.width),y:Math.round(.35*bounds.height)}});
    await ctl('导航器缩小').click();await ctl('导航器放大').click();
    await waitFor(async()=>await ed.locator('.drawing-map-controls span').innerText()==='100.0%');
    await shot('drawing-panels');
    await ctl('导航器适应画布').click();
    assert.equal((await api(route)).revision,revision);
    console.log('PASS navigator pixels, drag at 100%, rotated mirrored drag, zoom and fit without edits');
    const fileMenu=page.locator('.paint-menu').filter({has:page.locator('#create-paint-backup')}).locator('summary').first();
    await fileMenu.click();
    const downloading=page.waitForEvent('download',{timeout:60000});
    await page.locator('#create-paint-backup').click();
    const archive=path.join(data,'M01-drawing.arcd');
    await (await downloading).saveAs(archive);
    const restored=await importProjectFile(archive,origin);
    const restoredDoc=await api('/api/projects/'+restored);
    assert.deepEqual(restoredDoc.paint.imageDocuments,(await api(route)).paint.imageDocuments);
    assert.deepEqual(restoredDoc.paint.drawingPalette,['#dc6722']);
    console.log('PASS M-01 project colors in exported and reopened .arcd');
    const now=await api(route);
    await api(route+'/paint/commands',{revision:now.revision,operations:[
      op('resizeImage',{patch:{width:8192,height:4096}})
    ]});
    await page.reload();await cv.waitFor();
    if(!await map.isVisible())await ctl('画布导航器').click();
    await ctl('画布视图').click();await ctl('复位视图方向').click();await ctl('画布视图').click();
    await ctl('实际像素').click();
    await waitFor(async()=> Math.abs((await cv.boundingBox()).width-8192)<1);
    const wide=await map.boundingBox();
    assert.ok(Math.abs(wide.width/wide.height-2)<.02);
    const stage=await ed.locator('.document-image-stage').boundingBox();
    await waitFor(async()=>Math.abs(await box.evaluate(p=>p.getBBox().width)-stage.width/8192)<.0001);
    const [wx,wy]=await dragView(wide.width*.1);
    assert.ok(Math.abs(wx+819.2)<3&&Math.abs(wy)<2,[wx,wy].join());
    console.log('PASS 8192 × 4096 aspect and pan scale');
    assert.deepEqual(errors,[]);
  }catch(err){
    console.error(errors,await ed.locator('.document-status-bar').innerText({timeout:500}).catch(()=>''));await shot('drawing-panel-error');throw err;
  }finally{await page.close();}
}
