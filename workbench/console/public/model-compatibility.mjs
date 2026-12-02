export const legacyBlendNotice='此工程使用旧版 .blend 模型。当前版本只能使用已有的模型缓存，无法重新读取 .blend。要继续修改源模型，请先导出 GLB，再新建涂装工程并导入模型。原工程文件会保留。';

export function usesLegacyBlend(doc){
  return doc.source?.format!=='glb'&&/\.blend$/i.test(doc.source?.reviewSource??'');
}
