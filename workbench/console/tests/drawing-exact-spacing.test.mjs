import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lockedAlignment,spacingCopies,spacingPlan} from '../public/image-spacing.mjs';
import {planArrangement} from '../public/uv-selection-geometry.mjs';
import {imageLayerDefaults,imageDocumentOperation} from '../public/image-documents.mjs';
import {imageLayoutTargets} from '../public/image-layout.mjs';

const image={width:8192,height:1024,frame:[1024,512,2048,1536]};
const items=[
  {id:'right',bounds:[.625,.25,.75,.375]},
  {id:'left',bounds:[.125,0,.375,.125]},
  {id:'middle',bounds:[.4375,.1875,.5,.21875]}
];
const moved=(items,t)=>items.map(({id,bounds})=>{
  const delta=t.find(x=>x.layerIds.includes(id))?.offset??[0,0];
  return bounds.map((n,i)=>n+delta[i%2]);
});
test('fixed gaps use output pixels, account for crops, and hold either endpoint or the active root',()=>{
  for(const [anchor,fixed] of [['first',1],['last',0],[{layer:'middle'},2]]){
    const [r,l,m]=moved(items,spacingPlan(image,items,'X',8.5,anchor));
    assert.deepEqual([r,l,m][fixed],items[fixed].bounds);
    assert.equal((m[0]-l[2])*16384,8.5);
    assert.equal((r[0]-m[2])*16384,8.5);
    const [bottom,top,center]=moved(items,spacingPlan(image,items,'Y',-6,anchor));
    assert.deepEqual([bottom,top,center][fixed],items[fixed].bounds);
    assert.equal((bottom[1]-center[3])*4096*1024/1536,-6);
    assert.equal((center[1]-top[3])*4096*1024/1536,-6);
  }
  assert.equal(spacingPlan(image,items.slice(1),'X',0,'first').length,1);
  assert.deepEqual(spacingPlan(image,items.slice(1),'X',1024,'first'),[]);
  assert.throws(()=>spacingPlan(image,items,'X',20,{layer:'stale'}),/不存在/);
  assert.throws(()=>spacingPlan(image,items,'Y',1e8,'last'),/超出范围/);
  assert.throws(()=>spacingPlan(image,items,'Y',NaN,'last'));
  assert.throws(()=>spacingPlan(image,items.slice(1,2),'X',8,'first'));
});
test('layout cannot move a locked descendant, a single locked branch can serve as the distance reference',()=>{
  const layers=[{id:'left',kind:'group'},{id:'child',kind:'pixel',parentId:'left',positionLocked:true},
    {id:'middle',kind:'shape'},{id:'right',kind:'image'}];
  const ids=layers.map(l=>l.id);
  assert.throws(()=>imageLayoutTargets(layers,ids),/锁定/);
  const pinned=lockedAlignment(layers,ids);
  assert.equal(pinned.fixed.id,'left');
  assert.equal(pinned.roots.length,3);
  const edits=spacingPlan(image,items,'X',6,{layer:pinned.fixed.id});
  assert.deepEqual(edits.map(e=>e.layerIds),[['right'],['middle']]);
  layers[2].locked=true;
  assert.equal(lockedAlignment(layers,ids),undefined);
  layers[2].locked=false;
  layers[0].locked=true;
  assert.equal(lockedAlignment(layers,['child','right']).fixed.id,'child');
});
test('duplicate only moving roots, keep independent copy IDs and preserve group hierarchy',()=>{
  const pixel=(id,props={})=>({id,name:id,kind:'pixel',...imageLayerDefaults,...props});
  const layers=[pixel('left'),pixel('middle',{kind:'group',blend:'passThrough'}),
    pixel('child',{parentId:'middle'}),pixel('right')];
  const paint={layers:[],assets:{},imageDocuments:{doc:{name:'排版',width:4096,height:4096,colorSpace:'srgb',layers}}};
  const edits=spacingPlan(image,items,'X',0,'first');
  const copy=spacingCopies(layers,{documentId:'doc',layerId:'middle'},edits);
  assert.equal(copy.layerId,copy.layerIds[0]);
  assert.equal(copy.operations.length,2);
  for(const operation of copy.operations)imageDocumentOperation(paint,operation,{requireUnlocked(){}});
  const result=paint.imageDocuments.doc.layers;
  assert.equal(result.length,7);
  assert.deepEqual(result.filter(l=>layers.some(src=>src.id===l.id)),layers);
  const child=result.find(l=>l.parentId===copy.layerId);
  assert.deepEqual(child.strokes.at(-1).transformUV.offset,edits.find(e=>e.layerIds[0]==='middle').offset);
});
test('shared spacing preserves the existing UV and model snap semantics',()=>{
  const bounds=[[8,12],[0,2],[4,5]];
  assert.deepEqual(planArrangement({bounds,action:'fixed',gap:2,anchor:2}).moves,[-1,0,0]);
  assert.deepEqual(planArrangement({bounds,action:'space'}).moves,[0,0,.5]);
  assert.deepEqual(planArrangement({bounds,action:'centers',step:1}).moves,[0,0,1]);
});
