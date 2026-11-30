import test from 'node:test';
import assert from 'node:assert/strict';
import {createImageStrokeQueue,strokeReceiptLimit,strokeTarget} from '../public/image-stroke-queue.mjs';

const target={id:'project',documentId:'doc',layerId:'layer',target:'pixels'};
const operation=ink=>({op:'image',action:'stroke',documentId:target.documentId,layerId:target.layerId,target:'pixels',stroke:{color:ink}});
const wait=()=>new Promise(resolve=>setImmediate(resolve));
const committed=(doc,origin)=>({...doc,revision:origin.revision+1,strokeSaveReceipts:[
  ...(doc.strokeSaveReceipts||[]),{id:origin.strokeRequestId,revision:origin.revision+1}
]});

test('drawing queues only its own revisions and previews buffered strokes without duplication',async()=>{
 let doc={id:target.id,revision:2};
 const promises=[],errors=[];
 const queue=createImageStrokeQueue({read:()=>doc,
   write:(edit,origin)=>new Promise(resolve=>promises.push({edit,origin,resolve})),
   onPreview(){},onStateChange(){},onError:error=>errors.push(error.message)});
 const [first,second,third]=['red','green','blue'].map(operation);
 const origin={...target,revision:2};
 queue.preview(first,origin);
 queue.submit(first,origin);
 queue.submit(second,origin);
 await wait();
 assert.equal(promises[0].origin.revision,2);
 assert.deepEqual(queue.operations(origin),[first,second]);
 doc=committed(doc,promises[0].origin);
 assert.deepEqual(queue.operations({...target,revision:3}),[second]);
 promises[0].resolve(doc);
 await wait();
 assert.equal(promises[1].origin.revision,3);
 queue.preview(third,{...target,revision:3});
 queue.submit(third,{...target,revision:3});
 const saved=queue.flush();
 // The next external update invalidates our lineage after the second write.
 const accepted=committed(doc,promises[1].origin);
 doc={...accepted,revision:5};
 assert.deepEqual(queue.operations({...target,revision:5}),[]);
 promises[1].resolve(accepted);
 assert.equal(await saved,false);
 assert.equal(promises.length,2);
 assert.match(errors[0],/修订已变化/);
 assert.equal(queue.size,1);
 assert.equal(queue.accepts({...target,revision:5}),false);
});

test('retry confirms a lost acknowledgement before writing the rest of the queue',async()=>{
 let doc={id:target.id,revision:2},server=doc;
 const saved=[],errors=[];
 const queue=createImageStrokeQueue({read:()=>doc,readLatest:async()=>doc=server,
   write:async(edit,origin)=>{
     saved.push(edit.stroke.color);
     server=committed(server,origin);
     if(saved.length===1)throw Error('response lost');
     return doc=server;
   },onPreview(){},onStateChange(){},onError:error=>errors.push(error.message)});
 queue.submit(operation('red'),{...target,revision:2});
 queue.submit(operation('green'),{...target,revision:2});
 assert.equal(await queue.flush(),false);
 assert.equal(queue.size,2);
 assert.deepEqual(errors,['response lost']);
 assert.equal(await queue.retry(),true);
 assert.deepEqual(saved,['red','green']);
 assert.equal(doc.revision,4);
 assert.equal(queue.size,0);
});

test('an uncommitted stroke waits for explicit rebasing when another edit advanced the project',async()=>{
 let doc={id:target.id,revision:2},server=doc,attempts=0;
 const queue=createImageStrokeQueue({read:()=>doc,readLatest:async()=>doc=server,
   write:async(_edit,origin)=>{
     attempts++;
     if(attempts===1)throw Error('offline');
     assert.equal(origin.revision,3);
     return doc=server=committed(server,origin);
   },onPreview(){},onStateChange(){},onError(){}});
 queue.submit(operation('red'),{...target,revision:2});
 assert.equal(await queue.flush(),false);
 server={...server,revision:3};
 assert.equal(await queue.retry(),false);
 assert.equal(queue.canRebase,true);
 assert.equal(attempts,1);
 assert.equal(await queue.retry({rebase:true}),true);
 assert.equal(doc.revision,4);
 assert.equal(queue.size,0);
});

