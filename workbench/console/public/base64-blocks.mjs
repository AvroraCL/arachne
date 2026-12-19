import {encodeBase64Block} from './uv-selection-geometry.mjs';
// Carry partial triples across views. Only the last block may have padding.
export function base64Blocks(){
  const blocks=[],buffer=new Uint8Array(3*65536);
  let used=0;
  function flush(){
    if(!used)return;
    const bytes=buffer.subarray(0,used);
    blocks.push(bytes.toBase64?bytes.toBase64():encodeBase64Block(bytes));
    used=0;
  }
  return {
    append(bytes){
      for(let i=0;i<bytes.length;){
        const n=Math.min(buffer.length-used,bytes.length-i);
        buffer.set(bytes.subarray(i,i+n),used);
        i+=n;used+=n;
        if(used===buffer.length)flush();
      }
    },
    finish(){flush();return blocks;}
  };
}
