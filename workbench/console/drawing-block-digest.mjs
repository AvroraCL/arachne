import {createHash} from 'node:crypto';

// Draft, preview and HTTP copies may share only a digest for the exact
// immutable payload. Retire it with the snapshot, never by project/revision.
const digests=new WeakMap();

export function blockDigest(text,stroke,previous){
  if(typeof text!=='string')throw new TypeError('Expected compressed drawing data');
  let hit=digests.get(stroke);
  if(hit?.text===text)return hit.sha256;
  hit=digests.get(previous);
  if(hit?.text!==text)hit=Object.freeze({text,sha256:createHash('sha256').update(text).digest('hex')});
  digests.set(stroke,hit);
  return hit.sha256;
}

export function copyBlockDigest(source,copy){
  const hit=digests.get(source);
  if(hit&&hit.text===copy.strokeBlock)digests.set(copy,hit);
}
