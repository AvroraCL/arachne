// Paint an actual pointer stroke across many independently positioned M-01
// UV islands. Check the saved PNGs, one-step undo/redo and base bake count.
import {withUVBrowser} from './m01-uv-browser.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

function spread(parts,tiles){
  let island=0;
  return parts.map(({node,primitive,corners,vertices})=>{
    const parent=vertices.map((_,i)=>i);
    function root(i){
      while(i!==parent[i]){parent[i]=parent[parent[i]];i=parent[i];}
      return i;
    }
    for(let i=0;i<corners.length;i+=3){
      const r=root(corners[i]);
      for(let j=1;j<3;j++)parent[root(corners[i+j])]=r;
    }
    const ids=new Map();
    const points=vertices.map(([u,v],i)=>{
      const r=root(i);
      if(!ids.has(r))ids.set(r,island++%tiles);
      const n=ids.get(r);
      return [i,u+n%10,v-Math.floor(n/10)];
    });
    return {node,primitive,points};
  });
}

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project;
  const doc=async()=> (await fetch(url)).json();
  const post=async(route,data)=>{
    const revision=(await doc()).revision;
    const r=await fetch(url+'/paint/'+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision,...data})});
    if(!r.ok)throw Error((await r.text()).slice(0,250));
    return r.json();
  };
  const material=(await doc()).source.material;
  const parts=(await post('mesh-edit',{preview:true,uvMaterial:material,uvSet:0})).layout;
  const changes=spread(parts,48);
  await post('commands',{operations:[{op:'textureLayout',layout:{[material]:{size:512,tiles:[]}}}]});
  await post('mesh-edit',{operation:{type:'uvEdit',material,udim:true,changes}});
  const start=await doc();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  const flow=key=>page.locator('[data-flow="'+key+'"]:visible').first();
  await flow('texture.expand').click();
  await flow('texture.diameter').fill('428');
  await flow('texture.diameter').blur();
  await page.locator('.texture-pages [data-surface]:visible').first().click();
  await page.locator('#workspace[data-texture-brush]').waitFor();
  let reads=0,inputs=0;
  page.on('request',r=>{
    if(r.url()===url+'/paint/live'&&r.postDataJSON().tileBase)reads++;
    const data=r.headers()['x-udim-edits'];
    if(data)inputs=new Set(JSON.parse(data).map(e=>e.source)).size;
  });
  const area=await flow('viewport.brush').boundingBox();
  const at=(u,v)=>page.mouse.move(area.x+u*area.width,area.y+v*area.height);
  const write=page.waitForResponse(r=>r.url().startsWith(url+'/paint/material-maps?'),{timeout:60000});
  await at(.29,.43);await page.mouse.down();
  for(const x of [.36,.43,.52,.61,.7])await at(x,.46);
  const t=performance.now();
  await page.mouse.up();
  const result=await write,ms=Math.round(performance.now()-t);
  if(!result.ok())throw Error((await result.text()).slice(0,250));
  const saved=await doc(),savedTiles=saved.paint.textureLayout[material].tiles.filter(x=>x.layers?.length);
  const hash=createHash('sha256');
  for(const tile of savedTiles){
    const stamp=await fetch(url+'/paint/assets/'+tile.asset);
    assert.ok(stamp.ok);
    hash.update(String(tile.number)).update(Buffer.from(await stamp.arrayBuffer()));
    assert.equal(tile.layers.length,1);
  }
  console.log('M-01 UDIM stroke',{tiles:savedTiles.length,ms,reads,inputs,hash:hash.digest('hex')});
  assert.equal(reads,1);
  assert.equal(inputs,1);
  assert.equal(new Set(savedTiles.map(t=>t.layers[0].source)).size,1);
  assert.ok(new Set(savedTiles.map(t=>t.asset)).size>16);
  assert.equal(saved.revision,start.revision+1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await until(async()=>(await doc()).revision===saved.revision+1,'undo');
  assert.deepEqual((await doc()).paint.textureLayout,start.paint.textureLayout);
  await page.keyboard.press('Control+Shift+z');
  await until(async()=>(await doc()).revision===saved.revision+2,'redo');
  assert.deepEqual((await doc()).paint.textureLayout,saved.paint.textureLayout);
  assert.ok(savedTiles.length>16);
});
