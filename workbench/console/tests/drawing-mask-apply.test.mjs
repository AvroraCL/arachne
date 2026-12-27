import test from 'node:test';
import assert from 'node:assert/strict';
import {applyImageCombine,planImageCombine} from '../public/image-layer-combine.mjs';

const layer={id:'art',name:'丝印',kind:'pixel',visible:true,maskEnabled:true,maskBase:.68,opacity:.7,blend:'multiply'};
const plan=(source,action='applyMask',options={})=>planImageCombine([source],action,['art'],{
  persist:true,bakeInputs:true,newId:'result',...options
});

test('baking coverage leaves blend, gates, clipping and styles live and clears consumed resources',()=>{
  const group={id:'g',kind:'group',visible:true,name:'group',opacity:.9,blend:'normal'};
  const source={...layer,parentId:'g',styles:{shadow:{enabled:true}},blendIf:{backdrop:[0,60,200,255]},
    maskRaster:{asset:'mask',rect:[0,0,1,1]},maskFeather:4,maskStrokes:[],maskDensity:.9,maskLinked:false,
    strokes:[{}],raster:'old',selectionSources:['selection'],cloneSources:['clone'],brushSources:['brush']};
  const clip={...layer,parentId:'g',id:'trim',name:'丝印 副本',clipped:true};
  const layers=[group,source,clip];
  const p=planImageCombine(layers,'applyMaskCopy',['art'],{persist:true,bakeInputs:true,newId:'result'});
  const [raw]=p.render;
  assert.equal(raw.maskEnabled,true);assert.equal(raw.opacity,1);assert.equal(raw.blend,'normal');
  assert.equal(raw.styles,undefined);assert.equal(raw.blendIf,undefined);assert.equal(raw.parentId,undefined);
  assert.deepEqual(new Set(p.assets),new Set(['old','mask','selection','clone','brush']));
  const [g,saved,copy,sibling]=applyImageCombine(layers,p,'png');
  assert.equal(g,group);assert.equal(sibling,clip);assert.deepEqual(saved,{...source,visible:false});
  assert.deepEqual(copy,{...layer,id:'result',parentId:'g',name:'丝印 副本 2',
    styles:source.styles,blendIf:source.blendIf,raster:'png',maskEnabled:false,maskBase:1});
  assert.equal(source.visible,true);
});

test('mask application does not overwrite protected or live layers',()=>{
  for(const copy of ['applyMask','applyMaskCopy']){
    assert.throws(()=>plan({...layer,locked:true},copy),{status:423});
    assert.throws(()=>plan({...layer,alphaLocked:true},copy),{status:423});
    assert.throws(()=>plan({...layer,maskStrokes:[],maskEnabled:false},copy),/启用蒙版/);
    assert.throws(()=>plan({...layer,kind:'adjustment'},copy),/盖印/);
    assert.throws(()=>plan({...layer,kind:'group'},copy),/盖印/);
    assert.throws(()=>plan({...layer,writeChannel:'r'},copy),/单通道/);
  }
  const shape={...layer,kind:'shape',shape:{}};
  assert.throws(()=>plan(shape),/副本/);
  assert.equal(plan(shape,'applyMaskCopy').saved[1].placed,true);
  const image={...layer,kind:'image',asset:'png',x:.48,y:.5,scale:1,rotation:0,stretch:[1,1]};
  assert.throws(()=>plan({...image,renderLink:{jobId:'job'}}),/关联/);
  assert.throws(()=>plan(image,'applyMask',{sourceAssets:{png:{width:2048,height:2048}}}),/裁切/);
  assert.throws(()=>plan(layer,'applyMaskCopy',{newId:'art'}),/编号/);
});

test('8K pixel mask baking keeps its editable source and places the full grid',()=>{
  const options={image:{width:8192,height:256}};
  assert.throws(()=>plan(layer,'applyMask',options),/高分辨率/);
  const p=plan(layer,'applyMaskCopy',options);
  const [saved,copy]=applyImageCombine([layer],p,'png');
  assert.equal(p.maskGrid,8192);
  assert.equal(saved.visible,false);
  assert.equal(copy.kind,'image');assert.equal(copy.asset,'png');
  assert.deepEqual([copy.x,copy.y,copy.scale,copy.rotation,...copy.stretch],[.5,.5,1,0,1,1]);
});

test('high-resolution merges and stamps preserve a full-grid bitmap using the existing image type',()=>{
  const lower={...layer,id:'base',maskEnabled:false,blend:'normal',opacity:1};
  const layers=[lower,{...lower,id:'top'}];
  for(const [action,ids] of [['stampVisible',[]],['mergeDown',['top']],['mergeSelected',['base','top']]]){
    for(const height of [4096,4097,8192]){
      const p=planImageCombine(layers,action,ids,{image:{width:1024,height},persist:true,newId:'stamp'});
      const result=applyImageCombine(layers,p,'png').at(-1);
      if(height===4096){
        assert.equal(p.maskGrid,undefined);
        assert.equal(result.kind,'pixel');assert.equal(result.raster,'png');
      }else{
        assert.equal(p.maskGrid,8192);
        assert.equal(result.kind,'image');assert.equal(result.asset,'png');
        assert.deepEqual([result.x,result.y,result.scale,result.rotation,...result.stretch],[.5,.5,1,0,1,1]);
      }
    }
  }
  const styled={...lower,id:'art',raster:'old',alphaLocked:false,cloneSources:['old'],styles:{shadow:{enabled:true}}};
  const p=plan(styled,'rasterize',{image:{width:8192,height:2048}});
  const [result]=applyImageCombine([styled],p,'png');
  for(const key of ['raster','cloneSources','strokes','alphaLocked','styles'])assert.ok(!(key in result));
  assert.equal(result.kind,'image');assert.equal(result.asset,'png');
});
