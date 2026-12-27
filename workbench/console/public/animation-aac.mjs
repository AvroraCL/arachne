// Some WebCodecs AAC encoders start timestamps at zero even when the
// bitstream contains priming samples. Measure this codec configuration once
// per renderer, using a separate diagnostic impulse that never enters the film.
let pending;
const block=1024;
async function measure(config){
  if(!globalThis.AudioDecoder)return null;
  const {sampleRate}=config;
  const chunks=[];
  let decoderConfig,failure;
  const error=e=>{failure=e;};
  const encoder=new AudioEncoder({error,output(chunk,meta){
    chunks.push(chunk);decoderConfig??=meta?.decoderConfig;
  }});
  const source=1536;
  try{
    encoder.configure(config);
    for(let i=0;i<4*block;i+=block){
      const data=new Float32Array(block*2);
      if(i<=source&&source<i+block)data[source-i]=data[block+source-i]=.5;
      const frame=new AudioData({format:'f32-planar',sampleRate,numberOfChannels:2,
        numberOfFrames:block,timestamp:Math.round(i*1e6/sampleRate),data});
      try{encoder.encode(frame);}finally{frame.close();}
    }
    await encoder.flush();
    if(failure||!chunks.length||!decoderConfig)return null;
  }finally{if(encoder.state!=='closed')encoder.close();}
  let n=0,peak=0,at=-1;
  const decoder=new AudioDecoder({error,output(data){
    try{
      const plane=new Float32Array(data.numberOfFrames);
      data.copyTo(plane,{format:'f32-planar',planeIndex:0});
      for(let i=0;i<plane.length;i++){
        const value=Math.abs(plane[i]);
        if(value>peak){peak=value;at=n+i;}
      }
      n+=plane.length;
    }finally{data.close();}
  }});
  try{
    decoder.configure(decoderConfig);
    for(const chunk of chunks)decoder.decode(chunk);
    await decoder.flush();
    const delay=at-source;
    if(failure||peak<.02||delay<0||delay>4*block)return null;
    // A few encoders consume the trailing frames without emitting an extra
    // packet on flush. Allow the real mixer to feed only the needed zeros.
    return {delay,tail:Math.max(0,Math.ceil(delay/block)+4-chunks.length)*block};
  }finally{if(decoder.state!=='closed')decoder.close();}
}

export function aacTiming(config){
  // The workbench has one AAC profile (stereo AAC-LC, 48 kHz, 128 kb/s).
  // If the device has no matching decoder, retain the timestamp path.
  return pending??=measure(config).catch(()=>null);
}
export function aacPriming(timing,packets,samples,rate){
  const stamped=Math.max(0,Math.round(-packets[0].time*rate/1e6));
  const delay=stamped||timing?.delay||0;
  if(delay+samples>packets.length*block)throw Error('AAC 编码缺少末尾采样，请改用 WebM');
  return delay;
}
