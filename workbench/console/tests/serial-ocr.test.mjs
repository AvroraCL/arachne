import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initSync} from '../public/serial-ocr-loader.mjs';
import {crop,recognize} from '../public/serial-ocr-worker.mjs';

test('OCR rotates a vertical number, reverses light ink and limits crops',()=>{
  const side=2048;
  const gray=new Uint8Array(side**2);
  gray.fill(255,side*3,side*3+10);
  const {pixels,width,height}=crop(gray,[0,0,10/side,70/side],90);
  assert.deepEqual([width,height],[82,22]);
  assert.equal(pixels[0],255);
  assert.equal(pixels.filter(v=>!v).length,10);
  assert.throws(()=>crop(gray,[0,0,1,1],0));
  assert.throws(()=>crop(gray,[0,0,0,0],0));
});
test('bundled Rust OCR refuses invalid buffers and cannot guess without weights',async()=>{
  const module=await readFile(new URL('../public/serial-ocr.wasm',import.meta.url));
  const w=initSync({module});
  assert.equal(w.reserve(16777217),0);
  assert.equal(w.reserve(0),0);
  assert.equal(recognize(w,{pixels:new Uint8Array(1024),width:64,height:16}),'');
  assert.equal(w.initialize(),0);
});
