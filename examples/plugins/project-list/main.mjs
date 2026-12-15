export function run(api){
  const blob=new Blob([JSON.stringify(api.projects,null,2)],{type:'application/json'});
  return {message:'已导出 '+api.projects.length+' 个工程',file:{name:'projects.json',blob}};
}
