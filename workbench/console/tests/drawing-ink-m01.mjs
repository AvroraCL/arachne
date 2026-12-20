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
    const fileMenu=page.locator('.paint-menu').filter({has:page.locator('#create-paint-backup')}).locator('summary').first();
    await fileMenu.click();
    const downloading=page.waitForEvent('download',{timeout:60000});
    await page.locator('#create-paint-backup').click();
    const archive=path.join(data,'M01-drawing.arcd');
    await (await downloading).saveAs(archive);
    const restored=await importProjectFile(archive,origin);
    const restoredDoc=await api('/api/projects/'+restored);
    assert.deepEqual(restoredDoc.paint.imageDocuments,(await api(route)).paint.imageDocuments);
    assert.deepEqual(errors,[]);
  }catch(err){
    console.error(errors,await ed.locator('.document-status-bar').innerText({timeout:500}).catch(()=>''));await shot('drawing-ink-error');throw err;
  }finally{await page.close();}
}
