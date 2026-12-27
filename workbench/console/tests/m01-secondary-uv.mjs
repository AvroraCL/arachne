// A material may have textures but no editable UV0 bitmaps. Keep its UV1
// lighting untouched across the first UV0 edit, source refresh and delivery.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';

await using tmp=await createTestRun('m01-secondary-uv-');
const sample=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {importModelProject,updateProjectGlb}=await import('../model-registration.mjs');
const {runPaintCommands,tileBasePreview}=await import('../paint.mjs');
const src=unpack(await fs.readFile(sample.source.reviewSource));
const {doc,bin}=src,model=writer(doc,bin),input=path.join(tmp.path,'dual.glb');
const scratch=()=>fs.mkdtemp(path.join(tmp.path,'import-'));
const slot=name=>doc.materials.findIndex(m=>m.name===name);
const signal=slot('Signal'),other=slot('Porcelain');
const png=await sharp(Buffer.from([12,34,55,87,93,75]),{raw:{width:2,height:1,channels:3}}).png().toBuffer();
const source=(doc.images??=[]).push({bufferView:model.append(png),mimeType:'image/png'})-1;
const index=(doc.textures??=[]).push({source})-1;
const ext='KHR_texture_transform',transform={offset:[.1,.2],scale:[.8,.7],rotation:.2,texCoord:1};
doc.extensionsUsed=[...new Set([...(doc.extensionsUsed??[]),ext])];
const ao={index,strength:.78,extensions:{[ext]:transform}};
const signalUV=[];
for(const mesh of doc.meshes)for(const part of mesh.primitives)if(part.material===signal){
  const uv=rows(src,part.attributes.TEXCOORD_0,'VEC2').flatMap(([u,v])=>[v,1-u]);
  part.attributes.TEXCOORD_1=model.attribute(uv,'VEC2',5126);
  signalUV.push(uv.map(Math.fround));
}
assert.ok(signalUV.length>0);
doc.materials[signal].occlusionTexture=ao;
doc.materials[other].pbrMetallicRoughness.baseColorTexture={index};
const open=async(primary='Graphite')=>{
  await fs.writeFile(input,model.finish());
  const project=await importModelProject(input,await scratch(),'glb',{
    name:'M-01 AO',material:slot(primary),preserveTextures:true
  });
  return read(project.id);
};
const edit=name=>({op:'textureSet',name,edit:{op:'add',kind:'fill',patch:{
  name:'UV0 test',values:{color:'#dc2030',metallic:.32,roughness:.71},channels:{color:true,metallic:false,roughness:false}
}}});
const project=await open();
{
  await using base=await tileBasePreview(project,{textureSet:'Signal',revision:project.revision});
  assert.deepEqual(base.assets,{});
  assert.deepEqual(base.view.paint.layers,[]);
  assert.deepEqual(read(project.id),project);
}
const edited=await runPaintCommands(project,{revision:project.revision,operations:[edit('Signal'),edit('Porcelain')]});
assert.equal(edited.paint.textureSets.Signal.layers.length,1);
assert.ok(edited.paint.textureSets.Porcelain.layers[0].maps.color);
travel(edited.id,edited.revision,'undo');
const undone=read(project.id);
assert.deepEqual(undone.paint.textureSets,project.paint.textureSets);
travel(project.id,undone.revision,'redo');
const redone=read(project.id);
assert.deepEqual(redone.paint.textureSets,edited.paint.textureSets);
transform.rotation=.31;
await fs.writeFile(input,model.finish());
const updated=await updateProjectGlb(redone,redone.revision,input,await scratch());
assert.deepEqual(updated.paint.textureSets,edited.paint.textureSets);
function verify(model){
  const {doc,bin}=model;
  const slot=doc.materials.findIndex(m=>m.name==='Signal');
  const info=doc.materials[slot].occlusionTexture;
  assert.deepEqual(info,{...ao,index:info.index});
  const view=doc.bufferViews[doc.images[doc.textures[info.index].source].bufferView];
  assert.ok(bin.subarray(view.byteOffset??0,(view.byteOffset??0)+view.byteLength).equals(png));
  const uvs=doc.meshes.flatMap(m=>m.primitives).filter(p=>p.material===slot)
    .map(p=>rows(model,p.attributes.TEXCOORD_1,'VEC2').flat());
  assert.deepEqual(uvs,signalUV);
}
const reopened=await reopenTransfer(updated,tmp.path,{keepOpen:true});
verify(unpack(await fs.readFile(reopened.source.reviewSource)));
const {submit,getJob,jobDir,stop,setBaseUrl}=await import('../jobs.mjs');
let previewUrls;
async function deliver(reopened){
  async function run(type,options){
    const job=submit(reopened.id,type,reopened.revision,crypto.randomUUID(),null,null,options);
    const deadline=Date.now()+180000;
    for(;;){
      const state=getJob(reopened.id,job.id);
      if(state.status==='completed')return state;
      assert.ok(state.status!=='failed'&&Date.now()<deadline,state.error??state.status);
      await delay(100);
    }
  }
  const preview=await run('paint-preview');
  if(process.argv.includes('--browser')&&reopened.source.material==='Signal'&&!previewUrls){
    previewUrls=[preview.colorUrl,...Object.values(preview.materialUrls??{})];
    setBaseUrl('http://127.0.0.1/');
    const frame=await run('paint-render',{settings:{width:320,height:240,samples:2,maxBounces:2}});
    assert.ok(frame.renderUrl);
    assert.ok(frame.paintReport.activeChannels.includes('color'));
  }
  const glb=await run('paint-glb-export',{previewId:preview.id,confirmed:true});
  return unpack(await fs.readFile(path.join(jobDir(reopened.id,glb.id),'model.glb')));
}
try{
  verify(await deliver(reopened));
  console.log('PASS M-01 UV1-only AO with KHR transform, mixed UV0 seed, undo, source refresh, reopen and GLB');

  delete doc.materials[signal].occlusionTexture;
  doc.materials[signal].pbrMetallicRoughness.baseColorTexture=ao;
  const blocked=await open();
  await assert.rejects(runPaintCommands(blocked,{revision:blocked.revision,operations:[edit('Signal')]}),/底色.*TEXCOORD_0/);
  assert.deepEqual(read(blocked.id),blocked);
  console.log('PASS UV1 base colour cannot silently become a constant on first edit');

  const signalMaterial=doc.materials[signal],pbr=signalMaterial.pbrMetallicRoughness;
  signalMaterial.alphaMode='BLEND';
  pbr.baseColorFactor[3]=.37;
  pbr.baseColorTexture={index,extensions:{[ext]:transform}};
  signalMaterial.normalTexture={index};
  signalMaterial.emissiveFactor=[.3,.6,.7];
  signalMaterial.emissiveTexture={index,extensions:{[ext]:transform}};
  const glow='KHR_materials_emissive_strength';
  signalMaterial.extensions={[glow]:{emissiveStrength:6}};
  doc.extensionsUsed.push(glow);
  const mixed=await open();
  const empty={op:'textureSet',name:'Signal',edit:{op:'add',kind:'paint',patch:{name:'Empty'}}};
  const hidden={op:'textureSet',name:'Signal',edit:{op:'add',kind:'fill',patch:{
    name:'New emission',visible:false,channels:{color:false,metallic:false,roughness:false,emission:true},
    values:{color:'#ff0000',metallic:0,roughness:.5,emission:'#00ff00'}
  }}};
  const prepared=await runPaintCommands(mixed,{revision:mixed.revision,operations:[empty,hidden]});
  const copy=await reopenTransfer(prepared,tmp.path,{keepOpen:true});
  const output=await deliver(copy);
  const found=output.doc.materials.find(m=>m.name==='Signal');
  assert.deepEqual(found.pbrMetallicRoughness,pbr);
  assert.equal(found.alphaMode,'BLEND');
  assert.ok(found.normalTexture);
  assert.deepEqual(found.emissiveFactor,signalMaterial.emissiveFactor);
  assert.deepEqual(found.emissiveTexture,signalMaterial.emissiveTexture);
  assert.deepEqual(found.extensions[glow],signalMaterial.extensions[glow]);
  const view=output.doc.bufferViews[output.doc.images[output.doc.textures[found.pbrMetallicRoughness.baseColorTexture.index].source].bufferView];
  assert.ok(output.bin.subarray(view.byteOffset??0,(view.byteOffset??0)+view.byteLength).equals(png));
  console.log('PASS mixed UV1 RGBA + UV0 normal: retained original factors, image bytes and sampler');

  const id=copy.paint.textureSets.Signal.layers.at(-1).id;
  const active=await runPaintCommands(copy,{revision:copy.revision,operations:[{
    op:'textureSet',name:'Signal',edit:{op:'update',id,patch:{visible:true}}
  }]});
  const overridden=(await deliver(active)).doc.materials.find(m=>m.name==='Signal');
  assert.deepEqual(overridden.emissiveFactor,[0,1,0]);
  assert.equal(overridden.emissiveTexture,undefined);
  assert.equal(overridden.extensions?.[glow],undefined);
  travel(copy.id,active.revision,'undo');
  assert.deepEqual(read(copy.id).paint.textureSets.Signal,copy.paint.textureSets.Signal);
  console.log('PASS hidden emission retains HDR source, visible UV0 override replaces it, undo restores stack');

  delete signalMaterial.emissiveTexture;
  delete signalMaterial.emissiveFactor;
  delete signalMaterial.extensions;
  delete signalMaterial.normalTexture;
  delete signalMaterial.alphaMode;
  delete pbr.baseColorTexture;
  pbr.baseColorFactor[3]=1;
  pbr.metallicRoughnessTexture={index,texCoord:1};
  const packed=await open();
  const tinted=await runPaintCommands(packed,{revision:packed.revision,operations:[edit('Signal')]});
  const tintedGlb=await deliver(tinted);
  const tintedPbr=tintedGlb.doc.materials.find(m=>m.name==='Signal').pbrMetallicRoughness;
  assert.deepEqual(tintedPbr.metallicRoughnessTexture,pbr.metallicRoughnessTexture);
  assert.equal(tintedPbr.metallicFactor,pbr.metallicFactor);
  assert.equal(tintedPbr.roughnessFactor,pbr.roughnessFactor);
  assert.notDeepEqual(tintedPbr.baseColorFactor,pbr.baseColorFactor);
  console.log('PASS UV1 packed metallic/roughness retained alongside UV0 recolour');
  delete pbr.metallicRoughnessTexture;
  pbr.baseColorTexture={index,extensions:{[ext]:{...transform,texCoord:0}}};
  const originalSampler={wrapS:33071,wrapT:33648,magFilter:9728,minFilter:9729};
  const sampler=(doc.samplers??=[]).push(originalSampler)-1;
  doc.textures[index].sampler=sampler;
  const normalSampler={wrapS:10497,wrapT:10497,magFilter:9729,minFilter:9987};
  const normalIndex=doc.textures.push({source,sampler:doc.samplers.push(normalSampler)-1})-1;
  signalMaterial.normalTexture={index:normalIndex,scale:.65};
  const original=await open('Signal');
  const otherEdit=await runPaintCommands(original,{revision:original.revision,operations:[edit('Graphite')]});
  const plain=await reopenTransfer(otherEdit,tmp.path,{keepOpen:true});
  const preserved=await deliver(plain);
  assert.deepEqual(preserved.doc.materials.find(m=>m.name==='Signal'),signalMaterial);
  assert.notDeepEqual(preserved.doc.materials.find(m=>m.name==='Graphite'),doc.materials[slot('Graphite')]);
  console.log('PASS untouched primary UV0 image, transform, factors and normal scale while repainting another slot');
  if(process.argv.includes('--browser')){
    await verifyBinding(plain,false,true);
    await verifyBinding(copy,false);
    await verifyBinding(tinted,true);
    console.log('PASS UV1 source channels across material workspace switches');
  }
  const latest=read(plain.id);
  const blended=await runPaintCommands(latest,{revision:latest.revision,operations:[
    {op:'update',id:latest.paint.layers[0].id,patch:{opacity:.59}}
  ]});
  const baked=(await deliver(blended)).doc;
  const material=baked.materials.find(m=>m.name==='Signal');
  for(const [map,original,expected] of [[material.pbrMetallicRoughness.baseColorTexture,index,originalSampler],
      [material.normalTexture,normalIndex,normalSampler]]){
    assert.notEqual(map.index,original);
    assert.equal(map.extensions?.[ext],undefined,'贴图变换已烘焙，不可再应用');
    assert.deepEqual(baked.samplers[baked.textures[map.index].sampler],expected);
  }
  if(process.argv.includes('--browser')){
    const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
    await withTransferBrowser(tmp.path,blended.id,async({page,until})=>{
      await page.evaluate(async()=>{
        const T=await import('three'),original=T.Material.prototype.onBeforeRender;
        T.Material.prototype.onBeforeRender=function(...args){
          if(this.userData?.sourceMaterial==='Signal'&&this.normalMap?.isDataTexture&&this.map?.isDataTexture){
            window.paintSamplers=[this.map,this.normalMap].map(m=>[m.wrapS,m.wrapT,m.magFilter,m.minFilter]);
          }
          return original.apply(this,args);
        };
      });
      await page.locator('[data-area-mode=material]:enabled').click();
      const actual=await until(()=>page.evaluate(()=>window.paintSamplers),'检查实际底色与法线采样器');
      const expected=await page.evaluate(async()=>{
        const T=await import('three');
        return [[T.ClampToEdgeWrapping,T.MirroredRepeatWrapping,T.NearestFilter,T.LinearFilter],
          [T.RepeatWrapping,T.RepeatWrapping,T.LinearFilter,T.LinearMipmapLinearFilter]];
      });
      assert.deepEqual(actual,expected);
    });
  }
  console.log('PASS UV0 repaint keeps clamp, mirror and filters without doubling texture transforms');

  // Even a white opacity layer cannot override vertex alpha. Verify both
  // sides of a multi-slot registration after baking and GLB compaction.
  pbr.baseColorTexture={index};
  signalMaterial.alphaMode='MASK';signalMaterial.alphaCutoff=.75;
  doc.materials[other].alphaMode='BLEND';
  const slots=new Set([signal,other]);
  for(const mesh of doc.meshes)for(const part of mesh.primitives)if(slots.has(part.material)){
    const count=doc.accessors[part.attributes.POSITION].count;
    part.attributes.COLOR_0=model.attribute(Array.from({length:count},(_,i)=>[1,1,1,i%2]).flat(),'VEC4',5126);
  }
  const base=await open('Signal');
  const white={op:'add',kind:'fill',patch:{name:'White alpha',
    values:{color:'#ffffff',metallic:0,roughness:.5,alpha:1},
    channels:{color:false,metallic:false,roughness:false,alpha:true}}};
  const painted=await runPaintCommands(base,{revision:base.revision,
    operations:[white,{op:'textureSet',name:'Porcelain',edit:white}]});
  const out=await deliver(painted);
  for(const slot of slots){
    const original=doc.materials[slot],id=out.doc.materials.findIndex(m=>m.name===original.name);
    assert.equal(out.doc.materials[id].alphaMode,original.alphaMode);
    assert.equal(out.doc.materials[id].alphaCutoff,original.alphaCutoff);
    const primitives=out.doc.meshes.flatMap(mesh=>mesh.primitives).filter(part=>part.material===id);
    assert.ok(primitives.length);
    for(const p of primitives){
      const colors=rows(out,p.attributes.COLOR_0,'VEC4');
      assert.ok(colors.every((v,i)=>v[3]===i%2));
    }
  }
  console.log('PASS white painted opacity retains MASK cutoff, BLEND and per-vertex alpha');

  // Deleting an imported RGBA layer must remove its cutout from the
  // resulting image too, including sources with KHR_texture_transform.
  const pixels=await sharp(Buffer.from([0,255,0,0,0,0,255,255]),
    {raw:{width:2,height:1,channels:4}}).png().toBuffer();
  const rgba=doc.textures.push({source:doc.images.push({
    bufferView:model.append(pixels),mimeType:'image/png'})-1})-1;
  pbr.baseColorTexture={index:rgba,extensions:{[ext]:{...transform,texCoord:0}}};
  doc.materials[other].pbrMetallicRoughness.baseColorTexture={index:rgba};
  const coverageSource=await open('Signal');
  const preparedPair=await runPaintCommands(coverageSource,{revision:coverageSource.revision,
    operations:[edit('Signal').edit,edit('Porcelain')]});
  const seed=preparedPair.paint.layers[0],secondSeed=preparedPair.paint.textureSets.Porcelain.layers[0];
  assert.ok(seed.maps.alpha&&secondSeed.maps.alpha);
  const removed=await runPaintCommands(preparedPair,{revision:preparedPair.revision,
    operations:[{op:'remove',id:seed.id},{op:'textureSet',name:'Porcelain',edit:{op:'remove',id:secondSeed.id}}]});
  const recolored=await deliver(removed);
  for(const slot of slots){
    const original=doc.materials[slot],found=recolored.doc.materials.find(m=>m.name===original.name);
    assert.equal(found.alphaMode,original.alphaMode);
    assert.equal(found.alphaCutoff,original.alphaCutoff);
    assert.equal(found.pbrMetallicRoughness.baseColorTexture,undefined,'stale alpha kept on '+original.name);
    assert.equal(found.pbrMetallicRoughness.baseColorFactor[3],1);
  }
  travel(removed.id,removed.revision,'undo');
  const restored=read(removed.id);
  assert.deepEqual(restored.paint.layers,preparedPair.paint.layers);
  assert.deepEqual(restored.paint.textureSets,preparedPair.paint.textureSets);
  console.log('PASS removed RGBA cutouts stay removed across both UV0 samplers, undo restores both');

}finally{await stop();}

