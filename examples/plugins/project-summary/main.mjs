// This function is the only entry point. It receives data supplied by the host.
async function run(api){
  const {params,projects,command}=api;
  const search=command==='example.project-summary.search';
  const title=(search?params.query:params.title).trim();
  if(!title)throw Error(search?'请输入工程名称':'请输入清单标题');
  const list=projects.filter(p=>!search||p.name.toLowerCase().includes(title.toLowerCase()))
    .sort((a,b)=>a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id))
    .slice(0,params.limit??500)
    .map(({id,name,revision})=>params.include_revision===false?{id,name}:{id,name,revision});
  const text=params.format==='TXT';
  const body=text?[title,...list.map(p=>[p.name,p.id,p.revision].filter(v=>v!==undefined).join('\t'))].join('\n'):
    JSON.stringify({title,projects:list},null,2);
  return {
    file:{name:'projects.'+(text?'txt':'json'),blob:new Blob([body],{type:text?'text/plain':'application/json'})},
    message:'已导出 '+list.length+' 个工程'
  };
}
