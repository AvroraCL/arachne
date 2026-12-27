// Save and restore through the production backup worker, on isolated copies.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

export async function reopenTransfer(updated,directory,{keepOpen=false}={}){
  const {read}=await import('../store.mjs');
  const {setBaseUrl,submit,getJob,jobDir,stop}=await import('../jobs.mjs');
  const {restorePaint,verifyPaint}=await import('../paint.mjs');
  const {setTimeout:delay}=await import('node:timers/promises');
  setBaseUrl('http://127.0.0.1/');
  try{
    const job=submit(updated.id,'paint-backup',updated.revision,crypto.randomUUID());
    const deadline=Date.now()+60000;
    for(;;){
      const state=getJob(updated.id,job.id);
      if(state.status==='completed')break;
      assert.ok(state.status!=='failed'&&Date.now()<deadline,state.error??state.status);
      await delay(100);
    }
    const archive=path.join(jobDir(updated.id,job.id),'backup','project.zip');
    const restored=await restorePaint(archive,await fs.mkdtemp(path.join(directory,'reopen-')));
    const next=read(restored.id);
    await verifyPaint(next);
    for(const key of ['layers','textureSets','uvTransfers','objectNames','materials','sourceMaterials',
      'assets','renderBookmarks','renderLighting','materialGraph','textureLayout','sceneCollections']){
      assert.deepEqual(next.paint[key],updated.paint[key],key);
    }
    assert.ok((await fs.readFile(next.source.reviewSource)).equals(await fs.readFile(updated.source.reviewSource)));
    return next;
  }finally{if(!keepOpen)await stop();}
}
