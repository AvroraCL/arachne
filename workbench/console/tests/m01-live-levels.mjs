// Real compositor on a disposable copy. Proxy levels sample the original
// atlas at the centre texel and flip Y when writing each packed PBR row.
import assert from 'node:assert/strict';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-live-levels-');
const doc=await openM01Fixture(tmp.path);
const {preparePaintGeometry}=await import('../project-model.mjs');
const {livePaintInput}=await import('../paint.mjs');
const {livePaint,stopLivePaint}=await import('../paint-live.mjs');
const {source,surfaceSources}=await preparePaintGeometry(doc);
const input=resolution=>({...livePaintInput(doc,{revision:doc.revision,resolution,format:'pbr8'}),source,surfaceSources});
async function request(side){
  const start=performance.now();
  const bytes=await livePaint(input(side));
  assert.equal(bytes.length,side*side*15);
  console.log('M-01 PBR',side,Math.round(performance.now()-start),'ms',bytes.length,'bytes');
  return bytes;
}
try{
  const full=await request(4096);
  for(const n of [1024,2048,512,256,1024]){
    const small=await request(n);
    const step=4096/n,center=step/2;
    for(let i=0;i<n*n;i++){
      const row=Math.floor(i/n)*step+step-1-center,column=i%n*step+center;
      const at=(row*4096+column)*15;
      for(let j=0;j<15;j++){
        if(full[at+j]!==small[i*15+j])assert.fail('mismatch at '+[n,i,j]);
      }
    }
  }
  console.log('PASS M-01 every proxy texel matches the corresponding 4K sample');
}finally{stopLivePaint();}