// Observe the real Three materials on rendered mesh draws. Both the secondary
// stack proxy and the active live buffer must respect the source UV binding.
async function verifyBinding(project,packed,pristine=false){
  const pbr=doc.materials[signal].pbrMetallicRoughness;
  const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
  await withTransferBrowser(tmp.path,project.id,async({page,serverRead,serverBefore,until})=>{
    await page.evaluate(async()=>{
      const {Material}=await import('three'),original=Material.prototype.onBeforeRender;
      Material.prototype.onBeforeRender=function(...args){
        if(this.userData?.sourceMaterial==='Signal'&&this.isMeshStandardMaterial){
          window.lastSignal=args[4];
          window.lastBinding={
            color:this.map?.channel,metal:this.metalnessMap?.channel,rough:this.roughnessMap?.channel,
            matrix:this.map?.matrix.toArray(),emissionUv:this.emissiveMap?.channel,
            emission:this.emissive.toArray(),strength:this.emissiveIntensity,
            metalFactor:this.metalness,roughFactor:this.roughness,
            liveNormal:this.normalMap?.isDataTexture===true,liveColor:this.map?.isDataTexture===true
          };
        }
        return original.apply(this,args);
      };
    });
    await page.locator('[data-area-mode=material]:enabled').click();
    await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
    async function check(){
      const binding=await until(async()=>{
        const result=await page.evaluate(()=>window.lastBinding);
        return (pristine?result?.matrix:packed?result?.liveColor:result?.liveNormal)&&result;
      },'读取 M-01 着色器实际使用的材质和 UV 通道');
      if(packed){
        assert.equal(binding.metal,1);
        assert.equal(binding.rough,1);
      }else{
        assert.equal(binding.color,pristine?0:1);
        if(pristine){
          assert.equal(binding.liveColor,false);
          assert.equal(binding.liveNormal,false);
        }else{
          assert.equal(binding.emissionUv,1);
          assert.deepEqual(binding.emission,[.3,.6,.7]);
          assert.equal(binding.strength,6);
        }
        const {offset:[x,y],scale:[u,v],rotation}=transform;
        const c=Math.cos(rotation),s=Math.sin(rotation);
        assert.deepEqual(binding.matrix,[c*u,s*u,0,-s*v,c*v,0,x,y,1]);
      }
      assert.equal(binding.metalFactor,pbr.metallicFactor);
      assert.equal(binding.roughFactor,pbr.roughnessFactor);
      return binding;
    }
    const visible=await check();
    for(const name of pristine?['Graphite','Signal']:['Signal','Graphite','Signal']){
      const slot=page.locator('.texture-set-row[aria-label="'+name+'"]:visible');
      await slot.click();
      await until(async()=>await slot.getAttribute('aria-pressed')==='true','切换材质 '+name);
      await page.evaluate(()=>{window.lastBinding=null;});
      await page.locator('.editor-viewport[data-state=ready]:visible').first().hover();
      await page.mouse.wheel(0,45);
      await check();
    }
    if(!packed&&!pristine){
      await verifyTraceBinding(page);
      await verifyOcclusion(page);
      await verifyPageOpacity(page);
      await verifyPageHeight(page);
    }
    const studio=await page.evaluate(async doc=>{
      const answer=await fetch('/api/extensions',{method:'POST',headers:{'Content-Type':'application/json','X-Arachne-Panel':'extensions'},
        body:JSON.stringify({action:'enable',id:'photo-studio'})});
      if(!answer.ok)throw Error(await answer.text());
      const {createStudio}=await import('/chromove-studio-renderer.mjs');
      const session=await createStudio(doc,{finish:'paint',size:256},new AbortController().signal);
      const old=window.lastBinding,last=window.lastSignal;
      try{
        window.lastBinding=null;
        session.draw({pitch:20,yaw:40,light:60,lens:50,roll:0,distance:3,intensity:1,transparent:true},128);
        return window.lastBinding;
      }finally{session.dispose();window.lastBinding=old;window.lastSignal=last;}
    },serverBefore);
    assert.deepEqual(studio,visible,'摄影棚应保留工作台正在使用的原始 UV、增益和通道');
    assert.deepEqual(await serverRead(),serverBefore);
    if(pristine){
      const unused=await page.evaluate(urls=>performance.getEntriesByType('resource')
        .filter(e=>e.initiatorType==='img'&&urls.includes(new URL(e.name).pathname)).map(e=>e.name),previewUrls);
      assert.deepEqual(unused,[],'不重复加载已保留的主材质烘焙贴图');
      await page.locator('button.layer-visibility:visible').first().click();
      await until(async()=>(await serverRead()).paint.layers[0].visible===false,'隐藏主材质原图');
      await until(()=>page.evaluate(()=>window.lastBinding?.liveColor),'隐藏后显示编辑结果');
      await page.locator('.editor-viewport[data-state=ready]:visible').first().hover();
      await page.keyboard.press('Control+z');
      await until(async()=>(await serverRead()).paint.layers[0].visible===true,'撤销原图修改');
      await until(()=>page.evaluate(()=>window.lastBinding?.liveColor===false),'撤销后恢复原生采样器');
      await check();
      assert.deepEqual((await serverRead()).paint,serverBefore.paint);
      console.log('PASS primary layer editing, undo and 320 x 240 final render without duplicate baked texture loads');
    }
  });
}

