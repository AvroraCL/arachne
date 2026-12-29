import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const {revision,paint}=await read();
  async function edit(body){
    const result=await fetch(url+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!result.ok)throw Error(await result.text());
    return result.json();
  }
  // M-01 packs the port and starboard panels separately. Stack identical
  // UVs on the disposable copy to exercise a common shared-texture layout.
  const {layout}=await edit({preview:true,uvMaterial:'Porcelain',uvSet:0});
  const [left,right]=layout.filter(part=>/^Flank_[LR]$/.test(part.name));
  assert.deepEqual(left.corners,right.corners);
  await edit({operation:{type:'uvEdit',material:'Porcelain',keepPaint:false,
    changes:[{node:right.node,primitive:right.primitive,points:left.vertices.map(([u,v],i)=>[i,u,v])}]}});
  const at=piece=>paint.objectNames?.[piece.name]||piece.name;
  const centers=[];
  for(let i=0;i<left.corners.length;i+=3){
    const [a,b,c]=left.corners.slice(i,i+3).map(j=>left.vertices[j]);
    const area=Math.abs((a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0]));
    centers.push({area,u:(a[0]+b[0]+c[0])/3,v:(a[1]+b[1]+c[1])/3});
  }
  const {u,v}=centers.sort((a,b)=>b.area-a.area)[0];
  await a.load(project);
  await a.key('Home');
  const box=await a.editor.getByLabel('UV 画布').boundingBox(),x=box.x+u*box.width,y=box.y+v*box.height;
  const click=button=>page.mouse.click(x,y,{button});
  const center=()=>a.editor.locator('.uv-lines').evaluate(async(canvas,[x,y])=>{
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const r=canvas.getBoundingClientRect(),g=canvas.getContext('2d');
    return Array.from(g.getImageData((x-r.x)*canvas.width/r.width,(y-r.y)*canvas.height/r.height,1,1).data);
  },[x,y]);
  const selected=async part=>{
    const summary=await a.summary.textContent();
    console.log(summary);
    assert.ok(summary.endsWith(at(part)),at(part));
    assert.equal(await a.stage.getAttribute('data-uv-count'),'1');
  };
  for(const [key,mode] of [['4','岛'],['3','面']]){
    await a.key(key);await click('left');await selected(right);
    const single=key==='4'&&await center();
    await page.keyboard.down('Alt');await click('left');await page.keyboard.up('Alt');
    await selected(left);
    assert.ok((await a.stage.locator('.uv-notice').textContent()).includes('2 / 2'));
    await click('right');await selected(left);
    await page.getByRole('menuitem',{name:'切换重叠'+mode,exact:true}).click({timeout:4000});
    await selected(right);
    await click('right');
    await page.getByRole('menuitem',{name:'选择此处全部重叠'+mode,exact:true}).click({timeout:4000});
    assert.equal(await a.stage.getAttribute('data-uv-count'),'2');
    if(single){
      const double=await center();
      console.log('Stack fill',single,double);
      assert.equal(single[3],88);
      assert.deepEqual(double,single);
    }
  }
  assert.equal((await read()).revision,revision+1);
  const current=async()=>(await edit({preview:true,uvMaterial:'Porcelain',uvSet:0})).layout;
  const stacked=await current();
  await click('left');await page.keyboard.down('Alt');await click('left');await page.keyboard.up('Alt');
  await selected(left);
  await a.key('l');await selected(left);
  await a.key('ArrowRight');
  await until(async()=> (await read()).revision===revision+2&&
    (await a.summary.textContent()).endsWith(at(left)),'移动背面的岛');
  const moved=await current();
  for(const [i,part] of stacked.entries()){
    if(part.node===left.node)assert.notDeepEqual(moved[i].vertices,part.vertices);
    else assert.deepEqual(moved[i],part);
  }
  await a.key('Control+z');
  await until(async()=> (await read()).revision===revision+3,'单步撤销');
  assert.deepEqual(await current(),stacked);
  console.log('PASS M-01 stacked face → linked island → nudge → undo');
});
