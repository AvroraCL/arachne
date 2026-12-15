import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createBlenderAdapter} from '../plugins/blender/index.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

const executable=process.env.ARACHNE_BLENDER_TEST_BIN;
const exportsToTest=[
  ['io_mesh_stl','export_mesh.stl','stl'],
  ['io_mesh_ply','export_mesh.ply','ply'],
  ['io_scene_obj','export_scene.obj','obj'],
  ['io_scene_fbx','export_scene.fbx','fbx'],
  ['io_scene_gltf2','export_scene.gltf','glb'],
  ['io_export_dxf','export.dxf','dxf'],
  ['io_anim_bvh','export_anim.bvh','bvh'],
  ['io_anim_nuke_chan','export.export_chan','chan'],
  ['io_shape_mdd','export_shape.mdd','mdd'],
  ['io_export_pc2','export_shape.pc2','pc2']
];

function animatedTriangle(){
  const doc={asset:{version:'2.0'},buffers:[{}],bufferViews:[],accessors:[],scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}]};
  const out=writer(doc,Buffer.alloc(0));
  const POSITION=out.attribute([0,0,0,1,0,0,0,1,0],'VEC3',5126);
  const input=out.attribute([0,1],'SCALAR',5126);
  const output=out.attribute([0,0,0,2,0,0],'VEC3',5126);
  Object.assign(doc.accessors[input],{min:[0],max:[1]});
  doc.meshes=[{primitives:[{attributes:{POSITION}}]}];
  doc.animations=[{samplers:[{input,output}],channels:[{sampler:0,target:{node:0,path:'translation'}}]}];
  return out.finish();
}

function verify(ext,bytes){
  const text=bytes.toString('utf8');
  if(ext==='stl'){
    assert.equal(bytes.readUInt32LE(80),12);
    assert.equal(bytes.length,84+12*50);
  }else if(ext==='ply'){
    assert.match(text,/element vertex [1-9]\d*/);
    assert.match(text,/element face 6/);
  }else if(ext==='obj'){
    assert.equal(text.match(/^v /gm)?.length,8);
    assert.equal(text.match(/^f /gm)?.length,6);
    assert.doesNotMatch(text,/mtllib|usemtl/);
  }else if(ext==='fbx'){
    assert.ok(text.startsWith('Kaydara FBX Binary'));
    assert.match(text,/Geometry/);
  }else if(ext==='glb')assert.equal(unpack(bytes).doc.meshes.length,1);
  else if(ext==='dxf')assert.match(text,/3DFACE/);
  else if(ext==='bvh'){
    assert.ok(text.startsWith('HIERARCHY'));
    assert.match(text,/Frames:\s*24/);
  }else if(ext==='chan'){
    const frames=text.trim().split(/\r?\n/).map(row=>row.trim().split(/\s+/).map(Number));
    assert.equal(frames.length,24);
    assert.ok(frames.at(-1)[1]>frames[0][1]);
  }else if(ext==='mdd'){
    assert.equal(bytes.readInt32BE(0),24);
    assert.equal(bytes.readInt32BE(4),3);
    assert.ok(bytes.readFloatBE(104+23*36)>bytes.readFloatBE(104));
  }else if(ext==='pc2'){
    assert.ok(text.startsWith('POINTCACHE2'));
    assert.equal(bytes.readInt32LE(16),3);
    assert.equal(bytes.readInt32LE(28),24);
    assert.ok(bytes.readFloatLE(32+23*36)>bytes.readFloatLE(32));
  }
}

test('official exporters produce only fixed files without external paths',{skip:!executable},async t=>{
  const dir=await fs.mkdtemp(path.join(process.env.ARACHNE_BLENDER_TEST_TMP||os.tmpdir(),'native-export-'));
  t.after(async()=>{if(process.env.ARACHNE_KEEP_TEST_DATA!=='1')await fs.rm(dir,{recursive:true,force:true,maxRetries:3});});
  const data=path.join(dir,'data'),motion=path.join(dir,'motion.glb');
  await fs.writeFile(motion,animatedTriangle());
  const adapter=createBlenderAdapter({executable,data,timeoutMs:45000});
  const list=await adapter.discover();
  t.diagnostic(dir);
  for(const [module,operator,ext] of exportsToTest){
    await t.test(module,async()=>{
      const entry=list.find(p=>p.module===module);
      assert.ok(entry);
      const {id,hash}=entry;
      const description=await adapter.describe(id,{hash});
      const spec=description.operators.find(item=>item.id===operator);
      assert.ok(spec?.supported,JSON.stringify(spec?.reason||description.message));
      assert.deepEqual(spec.params.properties,{});
      assert.ok(description.operators.filter(item=>item.id!==operator).every(item=>!item.supported));
      const output=path.join(dir,module);
      await fs.mkdir(output);
      const request={id,hash,operator,output,input:['mdd','pc2','chan'].includes(ext)?motion:null};
      for(const params of [{filepath:'elsewhere'},{batch_mode:'OBJECT'},{use_materials:true}])
        await assert.rejects(adapter.run({...request,params}),{status:400});
      const result=await adapter.run(request);
      const file='result.'+ext;
      const expected=new Set(['result.blend',file]);
      if(ext!=='bvh')expected.add('result.glb');
      assert.deepEqual(new Set(result.files),expected);
      assert.deepEqual(new Set(await fs.readdir(output)),expected);
      const bytes=await fs.readFile(path.join(output,file));
      t.diagnostic([module,file,bytes.length].join(' '));
      verify(ext,bytes);
    });
  }
  assert.deepEqual(await fs.readdir(data),[]);
});
