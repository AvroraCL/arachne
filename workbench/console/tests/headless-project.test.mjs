import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {test} from 'node:test';

test('opening paint archives and native tracing do not initialize browser rendering',async()=>{
  const graphics=new Set();
  const hook=registerHooks({resolve(name,context,next){
    if(name==='playwright-core'||name==='three')graphics.add(name);
    return next(name,context);
  }});
  try{
    const {restorePaint}=await import('../paint.mjs');
    const {renderNativeFrame}=await import('../native-trace.mjs');
    assert.equal(typeof restorePaint,'function');
    assert.equal(typeof renderNativeFrame,'function');
    assert.deepEqual([...graphics],[]);
  }finally{hook.deregister();}
});
