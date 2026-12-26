import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {bundleWorkbench} from '../scripts/bundle-workbench.mjs';

test('desktop bundle includes every linked workbench stylesheet in page order',async t=>{
  const root=path.resolve(import.meta.dirname,'..');
  const stage=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-workbench-bundle-'));
  t.after(()=>fs.rm(stage,{recursive:true,force:true}));
  await fs.mkdir(path.join(stage,'public'));
  const read=(dir,name)=>fs.readFile(path.join(dir,'public',name),'utf8');
  const links=page=>[...page.matchAll(/<link rel="stylesheet" href="\/([^"]+)">/g)].map(hit=>hit[1]);
  const styles=links(await read(root,'paint.html'));
  assert.ok(styles.includes('drawing-board-space.css'));
  const result=await bundleWorkbench(root,stage);
  assert.equal(result.styles,styles.length);
  assert.deepEqual(links(await read(stage,'paint.html')),['workbench-start.css']);
  const sheets=await Promise.all(styles.map(file=>read(root,file)));
  assert.equal(await read(stage,'workbench-start.css'),sheets.join('\n'));
});
