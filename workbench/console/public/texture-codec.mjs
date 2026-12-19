// Shared DDS and PNG codec derived from HAREKAZE-467/Chromove (38580bf).
// SPDX-License-Identifier: GPL-3.0-only
const url=new URL('./chromove-dds.wasm',import.meta.url);
const binary=url.protocol==='file:'?await (await import('node:fs/promises')).readFile(url):
  await fetch(url).then(r=>{if(!r.ok)throw Error('无法载入 DDS 编码器');return r.arrayBuffer();});
const module=await WebAssembly.compile(binary);
export const createCodec=()=>new WebAssembly.Instance(module).exports;
export const encoder=createCodec();
