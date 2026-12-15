import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {createBlenderAdapter} from '../plugins/blender/index.mjs';
import {unpack,rows} from '../mesh-glb.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

// Opt-in only. This exercises actual selected bundled add-ons, never arbitrary installed user add-ons.
const executable=process.env.ARACHNE_BLENDER_TEST_BIN;
const root=process.env.ARACHNE_BLENDER_TEST_TMP||os.tmpdir();
const digest=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');

test('native add-on execution and GLB round trip on Blender', {skip:!executable}, async t=>{
  const dir=await fs.mkdtemp(path.join(root,'native-integration-'));
  t.after(async()=>{if(process.env.ARACHNE_KEEP_TEST_DATA!=='1')await fs.rm(dir,{recursive:true,force:true,maxRetries:3});});
  const data=path.join(dir,'data'),users=path.join(dir,'users');
  for(const folder of [data,users])await fs.mkdir(folder);
  await fs.writeFile(path.join(users,'missing_dep.py'),[
    'bl_info = {"name":"Missing", "version":(1,0,0), "blender":(3,2,0)}',
    'import arachne_no_such_dependency'
  ].join('\n'));
  await fs.writeFile(path.join(users,'trusted_demo.py'),[
    'bl_info = {"name":"Trusted test", "version":(1,0,0), "blender":(3,2,0)}',
    'import bpy, importlib.util, pathlib, sys',
    'assert importlib.util.find_spec("missing_dep") is None',
    'assert bpy.app.background and "--disable-autoexec" in sys.argv and "--factory-startup" in sys.argv',
    'assert pathlib.Path(bpy.utils.user_resource("CONFIG")).is_relative_to(pathlib.Path.cwd())',
    'class Move(bpy.types.Operator):',
    '    bl_idname = "object.arachne_test_move"',
    '    bl_label = "Move"',
    '    height: bpy.props.FloatProperty(default=0.5, min=0.0, max=3.0)',
    '    def execute(self, context):',
    '        context.object.location.z += self.height',
    '        return {"FINISHED"}',
    'def register(): bpy.utils.register_class(Move)',
    'def unregister(): bpy.utils.unregister_class(Move)'
  ].join('\n'));
  await fs.writeFile(path.join(users,'ui_only.py'),[
    'bl_info = {"name":"UI only", "version":(1,0,0), "blender":(3,2,0)}',
    'import bpy',
    'assert bpy.app.background',
    'def register(): pass',
    'def unregister(): pass'
  ].join('\n'));
  const adapter=createBlenderAdapter({executable,data,userRoots:[users]});
  const start=performance.now(),catalog=await adapter.discover();
  t.diagnostic(JSON.stringify({dir,plugins:catalog.length,discoveryMs:Math.round(performance.now()-start)}));
  const byId=new Map(catalog.map(p=>[p.id,p]));
  const request=module=>{
    const id='blender.'+module;
    assert.ok(byId.has(id),id);
    return {id,hash:byId.get(id).hash};
  };
  const describe=async module=>{
    const {id,hash}=request(module);
    const info=await adapter.describe(id,{hash});
    t.diagnostic([module,info.status,info.operators.length,info.operators.filter(op=>op.supported).length,info.message].join(' '));
    return info;
  };
  const run=async(module,operator,params={},extra={})=>{
    const output=await fs.mkdtemp(path.join(dir,module+'-'));
    const progress=[];
    const result=await adapter.run({...request(module),operator,params,output,onProgress:step=>progress.push(step.progress),...extra});
    const {before,after,files,changed}=result;
    t.diagnostic(JSON.stringify({module,operator,before,after,files,changed}));
    assert.equal(changed,true);
    assert.deepEqual((await fs.readdir(output)).sort(),[...files].sort());
    assert.ok(progress.length>=2);
    assert.equal((await fs.readFile(path.join(output,'result.blend'))).toString('ascii',0,7),'BLENDER');
    if(files.includes('result.glb')){
      const glb=unpack(await fs.readFile(path.join(output,'result.glb')));
      assert.ok(glb.doc.meshes?.length);
      const positions=rows(glb,glb.doc.meshes[0].primitives[0].attributes.POSITION,'VEC3');
      assert.ok(positions.length>=3&&positions.flat().every(Number.isFinite));
      return {...result,file:path.join(output,'result.glb'),positions};
    }
    return result;
  };
  await t.test('LoopTools real circle operator modifies the original irregular ring',async()=>{
    const {id,hash}=request('mesh_looptools');
    const page=await adapter.source(id,{hash});
    assert.ok(['mesh_looptools.py','mesh_looptools/__init__.py'].includes(page.file));
    assert.match(page.source,/bl_info/);
    const info=await describe('mesh_looptools');
    const op=info.operators.find(op=>op.id==='mesh.looptools_circle');
    assert.equal(op.supported,true);
    assert.equal(op.params.properties.radius.type,'number');
    assert.deepEqual(op.params.properties.fit.enum,['best','inside']);
    const circle=await run('mesh_looptools',op.id,{custom_radius:true,radius:2});
    assert.equal(circle.before.vertices,circle.after.vertices);
    const center=circle.positions.reduce((acc,p)=>acc.map((x,i)=>x+p[i]/circle.positions.length),[0,0,0]);
    assert.ok(circle.positions.every(p=>Math.abs(Math.hypot(...p.map((x,i)=>x-center[i]))-2)<1e-4));
  });
  await t.test('Extra Objects, GLB reimport and Magic UV preserve the input file',async()=>{
    const star=await run('add_mesh_extra_objects','mesh.primitive_star_add',{points:7});
    assert.equal(star.before.vertices,0);
    assert.equal(star.after.vertices,7*4+2); // Two rings plus the top and bottom centres.
    const initial=await digest(star.file);
    const uv=await run('magic_uv','uv.muv_uvw_box_map',{size:2,assign_uvmap:true},{input:star.file});
    assert.ok(uv.after.uvLayers>0);
    assert.notEqual(await digest(uv.file),initial);
    assert.equal(await digest(star.file),initial);
    assert.ok(unpack(await fs.readFile(uv.file)).doc.meshes[0].primitives[0].attributes.TEXCOORD_0>=0);
  });
  await t.test('Rigify human metarig creates actual bones and a native project',async()=>{
    const result=await run('rigify','object.armature_human_metarig_add');
    assert.ok(result.after.bones>50);
    assert.equal(result.after.armatures,1);
    assert.deepEqual(result.files,['result.blend']);
    const generated=await run('rigify','pose.rigify_generate');
    assert.equal(generated.after.armatures,2);
    assert.ok(generated.after.bones>generated.before.bones);
  });
  await t.test('Node Wrangler changes node positions, with the mesh intact',async()=>{
    const result=await run('node_wrangler','node.nw_align_nodes',{margin:90});
    assert.equal(result.before.nodes,2);
    assert.equal(result.after.nodes,2);
    assert.equal(result.before.vertices,result.after.vertices);
    assert.notEqual(result.before.digest,result.after.digest);
  });
  await t.test('a workbench-native cube survives a Blender UV edit',{skip:!existsSync(paintToolsPath())},async()=>{
    const input=path.join(dir,'arachne.glb');
    await fs.writeFile(input,await primitiveGlb('cube'));
    const initial=await digest(input);
    const result=await run('magic_uv','uv.muv_uvw_box_map',{size:1.5},{input});
    assert.equal(result.before.faces,12);
    assert.equal(result.after.faces,12);
    assert.equal(initial,await digest(input));
    assert.ok(result.after.uvLayers);
  });
  await t.test('Bool Tool changes topology on two overlapping cubes',async()=>{
    const result=await run('object_boolean_tools','object.booltool_auto_difference');
    assert.equal(result.before.meshes,2);
    assert.equal(result.after.meshes,1);
    assert.ok(result.after.faces>6);
  });
  await t.test('a trusted user operator runs independently from an unselected sibling',async()=>{
    const info=await describe('user.missing_dep');
    assert.equal(info.status,'missing-dependency');
    await run('user.trusted_demo','object.arachne_test_move',{height:1.2});
  });
  await t.test('UI-only operator, foreign operator and invalid properties are refused',async()=>{
    assert.equal((await describe('user.ui_only')).status,'ui-only');
    if(byId.has('blender.mesh_f2'))assert.equal((await describe('mesh_f2')).status,'ui-only');
    const output=await fs.mkdtemp(path.join(dir,'negative-'));
    const base={...request('mesh_looptools'),operator:'mesh.looptools_circle',output};
    for(const invalid of [{operator:'mesh.primitive_cube_add'},{params:{influence:101}},{params:{fit:'invalid'}},{params:{missing:1}}]){
      await assert.rejects(adapter.run({...base,...invalid}),{status:400});
    }
    assert.deepEqual(await fs.readdir(output),[]);
  });
  await t.test('aborting and timing out running Blender leave no result or process scratch files',async()=>{
    const output=await fs.mkdtemp(path.join(dir,'cancel-'));
    const job={...request('mesh_looptools'),operator:'mesh.looptools_circle',output};
    const control=new AbortController();
    const abort=adapter.run({...job,signal:control.signal});
    setTimeout(()=>control.abort(),100);
    await assert.rejects(abort,{name:'AbortError'});
    const slow=createBlenderAdapter({data,executable,timeoutMs:1});
    await assert.rejects(slow.run(job),{status:504});
    assert.deepEqual(await fs.readdir(output),[]);
    assert.deepEqual(await fs.readdir(data),[]);
  });
});
