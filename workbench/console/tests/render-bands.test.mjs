import test from 'node:test';
import assert from 'node:assert/strict';
import {renderBands,bandStrips} from '../public/render-bands.mjs';
import {processRenderOutput} from '../public/uv-selection-geometry.mjs';
import {pngScanlinePacker} from '../public/image-move-kernel.mjs';

test('8K 帧、裁切及区域外透明行的 PNG / EXR 每行只写一次',()=>{
  for(const [width,height] of [[7680,4320],[4213,1637],[8192,8192],[144,8192],[640,480],[8192,650]]){
    for(const crop of [true,false,undefined])for(const oidn of [true,false]){
      const region=crop==null?undefined:{frame:[width,height],pixels:[10,137,width-19,height-65],crop,
        output:crop?[width-29,height-202]:[width,height]};
      const bands=renderBands({width,height,oidn},region);
      if(region){
        const cropped=renderBands({width,height,oidn},{...region,crop:true,output:[width-29,height-202]});
        assert.deepEqual(bands,cropped,'preserving margins should not add traced pixels or bands');
      }
      for(const action of ['pngStrips','exrStrips']){
        const {strips}=processRenderOutput({action,frame:[width,height],region});
        const restored=bands.flatMap(b=>bandStrips(strips,b).map(s=>{
          if(!s.read)return s;
          const [x,y,w,h]=s.read;
          assert.ok(y>=0&&y+h<=b.size&&x>=0&&x+w<=b.span);
          return {...s,read:[x+b.left,y+height-b.offset-b.size,w,h]};
        }));
        assert.deepEqual(restored,strips);
        let rows=0,readPixels=0;
        for(const s of restored){
          assert.equal(s.first,rows);
          rows+=s.rows;
          if(s.read)readPixels+=s.read[2]*s.read[3];
        }
        assert.equal(rows,region?.output[1]??height);
        assert.equal(readPixels,region?(width-29)*(height-202):width*height);
      }
    }
  }
});

test('紧凑的 8/16 位像素平面写入整张 PNG，空白行不会串入上一块数据',async()=>{
  const pack=await pngScanlinePacker();
  for(const wide of [true,false])for(const opaque of [true,false]){
    const stride=wide?8:4,alpha=opaque?255:0;
    const empty=wide?[0,0,0,0,0,0,alpha,alpha]:[0,0,0,alpha];
    for(const count of [2,0,1]){
      const strip=pack(7,3,wide,2,count,opaque);
      const expected=Array.from({length:3},()=>Array(7).fill(empty));
      for(let i=0;i<count*3;i++){
        const hi=[i*29,7,39,240],lo=[17,250,12,i];
        strip.high.set(hi,i*4);
        strip.low?.set(lo,i*4);
        expected[2-Math.floor(i/count)][2+i%count]=wide?hi.flatMap((v,k)=>[v,lo[k]]):hi;
      }
      const encoded=strip.finish();
      for(let row=0;row<3;row++){
        const start=row*(7*stride+1);
        assert.equal(encoded[start],1);
        const raw=encoded.slice(start+1,start+1+7*stride);
        for(let i=stride;i<raw.length;i++)raw[i]+=raw[i-stride];
        assert.deepEqual([...raw],expected[row].flat());
      }
    }
  }
});
