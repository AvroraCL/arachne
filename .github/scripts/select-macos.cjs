'use strict';

const arm='macos-15', intel='macos-15-intel';
const minute=60_000;

// A job that never gets a runner cannot launch its own fallback. Choose the
// other pool for the next verification, including overlapping pushes to main.
module.exports=async function selectMacOS({github,context,core,now=Date.now()}){
  const inputs=context.payload.inputs??{};
  if(inputs.prepare==='true'||inputs.prepare===true)return arm;
  if([arm,intel].includes(inputs.macos_runner))return inputs.macos_runner;
  const {owner,repo}=context.repo;
  const actions=github.rest.actions;
  try{
    const {data:{workflow_runs:runs}}=await actions.listWorkflowRuns({
      owner,repo,workflow_id:'desktop-updates.yml',branch:'main',event:'push',per_page:12
    });
    for(const run of runs){
      if(run.id===context.runId||run.conclusion==='cancelled')continue;
      if(now-Date.parse(run.created_at)>360*minute)break;
      const {data:{jobs}}=await actions.listJobsForWorkflowRun({owner,repo,run_id:run.id});
      const job=jobs.find(j=>j.name===`verify (${arm})`||j.name===`verify (${intel})`);
      if(!job)continue;
      const isArm=job.name===`verify (${arm})`;
      const assigned=job.runner_id||job.runner_name||job.steps?.length;
      const starved=job.conclusion==='cancelled'&&run.conclusion==='failure';
      const delayed=job.status==='queued'&&now-Date.parse(job.created_at??run.created_at)>=10*minute;
      if(!assigned&&(starved||delayed)){
        const backup=isArm?intel:arm;
        core.notice(`Run ${run.id}: ${job.name} ${starved?'never acquired a runner':'waited at least 10 minutes'}. Using ${backup}.`);
        return backup;
      }
      // A real ARM job supersedes older shortages, even when a test failed.
      // A successful Intel job does not establish that ARM capacity returned.
      if(isArm&&assigned)break;
    }
  }catch(error){
    core.warning(`Could not check macOS runner history. Using ${arm}. ${error.message}`);
  }
  return arm;
};
