import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initSync} from '../public/serial-ocr-loader.mjs';
import {gunzipSync} from 'node:zlib';
import {crop,recognize,review} from '../public/serial-ocr-worker.mjs';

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

// Grayscale crops from the 2K M-01 Lens stress sheet (Liberation Mono Regular
// and Liberation Sans Bold). Model weights stay outside the repository.
test('OCR distinguishes clipped ink from missing ink and rechecks touching characters',
  {skip:!process.env.ARACHNE_OCR_MODEL},async()=>{
    const module=await readFile(new URL('../public/serial-ocr.wasm',import.meta.url));
    const w=initSync({module});
    const model=await readFile(process.env.ARACHNE_OCR_MODEL);
    const ptr=w.reserve(model.length);
    assert.ok(ptr);
    new Uint8Array(w.memory.buffer,ptr,model.length).set(model);
    assert.equal(w.initialize(),1);
    const image=async(name,width,height)=>{
      const pixels=gunzipSync(await readFile(new URL('./serial-ocr/'+name+'.gray.gz',import.meta.url)));
      assert.equal(pixels.length,width*height);
      return {width,height,pixels};
    };
    const clipped=await image('clipped',229,90);
    assert.deepEqual(review(w,clipped,'□-05'),{raw:'-05',text:'P-05',inferred:true});
    for(let y=0;y<clipped.height;y++){
      const start=y*clipped.width;
      clipped.pixels.fill(clipped.pixels[0],start,start+30);
    }
    assert.equal(review(w,clipped,'□-05').text,'-05');
    const tight=await image('tight',198,91);
    assert.deepEqual(review(w,tight),{raw:'AHZ',text:'AH7',rechecked:true});
  });
