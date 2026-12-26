// Three records failed program links on first use, without throwing. Check
// before handing the frame to an encoder (including the resume cache).
export function checkRenderedFrame(renderer){
  if(renderer.getContext().isContextLost())throw Error('图形设备连接中断');
  for(const program of renderer.info.programs){
    const d=program.diagnostics;
    if(d?.runnable!==false)continue;
    const log=[d.vertexShader?.log,d.fragmentShader?.log,d.programLog].filter(Boolean).join(' ').trim().slice(0,420);
    throw Error('着色器编译失败，已停止导出。'+(program.name||program.type||'')+' '+log);
  }
}

// Bump whenever the rendering pipeline changes across development builds.
// UI and CLI must both reject frames produced with an earlier shader.
export const sequenceCacheVersion='sequence-filter-12';
