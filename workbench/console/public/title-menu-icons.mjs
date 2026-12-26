import {workspaceIcons} from './workspace-icons.mjs';
import {projectTemplates} from './project-templates.mjs';

export const titleMenuIcons={
  'import-model-mmd':'meshObject','import-model-wt':'meshObject',
  'file-new-trigger':'fileNew',new:'settings','new-composition':'composite',
  ...Object.fromEntries(Object.entries(projectTemplates).map(([key,{icon}])=>['file-new-'+key,icon])),
  'open-projects':'folder','file-recent-trigger':'history','clear-recent-projects':'eraser','save-workbench':'save','open-paint-import':'folder',
  'dependencies-open':'search','link-open':'chain','update-project-model':'refresh','open-project-copy':'save','open-project-details':'info',
  'file-import-trigger':'download','import-model-glb':'object','import-model-gltf':'object','import-model-obj':'meshObject','import-model-svg':'penPath',
  'open-image-file':'image','open-delivery':'exportFile','model-export':'exportFile','create-paint-backup':'copy',
  'download-paint-backup':'download','paint-backup-log':'info',
  undo:'undo',redo:'redo','open-history':'history','cut-image-selection':'cut','copy-merged-image':'copy','paste-image-in-place':'paste','open-command-favorites':'star','open-command-picker':'search',
  'open-texture-sets':'material','open-paint-render':'renderCamera','open-view-layers':'fillLayer','open-render-batch':'array','open-render-results':'image','open-task-monitor':'history',
  preview:'eye','open-normal-bake':'meshObject','open-render-settings':'settings',
  'open-plugins':'plugins','open-agent':'agent','open-workspace-layouts':'layout','reset-docks':'refresh'
};

export const nativeExtraIcons={'显示工程目录':'folder','退出':'close','剪切':'cut','复制':'copy','粘贴':'paste',
  '全选':'marquee','最小化':'minimize','切换全屏':'orthographic','关闭窗口':'close'};

export function decorateTitleMenus(){
  for(const [id,icon] of Object.entries(titleMenuIcons)){
    const row=document.getElementById(id);
    if(row&&!row.querySelector('.chrome-icon'))row.insertAdjacentHTML('afterbegin',workspaceIcons[icon]);
  }
}
