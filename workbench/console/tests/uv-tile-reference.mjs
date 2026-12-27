// Run a fresh history-free projection from the initial model directly to
// the actual final geometry. Avoid assuming that two packs are identical.
import assert from 'node:assert/strict';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {uvCorrespondence} from '../mesh-uv.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';

export async function referenceTile({directory,root,origin,target,assets,tile,side,margin}){
  const stage=await fs.mkdtemp(path.join(directory,'reference-'));
  const file=path.join(stage,'reference.json');
  const coords=uvCorrespondence(origin.map((p,i)=>{
    const dest=target[i];
    assert.equal(dest.corners.length,p.corners.length);
    return {offsets:p.corners.map((v,j)=>[j,...p.vertices[v],...dest.vertices[dest.corners[j]]])};
  }));
  await fs.writeFile(file,JSON.stringify({...coords,assets,tile,side,margin,root}));
  const {stdout}=await promisify(execFile)(paintToolsExecutable(),['prepare-uv-tile',file,'--owned']);
  const result=JSON.parse(stdout);
  assert.equal(result.length,assets.length);
  return result.map(({id})=>({id,file:path.join(stage,'prepared','paint-'+id+'.png')}));
}
