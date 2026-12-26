import {fieldsFor,meshMime} from './public/mesh-wire.mjs';

export function sendMeshPreview(res,result){
  const chunks=[];
  const parts=result.parts.map(p=>{
    const entry={...p};
    for(const name of fieldsFor(p)){
      const data=p[name];
      if(!ArrayBuffer.isView(data)||data.byteLength%4)throw Error('网格预览缓冲区无效');
      chunks.push(Buffer.from(data.buffer,data.byteOffset,data.byteLength));
      entry[name]=data.byteLength/4;
    }
    return entry;
  });
  const json=Buffer.from(JSON.stringify({...result,parts}));
  const header=Buffer.alloc(8+Math.ceil(json.length/4)*4);
  header.write('AMP1');header.writeUInt32LE(json.length,4);json.copy(header,8);
  res.writeHead(200,{'Content-Type':meshMime,'Cache-Control':'no-store',
    'Content-Length':chunks.reduce((n,c)=>n+c.length,header.length)});
  res.write(header);
  for(const chunk of chunks)res.write(chunk);
  res.end();
}
