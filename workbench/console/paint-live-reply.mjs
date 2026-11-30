export const previewReplyLimit=68*1024*1024;

// The worker sends each request ID followed by the frame kind and length.
// The low 30 bits are the length. The upper bits distinguish raw bytes,
// an error, and zlib data.
export function readPreviewReplies(reply){
  const header=Buffer.allocUnsafe(12);
  let headerBytes=0,body=null,bodyBytes=0,kind=0,id=0;
  return chunk=>{
    let offset=0;
    while(offset<chunk.length){
      if(headerBytes<header.length){
        const copied=chunk.copy(header,headerBytes,offset,offset+header.length-headerBytes);
        offset+=copied;headerBytes+=copied;
        if(headerBytes<header.length)return;
        id=Number(header.readBigUInt64LE());
        const frame=header.readUInt32LE(8);
        const length=frame&0x3fffffff;
        kind=frame>>>30;
        if(!Number.isSafeInteger(id)||kind===3||length>previewReplyLimit)throw Error('实时预览进程返回了无效数据帧');
        if(length<=chunk.length-offset){
          const end=offset+length;
          headerBytes=0;
          reply(id,kind,chunk.subarray(offset,end));
          offset=end;
          continue;
        }
        body=Buffer.allocUnsafe(length);bodyBytes=0;
      }
      const copied=chunk.copy(body,bodyBytes,offset,offset+body.length-bodyBytes);
      offset+=copied;bodyBytes+=copied;
      if(bodyBytes===body.length){
        const complete=body;
        body=null;headerBytes=0;
        reply(id,kind,complete);
      }
    }
  };
}
