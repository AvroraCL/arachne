// Exercise the installed command protocol against a real, isolated workbench.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {pythonExecutable} from './python-runtime.mjs';
import {capacity} from '../public/uv-selection-geometry.mjs';

export async function verifySlotCli({origin,data,panels,json,stop}){
  const file=name=>path.join(data,name);
  const model=JSON.parse(await panels.get('model').text());
  delete model.images;delete model.textures;delete model.buffers[0].uri;
  const binary=Buffer.from(await panels.get('attachment').arrayBuffer());
  execFileSync(pythonExecutable(),['-B','-c',`
from tests.glb_fixtures import append_texture,png_bytes,write_glb
from PIL import Image
import sys,json
doc=json.loads(sys.argv[1])
raw=bytearray(sys.stdin.buffer.read())
def tex(c,name):
    return append_texture(doc,raw,png_bytes(Image.new('RGB',(64,32),c)),name)
tex((42,72,192),'Blue')
tex((44,100,152),'ORM')
for i,m in enumerate(doc['materials']):
    m.update(normalTexture=tex((196+i*10,128,235),'Normal'),occlusionTexture={'index':1},
        emissiveTexture={'index':0},emissiveFactor=[.5,.5,.5])
write_glb(sys.argv[2],doc,raw)
Image.new('RGB',(24,16),(204,92,30)).save(sys.argv[3])
`,JSON.stringify(model),file('panels.glb'),file('label.png')],{input:binary});
  const res=await fetch(origin+'/api/projects/model-import?material=0&preserveTextures=1',{
    method:'POST',headers:{Origin:origin,'Content-Type':'model/gltf-binary'},body:await fs.readFile(file('panels.glb'))});
  const doc=await res.json();assert.equal(res.status,201,JSON.stringify(doc).slice(0,270));
  const exe=path.join(path.dirname(paintToolsExecutable()),process.platform==='win32'?'arachne.exe':'arachne');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(exe,['--project',doc.id,'--json',...args],
    {env:{...process.env,ARACHNE_DATA_DIR:data},cwd:data})).stdout);
  const read=()=>json('/api/projects/'+doc.id);
  const stack=d=>d.paint.textureSets.Latch.layers;
  const revision=doc.revision;
  assert.equal(doc.source.material,'Shell');
  assert.ok(doc.paint.layers[0]?.maps?.normal);
  const batch=[{name:'Band',rect:[.1,.1,.8,.2],color:'#FFBB00'},
    {name:'Label',text:'A12',fit:[.25,.3,.75,.65],font:'plexMono'}];
  await fs.writeFile(file('draw.json'),JSON.stringify(batch));
  const draw=(...opts)=>cli('draw','--slot','Latch','--from','draw.json',...opts);
  const proof=await draw('--preview','draft.png','--views','front','--tile','256');
  assert.equal(proof.committed,false);
  assert.deepEqual(await read(),doc);
  const applied=await draw('--confirm',proof.confirm);
  assert.equal(applied.revision,revision+1);
  const first=await read();
  assert.deepEqual(first.paint.layers,doc.paint.layers);
  assert.deepEqual(stack(first).map(l=>l.name),['源材质贴图','Band','Label']);
  assert.equal(stack(first)[2].text.content,'A12');
  for(const key of ['normal','ao','emission'])assert.ok(stack(first)[0].maps[key],key);
  await cli('project','undo');
  assert.deepEqual((await read()).paint.layers,doc.paint.layers);
  assert.equal((await read()).paint.textureSets?.Latch,undefined);
  await cli('project','redo');
  await cli('text','set','--slot','Latch','--layer-id',applied.drawn[1].id,'--text','A13');
  assert.equal(stack(await read())[2].text.content,'A13');
  await fs.writeFile(file('place.json'),JSON.stringify({x:.5,y:.73}));
  await cli('asset','import','--slot','Latch','--file','label.png','--placement-json','place.json');
  const decal=stack(await read()).at(-1);
  assert.equal(decal.kind,'decal');
  assert.equal(decal.scale,.25);
  const edit=(...opts)=>cli('material','layer','--slot','Latch','--layer-id',decal.id,...opts);
  await edit('--hide','--x','0.25','--scale','0.4');
  const moved=stack(await read()).at(-1);
  assert.deepEqual([moved.id,moved.visible,moved.x,moved.scale],[decal.id,false,.25,.4]);
  await edit('--show');
  assert.equal(stack(await read()).at(-1).visible,true);
  await assert.rejects(edit('--delete','--if-revision','0'));
  await edit('--delete');
  const placeInline=scale=>cli('asset','import','--slot','Latch','--file','label.png',
    '--placement-json',JSON.stringify({x:.5,y:.5,scale}));
  await assert.rejects(placeInline(0));
  await placeInline(1);
  const fullDecal=stack(await read()).at(-1);
  assert.deepEqual([fullDecal.space,fullDecal.x,fullDecal.y,fullDecal.scale],['uv',.5,.5,1]);
  await cli('material','layer','--slot','Latch','--layer-id',fullDecal.id,'--delete');
  const multi=name=>cli('asset','import','--slot','Shell','--slot',name,'--file','label.png',
    '--placement-json','{"x":0.5,"y":0.5,"scale":1}');
  const before=await read();
  await assert.rejects(multi('Missing'));
  await assert.rejects(multi('Shell'));
  assert.equal((await read()).revision,before.revision);
  const both=await multi('Latch');
  const after=await read();
  assert.equal(after.revision,before.revision+1);
  assert.ok(both.asset.id);
  for(const layer of [after.paint.layers.at(-1),stack(after).at(-1)])
    assert.deepEqual([layer.image,layer.scale],[both.asset.id,1]);
  await cli('project','undo');
  assert.deepEqual((await read()).paint,before.paint);
  assert.equal(stack(await read()).length,3);
  const pngSize=async name=>{
    const bytes=await fs.readFile(file(name));
    return [bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
  };
  const output=await cli('material','preview','--all-slots','--channel','all','--size','original','--output','maps');
  const row=output.slots.find(s=>s.slot==='Latch');
  assert.deepEqual(row.size,[64,32]);
  assert.deepEqual(await pngSize('maps/'+row.files.normal),row.size);
  execFileSync(pythonExecutable(),['-B','-c',`
from PIL import Image
import sys
image=Image.open(sys.argv[1])
assert image.getextrema()[0][1]>150,image.getextrema()
`,file('maps/'+row.files.normal)]);
  const preview=(size,name)=>cli('material','preview','--slot','Latch','--size',size,'--output',name);
  await preview('1024','one.png');assert.deepEqual(await pngSize('one.png'),[1024,1024]);
  await preview('2048x1024','wide.png');assert.deepEqual(await pngSize('wide.png'),[2048,1024]);
  assert.deepEqual((await read()).paint.layers,doc.paint.layers);
  const many=Array.from({length:125},(_,i)=>({...batch[0],name:'Band '+i}));
  await fs.writeFile(file('draw.json'),JSON.stringify(many));
  await draw();
  const full=await read();assert.equal(stack(full).length,128);
  const extra=()=>cli('material','fill','--slot','Latch','--layer','Overflow','--color','#112233');
  if(capacity.materialLayers>128){
    await extra();
    assert.equal(stack(await read()).length,129);
    await cli('project','undo');
  }else{
    await assert.rejects(extra());
    assert.equal((await read()).revision,full.revision);
  }
  await cli('project','undo');
  assert.equal(stack(await read()).length,3);
  // Two disjoint panels use a single source map. One triangle set is a
  // full repeat away, and both map to exactly the same texels.
  execFileSync(pythonExecutable(),['-B','-c',`
from tests.glb_fixtures import append_texture,png_bytes,write_glb
from PIL import Image
import sys,json,struct
doc=json.loads(sys.argv[1])
raw=bytearray(sys.stdin.buffer.read())
doc['materials']=doc['materials'][1:]
pbr=doc['materials'][0]['pbrMetallicRoughness']
pbr.pop('metallicRoughnessTexture')
pbr['baseColorTexture']=append_texture(doc,raw,png_bytes(Image.new('RGB',(32,32),(0,0,16))),'Blue')
for i,p in enumerate(doc['meshes'][0]['primitives']):
    p['material']=0
    doc['accessors'].append(dict(doc['accessors'][2],bufferView=len(doc['bufferViews'])))
    doc['bufferViews'].append(dict(buffer=0,byteOffset=len(raw),byteLength=32))
    u=1+i
    raw.extend(struct.pack('<8f',u,1,u+1,1,u+1,0,u,0))
    p['attributes']['TEXCOORD_0']=len(doc['accessors'])-1
write_glb(sys.argv[2],doc,raw)
Image.new('RGB',(32,32),(220,40,30)).save(sys.argv[3])
`,JSON.stringify(model),file('repeated.glb'),file('shared.png')],{input:binary});
  const repeated=await fetch(origin+'/api/projects/model-import?material=0&preserveTextures=1',{
    method:'POST',headers:{Origin:origin,'Content-Type':'model/gltf-binary'},body:await fs.readFile(file('repeated.glb'))});
  const fixture=await repeated.json();
  assert.equal(repeated.status,201,JSON.stringify(fixture).slice(0,280));
  const run=(...args)=>promisify(execFile)(exe,['--project',fixture.id,'--json',...args],
    {env:{...process.env,ARACHNE_DATA_DIR:data},cwd:data});
  await run('asset','import','--file','shared.png','--placement-json','{"x":0.5,"y":0.5,"scale":1}');
  await run('material','preview','--slot',fixture.source.material,'--size','512','--output','shared-result.png');
  execFileSync(pythonExecutable(),['-B','-c',`
from PIL import Image
import sys
rgb=Image.open(sys.argv[1]).convert('RGB')
for pt in [(51,60),(260,267),(470,31)]:
    r,g,b=rgb.getpixel(pt)
    assert r>185 and g<70 and b<60,(pt,r,g,b)
`,file('shared-result.png')]);
  console.log('PASS repeated GLB panels, full UV decal on shared texels');
  await stop();
  // Reproduce a pre-fix source layer on the isolated fixture only.
  const draft=file('projects/'+doc.id+'/project-draft.json');
  const offline=async()=>JSON.parse(await fs.readFile(draft,'utf8'));
  const old=await offline(),base=stack(old)[0];
  const channels=['normal','ao','emission'];
  const expected=structuredClone(stack(old));
  const normal=base.maps.normal;
  assert.notEqual(normal,old.paint.layers[0].maps.normal);
  const normalPath=path.join(path.dirname(draft),'assets',old.paint.assets[normal].file);
  await fs.rename(normalPath,file('original-normal.png'));
  delete old.paint.assets[normal];
  for(const k of channels){delete base.maps[k];delete base.channels[k];}
  await fs.writeFile(draft,JSON.stringify(old));
  const restore=()=>cli('material','layer','--slot','Latch','--layer-id',base.id,'--restore-maps');
  const repaired=await restore();
  assert.deepEqual(repaired.restoredChannels,channels);
  assert.deepEqual(stack(await offline()),expected);
  assert.deepEqual(await fs.readFile(normalPath),await fs.readFile(file('original-normal.png')));
  assert.equal((await restore()).revision,repaired.revision);
  await cli('project','undo');
  assert.deepEqual(stack(await offline()),stack(old));
  await cli('project','redo');
  await preview('2048','two.png');assert.deepEqual(await pngSize('two.png'),[2048,2048]);
  await cli('text','set','--slot','Latch','--text','B14','--font','plexMono');
  await cli('material','layer','--slot','Latch','--layer-id',applied.drawn[1].id,'--hide');
  console.log('PASS GLB secondary channels, proof/confirm, history, labels, decals, edits, original and rectangular previews, legacy map recovery, offline CLI');
}
