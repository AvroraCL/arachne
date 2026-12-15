// The host supplies the validated form fields and a snapshot of visible projects.
export async function run(api){
  const title=api.params.title.trim();
  if(!title)throw Error('请输入统计标题');
  const count=api.projects.length;
  const blob=new Blob([JSON.stringify({title,count},null,2)],{type:'application/json'});
  return {message:'共 '+count+' 个工程',file:{name:'count.json',blob}};
}
