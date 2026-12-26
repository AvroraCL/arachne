// Discrete native object-copy contract. No general mesh API or arbitrary key events.
const modelHash=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const objectIds=v=>Array.isArray(v)&&v.length>=1&&v.length<=4096&&
  v.every(n=>Number.isSafeInteger(n)&&n>=0&&n<10000)&&new Set(v).size===v.length;
export function validateDuplicate(value){
  if(!value||Object.keys(value).sort().join(',')!=='active,created,createdActive,draft,ids,model,offset,resultModel'||
     !modelHash(value.model)||!modelHash(value.draft)||!modelHash(value.resultModel)||
     !objectIds(value.ids)||!value.ids.includes(value.active)||!objectIds(value.created)||
     value.created.length!==value.ids.length||value.created.some(n=>value.ids.includes(n))||
     !value.created.includes(value.createdActive)||!Array.isArray(value.offset)||value.offset.length!==3||
     !value.offset.every(n=>Number.isFinite(n)&&n>=-1e8&&n<=1e8))
    throw Error('物体复制记录无效');
  return value;
}
