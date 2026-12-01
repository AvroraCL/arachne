export const modelAttributeWidths=new Map([
  [Float32Array,0],[Float64Array,64],[Int8Array,-8],[Int16Array,-16],[Int32Array,-32],
  [Uint8Array,8],[Uint16Array,16],[Uint32Array,32],[Uint8ClampedArray,1]
]);

export function modelAttributeFormat(attribute){
  if(attribute.isFloat16BufferAttribute||attribute.itemSize<3)return;
  const {array,normalized,isInterleavedBufferAttribute:interleaved}=attribute;
  const bits=modelAttributeWidths.get(array?.constructor);
  if(bits===undefined||(normalized&&(bits===1||bits===64)))return;
  const stride=interleaved?attribute.data.stride:attribute.itemSize;
  const offset=interleaved?attribute.offset:0;
  if(offset+3<=stride)return {array,bits,stride,offset,normalized};
}
