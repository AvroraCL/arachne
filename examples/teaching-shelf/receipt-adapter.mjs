// Presentation metadata follows a persisted native transaction; it never executes a model operation.
import assert from 'node:assert/strict';
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<2e-6;
const same=(a,b)=>a.length===b.length&&a.every((x,i)=>near(x,b[i]));
const fingerprint=/^[0-9a-f]{64}$/;
const normalizeKeys=keys=>keys.map(x=>String(x).toLowerCase()).join('').replaceAll(' ','');
const toGlTF=([x,y,z])=>[x,z,-y];
const toSize=([x,y,z])=>[x,z,y];
function matches(reference,actual){
 if(reference.length!==actual.length)return false;
 const unmatched=[...actual];
 for(const p of reference){const i=unmatched.findIndex(q=>same(toGlTF(p.center),q.center)&&same(toSize(p.size),q.size));if(i<0)return false;unmatched.splice(i,1)}
 return unmatched.length===0;
}
export function reconcile(trace,record) {
 try {
  assert.equal(record.pass,true);assert.equal(record.steps.length,trace.steps.length);
  const receipts=[];
  for(const [i,s] of trace.steps.entries()){
   const r=record.steps[i],b=r.before,a=r.after;
   assert.equal(a.revision,b.revision+1);if(i){assert.equal(b.revision,record.steps[i-1].after.revision);assert.equal(b.sha256,record.steps[i-1].after.sha256);}
   assert.equal(r.request.body.revision,b.revision);assert(r.responses?.some(x=>x.status>=200&&x.status<300&&x.revision===a.revision),'missing successful transaction response');assert(fingerprint.test(b.sha256)&&fingerprint.test(a.sha256));
   assert.equal(normalizeKeys(r.keys),normalizeKeys(s.keys));
   assert(matches(s.before,b.mesh));assert(matches(s.after,a.mesh));
   if(s.duplicate){
    const op=r.request.body.operation;assert.equal(op.type,'duplicateObjects');assert.equal(a.mesh.length,b.mesh.length+1);
    const source=b.mesh.find(q=>q.id===op.node);assert(source);
    for(const p of b.mesh){const q=a.mesh.find(q=>q.id===p.id);assert(q&&p.worldVertexSha===q.worldVertexSha)}
    const copy=a.mesh.find(q=>!b.mesh.some(p=>p.id===q.id));assert(copy&&same(copy.size,source.size));assert(same(copy.center.map((v,k)=>v-source.center[k]),toGlTF([0,0,s.value])));
   }
   receipts.push({label:r.label,before:b.revision,after:a.revision,keys:r.keys,origin:'native-keyboard + persisted readback',beforeSha:b.sha256,afterSha:a.sha256});
  }
  assert(matches(trace.final,record.final.mesh));assert.equal(record.final.revision,receipts.at(-1).after);assert.equal(record.final.sha256,receipts.at(-1).afterSha);
  return {verified:true,receipts};
 }catch(e){return {verified:false,reason:e.message,receipts:[]}}
}
