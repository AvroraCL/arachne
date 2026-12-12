import assert from 'node:assert/strict';
import path from 'node:path';
import {unpack,loadPart} from '../mesh-glb.mjs';

export async function verifyMeshDeletion(browser,origin,post,until,cli,data){
  const created=await (await post('/api/projects',{name:'网格删除验收',workflowType:'pbr_paint',modelTemplate:'cube'})).json();
  const route='/api/projects/'+created.id,read=async()=>await (await fetch(origin+route)).json();
  const page=await browser.newPage({viewport:{width:1480,height:980}}),errors=[];
  page.on('response',r=>{if(r.status()>=500)errors.push(r.url());});
  page.on('pageerror',e=>errors.push(e.message));
  const area=page.locator('.editor-area[data-editor=viewport]').first(),view=area.locator('.editor-viewport[data-state=ready]');
  const canvas=view.locator('canvas').first(),list=page.getByLabel('场景物体列表',{exact:true});
  const rows=list.locator('[data-scene-object-id]'),msg=area.locator('.editor-message');
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  const count=async n=>{await canvas.waitFor();await until(async()=>await rows.count()===n,10000);};
  const change=async(action,path='mesh-edit')=>{
    const response=page.waitForResponse(r=>r.url().endsWith('/paint/'+path));
    await action();
    const r=await response,body=await r.json();assert.ok(r.ok(),JSON.stringify(body));
    await page.waitForFunction(()=>window.arachneNativeHost.status().state!=='saving');
    return body;
  };
  const geometry=async()=>{
    const {revision}=await read();
    return unpack(Buffer.from(await (await post(route+'/paint/model-glb',{revision})).arrayBuffer()));
  };
  const reopen=async name=>{
    const archive=path.join(data,name+'.arcd');
    cli('project','save','--project',created.id,'--output',archive);
    const {project,revision}=cli('project','open',archive);
    return unpack(Buffer.from(await (await post('/api/projects/'+project+'/paint/model-glb',{revision})).arrayBuffer()));
  };
  const add=async()=>{
    await canvas.press('Shift+a');await item('网格').click();
    const doc=await change(()=>item('立方体').click());
    await until(async()=>await view.getAttribute('data-active-object')===String(doc.meshSelection.node));
  };
  try{
    page.setDefaultTimeout(12000);
    await page.goto(origin+'/paint.html?project='+created.id);
    await page.locator('[data-area-mode=modeling]').click();await count(1);
    await canvas.click();await canvas.press('x');await item('删除所选物体').waitFor();
    await page.keyboard.press('Escape');assert.equal((await read()).revision,created.revision);
    await change(()=>canvas.press('Delete'));await count(0);
    assert.equal((await reopen('空场景')).doc.nodes.filter(n=>n.mesh!=null).length,0);
    await page.reload();await count(0);await add();await count(1);
    await change(()=>canvas.press('Control+z'),'undo');await count(0);
    await change(()=>canvas.press('Control+Shift+z'),'redo');await count(1);
    await add();await count(2);
    await rows.first().locator('.editor-object-label').click({button:'right'});
    await change(()=>item('删除所选物体').click());await count(1);
    await change(()=>canvas.press('Control+z'),'undo');await count(2);
    await rows.last().locator('.editor-object-label').click();
    await change(()=>page.keyboard.press('Delete'));await count(1);
    await change(()=>canvas.press('Control+z'),'undo');await count(2);
    await canvas.press('a');await until(async()=>JSON.parse(await view.getAttribute('data-object-selection')).length===2);
    await change(()=>canvas.press('Backspace'));await count(0);
    await add();await count(1);
    for(const [key,label,n] of [['1','点',3],['2','边',4],['3','面',5]]){
      await canvas.press('Tab');
      const select=area.getByRole('button',{name:'建模选择',exact:true});
      await select.waitFor();await until(()=>select.isEnabled());
      await canvas.press(key);
      await msg.filter({hasText:'已选 0 '+label}).waitFor();
      const box=await canvas.boundingBox();
      // Front corner, vertical edge, then the right-hand face of the fitted cube.
      const [x,y]=key==='1'?[.5,.422]:key==='2'?[.5,.61]:[.56,.61];
      await canvas.click({position:{x:box.width*x,y:box.height*y}});
      await msg.filter({hasText:'已选 1 '+label}).waitFor();
      if(key==='1')await change(()=>canvas.press('Delete'));
      else{
        if(key==='2')await canvas.press('x');
        else await canvas.click({button:'right'});
        await change(()=>item('删除所选'+label).click());
      }
      await msg.filter({hasText:/已选 0 [点边面]/}).waitFor();
      const file=await geometry(),node=file.doc.nodes.findIndex(n=>n.mesh!=null);
      assert.equal(loadPart(file,node).faces.size,n);
      if(key==='3'){
        assert.equal(loadPart(await reopen('删面'),node).faces.size,n);
        break;
      }
      await canvas.press('Tab');
      await change(()=>canvas.press('Control+z'),'undo');
      await page.reload();await count(1);await canvas.click();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS 网格多选删除、顶点边面删除、空场景再添加、撤销重做和工程重开');
  }catch(error){
    console.error('Deletion check',errors,await area.locator('.editor-viewport').getAttribute('data-state'),await msg.allTextContents(),await list.allTextContents());
    throw error;
  }finally{await page.close();}
}
