// A short PCM measurement pulse. No external recordings or media tools.
export function pulse(samples=4800){
  const b=Buffer.alloc(44+2*samples);
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(48000,24);b.writeUInt32LE(96000,28);
  b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(2*samples,40);
  b.writeInt16LE(8192,44+2*64);
  return b;
}
