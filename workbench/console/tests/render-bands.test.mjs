import test from 'node:test';
import assert from 'node:assert/strict';
import {renderBands,bandStrips} from '../public/render-bands.mjs';
import {processRenderOutput} from '../public/uv-selection-geometry.mjs';

test('8K 帧、裁切及区域外透明行的 PNG / EXR 每行只写一次',()=>{
  for(const [width,height] of [[7680,4320],[4213,1637],[8192,8192],[144,8192],[640,480],[8192,650]]){
    for(const crop of [true,false,undefined])for(const oidn of [true,false]){
      const region=crop==null?undefined:{frame:[width,height],pixels:[10,137,width-19,height-65],crop,
        output:crop?[width-29,height-202]:[width,height]};
      const bands=renderBands({width,height,oidn},region);
      for(const action of ['pngStrips','exrStrips']){
        const {strips}=processRenderOutput({action,frame:[width,height],region});
        const restored=bands.flatMap(b=>bandStrips(strips,b).map(s=>{
          if(!s.read)return s;
          const [x,y,w,h]=s.read;
          assert.ok(y>=0&&y+h<=b.size&&x>=0&&x+w<=b.span);
          return {...s,read:[x+b.left,y+height-b.offset-b.size,w,h]};
        }));
        assert.deepEqual(restored,strips);
      }
    }
  }
});
