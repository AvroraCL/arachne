// Restore the bundled sample by default. An explicit installed project is
// always copied before the first edit, including when used for a render test.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';

export async function openM01Fixture(directory,installed){
  const root=process.env.ARACHNE_DATA_DIR||path.resolve(import.meta.dirname,'../data');
  process.env.ARACHNE_DATA_DIR=directory;
  process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {read,DATA}=await import('../store.mjs');
  assert.equal(DATA,directory,'The project store was opened before test isolation');
  if(installed!==undefined){
    assert.match(installed,/^[a-zA-Z0-9_-]+$/);
    await fs.cp(path.join(root,'projects',installed),path.join(directory,'projects',installed),{recursive:true});
    return read(installed);
  }
  const {restorePaint}=await import('../paint.mjs');
  const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const {id}=await restorePaint(archive,directory);
  return read(id);
}