// Diagnostic emission on the actual M-01 mesh in isolation. The UV0 sample
// must be red, the UV1 sample green, regardless of the lights in the project.
async function verifyTraceBinding(page){
  const result=await page.evaluate(async()=>{
    const T=await import('three');
    const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
    const {useRenderTextureAtlas}=await import('/render-texture-atlas.mjs');
    const {downloadGeometryPasses}=await import('/render-geometry-passes.mjs');
    const {renderBands}=await import('/render-bands.mjs');
    const renderer=new T.WebGLRenderer();
    renderer.setSize(40,40);
    const {engine}=await createPathTracingEngine(renderer);
    const atlas=useRenderTextureAtlas(engine,renderer,null,{shared:true,sequence:true});
    engine.renderToCanvas=false;engine.tiles.set(1,1);engine.textureSize.set(64,64);
    const {geometry:source,matrixWorld}=window.lastSignal;
    const geometry=source.clone().applyMatrix4(matrixWorld);
    const n=geometry.attributes.position.count;
    if(!source.attributes.uv1)throw Error('缺少 M-01 副 UV');
    geometry.setAttribute('uv',new T.Float32BufferAttribute(new Float32Array(n*2).fill(.25),2));
    geometry.setAttribute('uv1',new T.Float32BufferAttribute(new Float32Array(n*2).fill(.75),2));
    const tex=new T.DataTexture(new Uint8Array([255,0,0,255,0,255,0,255]),2,1);
    tex.channel=1;tex.wrapS=T.RepeatWrapping;tex.needsUpdate=true;
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,10);
    const material=new T.MeshStandardMaterial({color:0,map:tex,side:T.DoubleSide,emissive:0xffffff,emissiveMap:tex});
    const mesh=new T.Mesh(geometry,material);
    mesh.userData.passObject={index:0,name:'Signal'};
    geometry.center();geometry.computeBoundingSphere();
    mesh.scale.setScalar(.95/geometry.boundingSphere.radius);
    scene.add(mesh);
    camera.position.set(1,2,3);camera.lookAt(0,0,0);camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    const readings=[];
    try{
      for(const channel of [1,0,1,0,0,0,0]){
        // One texture source shared by UV0 emission and UV1 cutout: the
        // green sample must pass the mask and the red one must emit.
        if(readings.length===3){
          material.alphaMap=tex.clone();material.alphaMap.channel=1;material.alphaTest=.5;
        }
        // Same image, but U=1.25 is green for clamped and mirrored
        // cutouts, red for repeating ones. Never upload a second copy.
        if(readings.length>=4){
          material.alphaMap.channel=0;
          material.alphaMap.offset.x=1;
          material.alphaMap.wrapS=[T.ClampToEdgeWrapping,T.RepeatWrapping,T.MirroredRepeatWrapping][readings.length-4];
          material.alphaMap.needsUpdate=true;
        }
        tex.channel=channel;
        if(!readings.length)engine.setScene(scene,camera);
        else engine.updateMaterials();
        const start=performance.now();
        do{
          engine.renderSample();
          if(performance.now()-start>60000)throw Error('等待 M-01 光追超时');
          if(engine.isCompiling)await new Promise(r=>setTimeout(r,12));
        }while(engine.samples<1);
        const pixels=new Float32Array(40*40*4);
        renderer.readRenderTargetPixels(engine.target,0,0,40,40,pixels);
        let red=0,green=0;
        for(let i=0;i<pixels.length;i+=4){
          if(pixels[i]>.95&&pixels[i+1]<.05)red++;
          if(pixels[i+1]>.95&&pixels[i]<.05)green++;
        }
        const [band]=renderBands({width:40,height:40});
        await downloadGeometryPasses(renderer,engine,scene,camera,null,1,{...band,last:false});
        const ids=new Float32Array(await new Blob(band.state.geometry).arrayBuffer());
        let foreground=0;
        for(let y=0;y<40;y++)for(let x=0;x<40;x++)if(ids[((2*y+1)*40+x)*4]===1)foreground++;
        readings.push({red,green,foreground,layers:atlas.report().sources.length});
      }
    }finally{geometry.dispose();material.alphaMap?.dispose();material.dispose();tex.dispose();atlas.dispose();engine.dispose();renderer.dispose();}
    return readings;
  });
  console.log('M-01 trace UV1 / UV0 / UV1 / UV0+UV1 / clamp / repeat / mirror',JSON.stringify(result));
  const expected=['green','red','green','red','red','none','red'];
  assert.ok(result[0].foreground>5);
  for(const [i,{red,green,foreground,layers}] of result.entries()){
    assert.equal(foreground,expected[i]==='none'?0:result[0].foreground,'EXR object ID '+i);
    assert.equal(layers,1);
    assert.ok(expected[i]==='red'?red>5&&green===0:expected[i]==='green'?green>5&&red===0:red+green===0);
  }
}

