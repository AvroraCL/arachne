import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const original=await read();
  await a.load(project);
  const view=page.locator('.editor-area[data-editor=viewport]:visible .editor-viewport[data-state=ready]').first();
  const canvas=view.locator('canvas').first(),ready=page.getByRole('button',{name:'建模选择',exact:true});
  const keys=async(...list)=>{for(const key of list)await page.keyboard.press(key);};
  await canvas.hover();await canvas.focus();await keys('a','Tab');
  await until(()=>ready.isEnabled(),'进入编辑模式');
  await keys('1','a');
  await canvas.evaluate(async canvas=>{
    const {Mesh}=await import('three'),render=Mesh.prototype.onBeforeRender;
    let target,disposed=0;
    Mesh.prototype.onBeforeRender=function(renderer,...args){
      if(!target&&renderer.domElement===canvas&&Number.isInteger(this.userData.modelingMesh)&&
         this.userData.original?.geometry&&this.geometry!==this.userData.original.geometry){
        target=this;
        target.geometry.addEventListener('dispose',()=>disposed++);
      }
      return render.call(this,renderer,...args);
    };
    window.positionVersion=()=>target?.geometry.attributes.position.version;
    window.editSnapshot=async()=>{
      if(!target)return;
      const {geometry:g,userData:{original}}=target;
      const bytes=await crypto.subtle.digest('SHA-256',g.attributes.position.array);
      return {id:g.uuid,shared:g===original.geometry,positions:[...new Uint8Array(bytes)],disposed};
    };
  });
  let revision=original.revision;
  const edit=async(...input)=>{
    await canvas.focus();await keys(...input);revision++;
    await until(async()=>(await read()).revision===revision&&await ready.isEnabled(),'等待编辑记录');
    await until(()=>page.evaluate(()=>window.editSnapshot()),'等待网格绘制');
    return page.evaluate(()=>window.editSnapshot());
  };
  await keys('g','x','0','.','0','1');
  await until(()=>page.evaluate(()=>window.editSnapshot()),'等待数值预览');
  const version=await page.evaluate(()=>window.positionVersion());
  const guide=page.locator('.model-motion-guide .tether').first(),before=await guide.getAttribute('d');
  await canvas.hover({position:{x:120,y:110}});
  await until(async()=>await guide.getAttribute('d')!==before,'移动数值预览辅助线');
  assert.equal(await page.evaluate(()=>window.positionVersion()),version);
  const a1=await edit('Enter');
  const a2=await edit('g','y','0','.','0','1','Enter');
  assert.equal(a1.id,a2.id);assert.notDeepEqual(a1.positions,a2.positions);
  assert.deepEqual(await edit('Control+z'),a1);
  assert.deepEqual(await edit('Control+Shift+z'),a2);
  assert.deepEqual(await edit('Control+z'),a1);
  const reset=await edit('Control+z');
  assert.ok(reset.shared);assert.equal(reset.disposed,1);
  const replay=await edit('Control+Shift+z');
  assert.notEqual(replay.id,a1.id);assert.deepEqual(replay.positions,a1.positions);
  assert.equal(replay.shared,false);assert.equal(replay.disposed,1);
  console.log('PASS M-01 replays repeated vertex edits from source and releases the last private geometry');
});
