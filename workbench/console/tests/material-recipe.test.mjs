import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {encoder as e} from '../public/texture-codec.mjs';
import {validateRecipe,recipeName,channelPlan} from '../public/texture-recipes.mjs';

const recipe={version:1,name:'车漆',pattern:'{set}_{name}.{udim}',mode:1,bands:['color.R','!roughness','metallic','0']};
test('recipe filenames are portable, channels are validated and overrides route separately',()=>{
  assert.equal(recipeName(validateRecipe(recipe),{set:'A/B',udim:1001}),'A_B_车漆.1001.png');
  for(const patch of [{version:2},{pattern:'../x'},{mode:7},{bands:['0','1','2','3']},{pattern:'{missing}'}])
    assert.throws(()=>validateRecipe({...recipe,...patch}));
  const {lanes,overrides}=channelPlan(recipe,{number:1001,color:'#808080'},512);
  assert.equal(lanes,0x0f03840f);
  assert.deepEqual([...overrides],[['color',1]]);
  assert.equal(channelPlan(recipe,{number:1001},8192).overrides.size,3);
});

test('RGBA data survives alpha zero, inversion, PNG overlays and DDS mip generation',async()=>{
  const side=512;
  const pixels=Buffer.alloc(side*side*4);
  for(let i=0;i<pixels.length;i+=4){pixels[i]=i/4%255;pixels[i+1]=55;pixels[i+2]=25;}
  const source=sharp(pixels,{raw:{width:side,height:side,channels:4}});
  const plain=await source.png().toBuffer(),adam7=await source.png({progressive:true}).toBuffer();
  assert.equal(adam7[28],1);
  for(const mode of [0,1,2,3,4]){
    const png=mode%2?adam7:plain;
    const ptr=e.recipe_begin(side,0x0f03840f);
    assert.ok(ptr);
    assert.equal(e.recipe_rows(1,32),0);
    assert.equal(e.recipe_finish(mode),0);
    const input=new Uint8Array(e.memory.buffer,ptr,32*side*15);
    for(let i=0;i<input.length;i+=15){input[i+3]=25;input[i+4]=200;}
    for(let i=0;i<side;i+=32)assert.equal(e.recipe_rows(i,32),1);
    const src=e.recipe_source(png.length);
    new Uint8Array(e.memory.buffer,src,png.length).set(png);
    assert.equal(e.recipe_overlay(1),1);
    const data=e.recipe_finish(mode);assert.ok(data);
    const file=Buffer.from(new Uint8Array(e.memory.buffer,data,e.recipe_len()));
    if(mode<3)assert.equal(Buffer.compare(await sharp(file).raw().toBuffer(),pixels),0);
    else{
      assert.equal(file.toString('ascii',0,4),'DDS ');
      assert.equal(file.readUInt32LE(28),10);
      if(mode===4)assert.equal(file.toString('ascii',84,88),'DXT5');
      else assert.deepEqual([...file.subarray(132,136)],[25,55,1,0]);
    }
  }
  assert.equal(e.recipe_begin(8191,0),0);
  assert.equal(e.recipe_begin(512,5),0);
});