async function verifyOcclusion(page){
  const result=await page.evaluate(async()=>{
    const T=await import('three');
    const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
    const {useRenderTextureAtlas}=await import('/render-texture-atlas.mjs');
    const renderer=new T.WebGLRenderer();
    renderer.setSize(40,40);
    const {engine}=await createPathTracingEngine(renderer);
    const atlas=useRenderTextureAtlas(engine,renderer,null,{shared:true,sequence:true});
    engine.renderToCanvas=false;engine.tiles.set(1,1);engine.textureSize.set(64,64);
    const {geometry:source,matrixWorld}=window.lastSignal;
    const geometry=source.clone().applyMatrix4(matrixWorld);
    const n=geometry.attributes.position.count;
    if(!source.attributes.uv1)throw Error('缺少 M-01 副 UV');
    geometry.setAttribute('uv',new T.Float32BufferAttribute(new Float32Array(n*2).fill(.25),2));
    geometry.setAttribute('uv1',new T.Float32BufferAttribute(new Float32Array(n*2).fill(.75),2));
    const tex=new T.DataTexture(new Uint8Array([255,0,0,255,0,255,0,255]),2,1);
    tex.channel=1;tex.wrapS=T.RepeatWrapping;tex.needsUpdate=true;
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,10);
    const material=new T.MeshStandardMaterial({color:0xffffff,side:T.DoubleSide,roughness:1,aoMap:tex});
    const env=new T.DataTexture(new Float32Array(16*8*4).fill(1),16,8,T.RGBAFormat,T.FloatType);
    env.mapping=T.EquirectangularReflectionMapping;
    env.needsUpdate=true;
    scene.environment=env;
    engine.stableNoise=true;
    const lamp=new T.DirectionalLight(0xffffff,3);
    lamp.position.set(1,2,3);
    const mesh=new T.Mesh(geometry,material);
    geometry.center();geometry.computeBoundingSphere();
    mesh.scale.setScalar(.95/geometry.boundingSphere.radius);
    scene.add(mesh);
    camera.position.set(1,2,3);camera.lookAt(0,0,0);camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    const readings=[];
    try{
      for(const [channel,intensity,offset,emit] of [[1,1,0,0],[0,1,0,0],[1,0,0,0],[1,.5,0,0],[0,1,.5,0],[1,1,0,1],[1,1,0,0],[0,1,0,0],[1,0,0,0],[1,1,0,0]]){
        tex.channel=channel;
        tex.offset.x=offset;
        material.aoMapIntensity=intensity;
        material.emissive.r=emit;
        if(readings.length===6){
          engine.bounces=1;
          scene.environment=null;
          scene.add(lamp);
          scene.updateMatrixWorld();
          engine.setScene(scene,camera);
        }else if(!readings.length)engine.setScene(scene,camera);
        else engine.updateMaterials();
        const start=performance.now();
        do{
          engine.renderSample();
          if(performance.now()-start>60000)throw Error('等待 M-01 光追超时');
          if(engine.isCompiling)await new Promise(r=>setTimeout(r,12));
        }while(engine.samples<2);
        const pixels=new Float32Array(40*40*4);
        renderer.readRenderTargetPixels(engine.target,0,0,40,40,pixels);
        let red=0,green=0;
        for(let i=0;i<pixels.length;i+=4){red+=pixels[i];green+=pixels[i+1];}
        readings.push({red,green,layers:atlas.report().sources.length});
      }
    }finally{geometry.dispose();env.dispose();material.dispose();tex.dispose();atlas.dispose();engine.dispose();renderer.dispose();}
    return readings;
  });
  // Stable noise after a scene reset. The first direct-only sample warms
  // up the new environment and light table. Compare subsequent frames.
  const [black,white,disabled,half,offset,emission,,direct,zero,full]=result;
  assert.ok(result.every(row=>row.layers===1));
  assert.ok(white.red>10&&black.red<.01&&offset.red<.01,'red AO on UV1 and transformed UV0');
  assert.ok(Math.abs(white.red-disabled.red)<.01&&Math.abs(half.red/white.red-.5)<.01);
  assert.ok(emission.red>10&&emission.green<.01,'AO must preserve self-emission');
  assert.ok(direct.red>10&&Math.abs(direct.red-full.red)<.01&&Math.abs(zero.red-full.red)<.01,'AO must preserve direct light');
  console.log('M-01 AO environment / direct',result.map(row=>row.red.toFixed(2)).join(' '));
}

