// 生成一条 studio.keys 的参数。最后一个参数可选，输入 JSON 数组的格式见下方示例。
// node examples/plugins/face-keys.mjs head BONE_ID head.json [take.json]
// node examples/plugins/face-keys.mjs blinkLeft LAYER_ID left.json [take.json]
// arachne plugin run studio.keys --project ID --from head.json --preview --json
// 确认后用 --if-revision N 代替 --preview，N 取自本次预览。逐轨操作，每次可单独撤销。
import {readFile,writeFile} from 'node:fs/promises';

const [channel,target,output,input]=process.argv.slice(2);
const blink=channel==='blinkLeft'||channel==='blinkRight';
if(!target||!output||(!blink&&channel!=='head'&&channel!=='jaw'))
  throw Error('用法: face-keys.mjs head|jaw|blinkLeft|blinkRight 目标ID 输出.json [采样.json]');

const samples=input?JSON.parse(await readFile(input,'utf8')):[
  {frame:1, pitch:0,  yaw:0,  roll:0,  jawOpen:0,   blinkLeft:0,blinkRight:0},
  {frame:8, pitch:-8, yaw:15, roll:-5, jawOpen:0.6, blinkLeft:1,blinkRight:0},
  {frame:11,pitch:-10,yaw:18, roll:-4, jawOpen:0.3, blinkLeft:0,blinkRight:0},
  {frame:20,pitch:0,  yaw:0,  roll:0,  jawOpen:0,   blinkLeft:0,blinkRight:0}
];
if(!Array.isArray(samples)||!samples.length||samples.length>128)throw Error('每轨需要 1 至 128 个采样');

// 中立姿态的骨骼局部偏移为零，旋转单位为度。按绑定调整轴向和下颌最大张角。
// 闭眼覆盖层用不透明度，0 为睁眼，1 为闭眼。
const keys=samples.map((sample,i)=>{
  const {frame}=sample;
  if(!Number.isInteger(frame)||frame<0||frame>100000||(i&&frame<=samples[i-1].frame))
    throw Error('帧号必须是 0 至 100000 之间的递增整数');
  const unit=name=>{
    const value=sample[name];
    if(!Number.isFinite(value)||value<0||value>1)throw Error(`帧 ${frame} 的 ${name} 应在 0 至 1 之间`);
    return value;
  };
  const values=blink?[unit(channel)]:channel==='jaw'
    ?[0,0,0,20*unit('jawOpen'),0,0]
    :[0,0,0,sample.pitch,sample.yaw,sample.roll];
  if(!values.every(Number.isFinite))throw Error(`帧 ${frame} 缺少有效的头部角度`);
  return {frame,values,interpolation:'linear'};
});
const args={track:blink?'opacity':'bone',target,keys};
await writeFile(output,JSON.stringify(args,null,2)+'\n',{flag:'wx'});