test('material strokes survive a lost response but never rebase model-space points',async()=>{
 const surface={id:target.id,layerId:'material-layer',target:'mask',revision:7};
 const stroke=value=>({op:'stroke',id:surface.layerId,target:'mask',stroke:{stamps:[[0,0,0,0,0,1]],value}});
 const [one,two]=[0,1].map(stroke);
 assert.deepEqual(strokeTarget(one),['material','surface','material-layer','mask']);
 assert.equal(strokeTarget({...one,target:'pixels'}),null);
 let doc={id:surface.id,revision:7},server=doc,journal;
 const attempts=[];
 const options={domain:'material',read:()=>doc,readLatest:async()=>doc=server,
   write:async(edit,origin)=>{
     attempts.push(edit);
     server=committed(server,origin);
     if(attempts.length===1)throw new TypeError('response lost');
     return doc=server;
   },onPreview(){},onStateChange(){},onError(){},onDraftChange:(_id,draft)=>{journal=structuredClone(draft);}};
 const original=createImageStrokeQueue(options);
 original.submit(one,surface);original.submit(two,surface);
 assert.deepEqual(original.operations({id:surface.id,revision:7}),[one,two]);
 assert.equal(await original.flush(),false);
 const reopened=createImageStrokeQueue(options);
 assert.equal(reopened.restore(surface.id,journal),true);
 assert.equal(await reopened.retry(),true);
 assert.deepEqual(attempts,[one,two]);
 assert.equal(doc.revision,9);
 const conflicted=createImageStrokeQueue({...options,write:async()=>{throw Error('temporarily offline');}});
 conflicted.submit(one,{...surface,revision:9});assert.equal(await conflicted.flush(),false);
 server={...server,revision:10};
 assert.equal(await conflicted.retry({rebase:true}),false);
 assert.equal(conflicted.canRebase,false);
 assert.match(conflicted.failure.message,/无法确认表面仍一致/);
 assert.equal(conflicted.size,1);
});

test('a held write and a restored journal keep image layer and mask targets in order',async()=>{
 let doc={id:target.id,revision:2},journal,unblock;
 const held=new Promise(resolve=>{unblock=resolve;}),writes=[];
 const pixel=operation('red'),mask={...operation('black'),target:'mask'},other={...pixel,layerId:'upper'};
 const queueOptions={read:()=>doc,readLatest:async()=>doc,onPreview(){},onStateChange(){},onError(){}};
 const first=createImageStrokeQueue({...queueOptions,onDraftChange:(_,draft)=>{journal=structuredClone(draft);},
   write:async()=>{await held;throw Error('offline');}});
 const origin={...target,revision:2};
 first.submit(pixel,origin);
 assert.ok(first.accepts({...origin,target:'mask'}));assert.ok(!first.accepts({...origin,documentId:'elsewhere'}));
 first.submit(mask,{...origin,target:'mask'});first.submit(other,{...origin,layerId:'upper'});
 assert.deepEqual(first.operations(origin),[pixel,mask,other]);
 unblock();await first.flush();
 const restored=createImageStrokeQueue({...queueOptions,write:async(op,state)=>{writes.push(op);return doc=committed(doc,state);}});
 assert.ok(restored.restore(doc.id,journal));assert.ok(await restored.retry());assert.deepEqual(writes,[pixel,mask,other]);
});

test('reopening rejects ambiguous receipts while preserving the local stroke',async()=>{
 const requestId='abcd0000-0000-4000-8000-000000000001',entry={requestId,operation:operation('red'),attempted:true};
 const draft={target:[target.id,target.documentId,target.layerId,target.target],expected:2,pending:[entry]};
 let doc={id:target.id,revision:2,strokeSaveReceipts:[{id:requestId,revision:3}]};
 let writes=0;
 const queue=createImageStrokeQueue({read:()=>doc,readLatest:async()=>doc,
   write:async(_edit,origin)=>{writes++;return doc=committed(doc,origin);},onPreview(){},onStateChange(){},onError(){}});
 assert.equal(queue.restore(target.id,{...draft,pending:[entry,entry]}),false);
 assert.equal(queue.restore(target.id,draft),true);
 assert.equal(await queue.retry(),false);
 assert.match(queue.failure.message,/保存记录与预期修订不一致/);
 assert.equal(queue.size,1);
 doc={id:target.id,revision:draft.expected+strokeReceiptLimit+1};
 assert.equal(await queue.retry({rebase:true}),false);
 assert.equal(queue.canRebase,false);
 assert.equal(queue.size,1);
 assert.equal(writes,0);
 doc={...doc,revision:draft.expected+strokeReceiptLimit};
 assert.equal(await queue.retry({rebase:true}),true);
 assert.equal(writes,1);
 assert.equal(queue.size,0);
});
