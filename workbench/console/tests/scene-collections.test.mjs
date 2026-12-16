import {test} from 'node:test';
import assert from 'node:assert/strict';
import {excludedObjectNames,unselectableObjectNames,holdoutObjectNames,objectEffectiveFlags,collectionEffectiveFlags} from '../public/scene-collections.mjs';

test('resolving a collection never enumerates its member table',()=>{
  const data={collections:[{id:'group',excluded:true}],get members(){throw Error('unexpected member scan')}};
  assert.equal(collectionEffectiveFlags(data,'group').excluded,true);
});

test('bulk restriction queries inherit flags and see subsequent changes',()=>{
  const members=Object.fromEntries(Array.from({length:262},(_,i)=>['mesh'+i,'child']));
  const data={collections:[{id:'parent',excluded:true,selectable:false,holdout:true},{id:'child',parentId:'parent'}],
    members,unselectable:['locked'],holdout:['mask']};
  assert.deepEqual(excludedObjectNames(data),new Set(Object.keys(members)));
  assert.deepEqual(unselectableObjectNames(data),new Set(['locked',...Object.keys(members)]));
  assert.deepEqual(holdoutObjectNames(data),new Set(['mask',...Object.keys(members)]));
  assert.equal(objectEffectiveFlags(data,'mesh0').inheritedUnselectable,true);
  data.collections[0].excluded=false;
  assert.equal(excludedObjectNames(data).size,0);
});
