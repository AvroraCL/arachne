import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {openRenderInputs} from '../path-trace-inputs.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

test('render inputs stream the registered files and close with the render', {
  skip: existsSync(paintToolsPath()) ? false : 'requires the native workbench tool'
},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-render-inputs-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const model=path.join(directory,'模型.glb'),bytes=Buffer.from('model bytes');
  const texture=path.join(directory,'颜色.png'),pixels=Buffer.alloc(192*1024,173);
  await fs.writeFile(model,bytes);
  await fs.writeFile(texture,pixels);

  const input=await openRenderInputs({'/input/model.glb':model,'/input/color.png':texture});
  try{
    const read=async(name,options={})=>fetch(input.origin+name,{headers:input.headers,...options});
    const [mesh,paint]=await Promise.all([read('/input/model.glb'),read('/input/color.png')]);
    assert.equal(mesh.headers.get('content-type'),'model/gltf-binary');
    assert.equal(paint.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await mesh.arrayBuffer()),bytes);
    assert.deepEqual(Buffer.from(await paint.arrayBuffer()),pixels);
    assert.equal((await read('/input/model.glb',{headers:{}})).status,403);
    assert.equal((await read('/input/not-listed.png')).status,404);
    assert.equal((await read('/input/model.glb',{method:'POST'})).status,405);
  }finally{
    await input.close();
  }
  await assert.rejects(()=>fetch(input.origin+'/input/model.glb',{headers:input.headers}));
});
