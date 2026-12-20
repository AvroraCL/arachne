// node tests/workspace-appearance-integration.mjs --drawing-panels-m01
import assert from 'node:assert/strict';
import path from 'node:path';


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
  const bar=ed.locator('.document-tool-options');
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png')});
  const pick=async(label,value)=>{
    await ed.getByRole('button',{name:label,exact:true}).click();
    await page.getByRole('option',{name:value,exact:true}).click();
  };
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click();
    await cv.waitFor();
    await page.locator('[data-flow="image.select.bottom"]').click();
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
    assert.deepEqual(errors,[]);
  }catch(err){
    console.error(errors,await ed.locator('.document-status-bar').innerText({timeout:500}).catch(()=>''));await shot('drawing-panel-error');throw err;
  }finally{await page.close();}
}