// Read the same material through the raster cutout shader and live tracer.
// A page replaces the source opacity, not the mesh's vertex transparency.
async function verifyPageOpacity(page){
  const frames=await page.evaluate(async()=>{
    const T=await import('three');
    const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
    const {useRenderTextureAtlas}=await import('/render-texture-atlas.mjs');
    const {traceTileCache}=await import('/trace-tiles.mjs');
    const {pageBindings}=await import('/texture-page-bindings.mjs');
    const renderer=new T.WebGLRenderer(),target=new T.WebGLRenderTarget(40,40);
    renderer.setSize(40,40);
    const {engine}=await createPathTracingEngine(renderer);
    const atlas=useRenderTextureAtlas(engine,renderer,null,{shared:true,sequence:true});
    engine.renderToCanvas=false;engine.tiles.set(1,1);engine.textureSize.set(64,64);
    const {geometry:source,matrixWorld}=window.lastSignal;
    const geometry=source.clone().applyMatrix4(matrixWorld),n=geometry.attributes.position.count;
    geometry.setAttribute('uv',new T.Float32BufferAttribute(new Float32Array(n*2).fill(.25),2));
    geometry.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(n*4).fill(.5),4));
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,10);
    const sheet=new T.DataTexture(new Uint8Array([204,204,204,255]),1,1);
    const base=new T.DataTexture(new Uint8Array([255,255,255,128]),1,1);
    sheet.needsUpdate=base.needsUpdate=true;
    const mesh=new T.Mesh(geometry);
    geometry.center();geometry.computeBoundingSphere();
    mesh.scale.setScalar(.95/geometry.boundingSphere.radius);
    scene.add(mesh);
    camera.position.set(1,2,3);camera.lookAt(0,0,0);camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    const bind=pageBindings(),cache=traceTileCache(),readings=[];
    try{
      for(const [channel,tile,vertexColors,alphaTest,front,displayOpacity=1,opaque=false] of [
        ['alpha',1001,false,.7,false],['alpha',1001,false,.9,false],
        ['alpha',1001,true,.5,false],['alpha',1001,true,.3,true],
        ['alpha',1002,false,.2,false],['alpha',1002,false,.1,false],
        ['color',1001,false,.2,false],['color',1001,false,.1,false],
        ['alpha',1001,false,.3,false,.12],['alpha',1001,false,.09,false,.12],
        ['alpha',1002,false,.9,false,1,true],['alpha',1001,false,.9,false,1,true]
      ]){
        const mat=new T.MeshStandardMaterial({color:0,emissive:0xff0000,side:front?T.FrontSide:T.DoubleSide,
          map:base,opacity:.25,alphaTest,vertexColors});
        mat.onBeforeCompile=shader=>{
          shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>','gl_FragColor=vec4(1.,0.,0.,1.);return;');
        };
        const pages=[{number:tile,channel,index:0}];
        bind(mat,{pages,tiles:pages,cols:1,cell:1,atlas:sheet},'',displayOpacity,opaque);
        mesh.material=mat;
        renderer.setRenderTarget(target);renderer.render(scene,camera);
        const raster=new Uint8Array(40*40*4);
        renderer.readRenderTargetPixels(target,0,0,40,40,raster);
        renderer.setRenderTarget(null);
        mesh.material=cache.resolve(mat,geometry);
        engine.setScene(scene,camera);
        const start=performance.now();
        do{
          engine.renderSample();
          if(performance.now()-start>60000)throw Error('等待 M-01 透明瓦片光追超时');
          if(engine.isCompiling)await new Promise(r=>setTimeout(r,12));
        }while(engine.samples<1);
        const traced=new Float32Array(40*40*4);
        renderer.readRenderTargetPixels(engine.target,0,0,40,40,traced);
        const red=data=>data.reduce((total,v,i)=>total+Number(i%4===0&&v>.9),0);
        readings.push([red(raster),red(traced)]);
        mat.dispose();
      }
    }finally{
      cache.prune(true);geometry.dispose();target.dispose();sheet.dispose();base.dispose();
      atlas.dispose();engine.dispose();renderer.dispose();
    }
    return readings;
  });
  console.log('M-01 UDIM cutout raster / traced pixels',JSON.stringify(frames));
  const expected=[true,false,false,true,false,true,false,true,false,true,true,false];
  for(const [i,counts] of frames.entries())for(const c of counts)
    assert.ok(expected[i]?c>100:c===0,'UDIM cutout '+i+' '+counts);
}

