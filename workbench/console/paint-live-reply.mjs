import {createPreviewReplyDecoder,previewFrameLimit} from './project-transaction.mjs';

export const previewReplyLimit=previewFrameLimit();

// Rust scans the wire and supplies copy ranges. Keep pixel bodies in Node's
// pipe buffers, with a single allocation only when a body spans chunks.
export function readPreviewReplies(reply,{matchRequests=false}={}){
  const decoder=createPreviewReplyDecoder(matchRequests);
  let body=null;
  function read(chunk){
    let offset=0;
    while(offset<chunk.length){
      const status=decoder.advance(chunk,offset);
      if(status===0)return;
      if(status===-1)throw Error('实时预览进程返回了无效数据帧');
      if(status===-2)throw Error('实时预览进程返回了未请求的数据');
      const transfer=decoder.transfer();
      const start=transfer.readUInt32LE(12),bodyStart=transfer.readUInt32LE(16);
      offset=start+transfer.readUInt32LE(24);
      if(status===2&&bodyStart===0){
        reply(transfer.readDoubleLE(0),transfer.readUInt32LE(8),chunk.subarray(start,offset));
        continue;
      }
      if(offset===start)return;
      if(!body)body=Buffer.allocUnsafe(transfer.readUInt32LE(20));
      chunk.copy(body,bodyStart,start,offset);
      if(status===2){
        const completed=body;
        body=null;
        reply(transfer.readDoubleLE(0),transfer.readUInt32LE(8),completed);
      }
    }
  }
  read.expect=id=>{
    if(!decoder.expect(id))throw Error('实时预览请求发生冲突');
  };
  read.close=()=>{decoder.close();body=null;};
  return read;
}