// A linear height ramp tilts the surface like a known tangent-space normal.
// Compare in each renderer's own color space, using the original M-01 mesh.
async function verifyPageHeight(page){
  const result=await page.evaluate(async()=>{
    const T=await import('three');
    const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
    const {useRenderTextureAtlas}=await import('/render-texture-atlas.mjs');
    const renderer=new T.WebGLRenderer();
    renderer.setSize(40,40);
    const {engine}=await createPathTracingEngine(renderer);
    const atlas=useRenderTextureAtlas(engine,renderer,null,{shared:true,sequence:true});
    engine.renderToCanvas=false;engine.tiles.set(1,1);engine.textureSize.set(64,64);
    const {geometry:source,matrixWorld}=window.lastSignal;
    const geometry=source.clone().applyMatrix4(matrixWorld),n=geometry.attributes.position.count;
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,10);
    const {pageBindings}=await import('/texture-page-bindings.mjs');
    const uv=source.attributes.uv.clone();
    for(let i=0;i<n;i++)uv.setXY(i,uv.getX(i)*.10+.17,uv.getY(i)*.10+.17);
    geometry.setAttribute('uv',uv);
    const mesh=new T.Mesh(geometry,null);
    geometry.center();geometry.computeBoundingSphere();
    mesh.scale.setScalar(.95/geometry.boundingSphere.radius);
    scene.add(mesh);
    camera.position.set(1,2,3);camera.lookAt(0,0,0);camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    const {traceTileCache}=await import('/trace-tiles.mjs');
    const bind=pageBindings(),cache=traceTileCache(),edge=32;
    const heights=new Uint8Array(edge*edge*4);
    for(let i=0;i<edge**2;i++)heights.set([Math.max(0,Math.min(255,32*(i%edge-3))),0,0,255],i*4);
    const hill=new T.DataTexture(heights,edge,edge);
    hill.needsUpdate=true;
    const plain=new T.DataTexture(new Uint8Array([128,128,255,255]),1,1);
    // dH/du = 32 * 32 / 255, so multiplying by 0.05 yields a slope of 0.201.
    const slope=new T.DataTexture(new Uint8Array([103,128,253,255]),1,1);
    plain.needsUpdate=slope.needsUpdate=true;
    const light=new T.DirectionalLight(0xffffff,4);
    light.position.set(-2,3,1); scene.add(light);scene.updateMatrixWorld();
    const target=new T.WebGLRenderTarget(40,40);
    engine.stableNoise=true;
    engine.bounces=1;
    const frames=[];
    try{
      for(const [channel,tile,sheet] of [['normal',1001,plain],['normal',1001,slope],['height',1001,hill],['height',1002,hill],['normal',1001,plain]]){
        const mat=new T.MeshStandardMaterial({side:T.DoubleSide,roughness:1,normalMap:plain});
        const pages=[{number:tile,channel,index:0}];
        bind(mat,{pages,tiles:pages,cols:1,cell:sheet.image.width,atlas:sheet});
        mesh.material=mat;
        renderer.setRenderTarget(target);renderer.render(scene,camera);
        const raster=new Uint8Array(40*40*4);
        renderer.readRenderTargetPixels(target,0,0,40,40,raster);
        renderer.setRenderTarget(null);
        mesh.material=cache.resolve(mat,geometry);
        engine.setScene(scene,camera);
        const start=performance.now();
        do{
          engine.renderSample();
          if(performance.now()-start>60000)throw Error('等待 M-01 高度页光追超时');
          if(engine.isCompiling)await new Promise(r=>setTimeout(r,12));
        }while(engine.samples<2);
        const traced=new Float32Array(40*40*4);
        renderer.readRenderTargetPixels(engine.target,0,0,40,40,traced);
        frames.push([raster,traced]);
        mat.dispose();
      }
    }finally{
      target.dispose();hill.dispose();plain.dispose();slope.dispose();geometry.dispose();
      cache.prune(true);atlas.dispose();engine.dispose();renderer.dispose();
    }
    const diff=(a,b)=>frames[a].map((pixels,p)=>pixels.reduce((s,v,i)=>s+Math.abs(v-frames[b][p][i]),0));
    // The first frame warms up the tracer's light table.
    return {manual:diff(1,4),height:diff(2,4),fallback:diff(3,4),error:diff(1,2)};
  });
  console.log('M-01 height page',JSON.stringify(result));
  for(const i of [0,1]){
    assert.ok(result.manual[i]>1&&result.error[i]<result.manual[i]*.15,'local height should match tangent normal');
    assert.ok(result.fallback[i]<.001,'other tiles keep the shared normal');
  }
}
