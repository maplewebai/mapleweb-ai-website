// Explicit owner delegation in Manager chat. Never execute model-generated instructions.
import {ROLES} from './roles.mjs';
import {bad,validateSynthetic} from './security.mjs';
import {requireDb} from './store.mjs';
import {buildAgentCommand} from './agent-workspace.mjs';
import {parseCommand,interpretOwnerTask,proposeCommand,decideCommand,requireRoleRunning,requireRemoteRole} from './manager-commands.mjs';
import {sendInternalMail} from './internal-mail.mjs';
import {checkRoleHealth} from './cloudflare.mjs';
import {listCommands} from './manager-commands.mjs';
import {listJobs} from './store.mjs';
const labels={'website-developer':'Website Developer','customer-care':'Customer Care','quality-checker':'Quality Checker','sales':'Sales','research':'Research','support':'Support','finance':'Finance','publishing':'Publishing'};
const norm=s=>s.toLowerCase().trim().replace(/[-_]+/g,' ').replace(/\s+/g,' ');
export async function supervisionDirectory(env){
 if(env.MANAGER_COMMANDS_ENABLED!=='true'||env.MANAGER_THREADS_ENABLED!=='true')throw bad('Manager supervision unavailable',503);
 const db=requireDb(env);
 const custom=(await db.prepare('SELECT id,name,base_role FROM manager_custom_agents ORDER BY created_at DESC LIMIT 50').all()).results||[];
 const controls=(await db.prepare('SELECT role,paused FROM manager_role_controls').all()).results||[];
 const paused=id=>controls.some(r=>r.role===id&&r.paused===1);
 return [{id:'manager',name:'Manager',role:'manager',custom:false},...ROLES.map(id=>({id,name:labels[id]||id,role:id,custom:false})),...custom.map(a=>({id:a.id,name:a.name,role:a.base_role,custom:true}))].map(a=>({...a,paused:paused(a.id)||(a.custom&&paused(a.role)),execution:a.role==='chat-only'?'INTERNAL_ASSIGNMENT_ONLY':'SUPPORTED_STAGING_ACTIONS'}));
}
async function target(env,name){
 const agents=await supervisionDirectory(env),matches=agents.filter(a=>a.id===name||norm(a.name)===norm(name)||norm(a.id)===norm(name));
 if(matches.length!==1)throw bad(matches.length?'Ambiguous agent name; use its exact ID':'Agent not found; say Show all agents',404);
 return matches[0];
}
// Read-only supervision requests run in the application, never through model-generated commands.
export function supervisionIntent(text){
 const q=norm(text.replace(/[’']/g,'').replace(/[?.!]+$/,''));
 if(/^(?:do you have|have you got|can you|are you able to) (?:direct |operational )?access(?: to)?(?: the)? (?:agents?|agent directory|management application|live staging environment|execute tasks|trigger agents|assign tasks)(?:\b.*)?$/.test(q)||/^(?:what (?:access|permissions) do you have|what are your permissions|can you (?:execute tasks|trigger agents|assign tasks to agents|communicate with agents|manage agents))$/.test(q))return 'access';
 if(/^(?:access|open|show|list|view|check) (?:me )?(?:the |my )?agent directory$/.test(q))return 'directory';
 if(/^(?:identify|find|detect|report|check for) (?:any |all |the )?(?:agent )?(?:problems|issues|blockers|delays)(?: and (?:report|explain) (?:them|the problems))?$/.test(q)||/^(?:are there|do we have) (?:any )?(?:agent )?(?:problems|issues|blockers|delays)$/.test(q))return 'report';
 if(/^(?:check|monitor|review|show|report|tell me about) (?:me )?(?:the |my |all )?(?:agents?(?: activity| progress| status| performance| health| connections| tasks)?(?: and (?:their )?(?:activity|progress|problems|health|status))?|(?:activity|progress|status) of (?:all |the |my )?agents)(?: and (?:identify|report|find) (?:any )?(?:problems|issues|blockers))?$/.test(q)&&!['check agents','check agent health','check all agents'].includes(q))return 'report';
 return null;
}
export async function supervisionReport(env,{health=checkRoleHealth}={}){
 const directory=await supervisionDirectory(env);
 const {tasks}=await listCommands(env);
 const jobs=await listJobs(requireDb(env));
 let status;
 try{status=await health(env);}catch{status=null;}
 const lines=['Manager operational supervision — verified staging records (read-only).',
  'Directory: '+(directory.length-1)+' agents plus Manager.',
  status?status.liveRolesVerified+' of '+status.totalRoles+' agent health endpoints verified in this check.':'Agent health could not be verified in this check.',
  'Agent activity and progress (up to 30 latest task records and 50 job records; not a continuous activity feed):'];
 for(const a of directory){
  const records=tasks.filter(t=>t.role===a.role),recent=records[0],job=jobs.find(j=>j.role===a.role);
  const h=status?.results.find(r=>r.agent===a.role);
  lines.push(a.name+' — '+(a.paused?'paused':'not paused')+(h?(h.verified?'; health verified':'; health NOT verified'):'')+(a.custom?'; custom profile, role-level records are not individual activity':recent?'; latest task '+recent.project_id+': '+recent.state+(recent.result_status?' / '+recent.result_status:''):'; no recent task record')+(!a.custom&&job?'; latest recorded job '+job.project_id+' / '+job.action:''));
 }
 const issues=[];
 if(!status)issues.push('Health check unavailable.');
 else for(const r of status.results.filter(r=>!r.verified))issues.push(r.agent+': health not verified.');
 for(const a of directory.filter(a=>a.paused))issues.push(a.name+': paused for new work.');
 const uncertain=tasks.filter(t=>t.state==='FAILED_OR_UNCERTAIN'),waiting=tasks.filter(t=>t.state==='AWAITING_APPROVAL'),running=tasks.filter(t=>t.state==='RUNNING');
 for(const t of uncertain.slice(0,10))issues.push(t.role+' / '+t.project_id+': failed or uncertain; investigate before retry.');
 if(waiting.length)issues.push(waiting.length+' recent task(s) awaiting owner approval.');
 if(running.length)issues.push(running.length+' recent task(s) recorded as running; completion not verified.');
 lines.push('Problems and blockers: '+(issues.length?'\n'+issues.join('\n'):'No issue found in these bounded records; this does not prove that all work is complete or problem-free.'));
 lines.push('No job was started by this read-only report. Live customer operations, publication and payments remain blocked.');
 return {reply:lines.join('\n')};
}
export async function supervisorInstruction(env,message,{dispatch,health=checkRoleHealth}={}){
 const t=message.trim().replace(/[.!?]+$/,'').replace(/^(?:(?:manager[, :]+|please\s+|i want you to\s+))+/i,'');
 const intent=supervisionIntent(t);
 if(intent==='access'){
   const agents=await supervisionDirectory(env);
   return {reply:'Yes. The authenticated Manager application can access its private directory ('+(agents.length-1)+' agents plus Manager), check configured agent health, read recorded tasks and progress, identify recorded problems, and execute supported owner-authorized staging assignments. The general AI advice model does not itself hold credentials or execute jobs. Say Check agent activity and progress, Identify problems, or Assign Research for project CASE001: fictional bakery. No external login, customer publication or payments are authorized.'};
 }
 if(intent==='report')return supervisionReport(env,{health});
 if(intent==='directory'||/^(?:show|list) (?:me )?(?:all )?agents$/i.test(t)){
   const agents=await supervisionDirectory(env);
   return {reply:'Manager supervision — '+(agents.length-1)+' agents plus Manager:\n'+agents.map(a=>a.name+' — '+(a.paused?'Paused':'Available')+' — '+(a.execution==='INTERNAL_ASSIGNMENT_ONLY'?'internal assignments only':a.role)).join('\n')+'\nUse Assign <agent name> for project <ID> or Pause agent <name> / Resume agent <name>. Owner commands only.'};
 }
 const control=t.match(/^(pause|resume) agent (.{1,80})$/i);
 if(control){
   const a=await target(env,control[2]),paused=control[1].toLowerCase()==='pause';
   await requireDb(env).prepare('INSERT INTO manager_role_controls(role,paused,updated_at) VALUES(?,?,?) ON CONFLICT(role) DO UPDATE SET paused=excluded.paused,updated_at=excluded.updated_at').bind(a.id,paused?1:0,new Date().toISOString()).run();
   return {reply:a.name+' '+(paused?'paused for new assignments':'resumed')+'. Already running tasks are not cancelled.'+(a.custom&&a.role!=='chat-only'?' Shared worker permissions still apply.':'')};
 }
 const assign=t.match(/^assign (?:agent )?(.{1,80}?) (?:for|to) project ([a-z0-9_-]{3,30})(?:\s*:\s*(.{1,400}))?$/i);
 const delegate=t.match(/^delegate now:\s*(.{1,800})$/i);
 if(!assign&&!delegate)return null;
 await supervisionDirectory(env);
 await requireRoleRunning(env,'manager');
 let command,customAgentId=null,name,scope='';
 if(assign){
   const a=await target(env,assign[1]),projectId=assign[2].toUpperCase(),detail=assign[3]||'';
   if(a.paused)throw bad('Agent is paused',409);
   name=a.name;
   if(a.role==='chat-only'){
     const mail=await sendInternalMail(env,{synthetic:true,sender:'manager',recipient:a.id,subject:'Assignment: '+projectId,body:detail||'Review fictional project '+projectId+' and prepare an internal response.'});
     return {reply:'Assignment delivered to '+name+' in its internal inbox. Reference: '+mail.id+'. This is a chat-only agent; execution has not started and no independent worker is connected.'};
   }
   if(a.id==='manager'){
      if(detail)throw bad('Manager coordination uses fixed staging inputs; leave detail empty');
      command=parseCommand('run manager for '+projectId);
   }else{
      command=buildAgentCommand(a.role,{synthetic:true,projectId,detail}).command;
      if(a.custom)customAgentId=a.id;
   }
 }else{
   const natural=interpretOwnerTask(delegate[1]);command=natural?.command;scope=natural?.scope||'';
   if(!command)return {reply:'No supported staging task was identified. Nothing was assigned. Try Delegate now: Create a fictional bakery website and test it.'};
   name=labels[command.role]||command.role;
 }
 if(!command||command.role==='github')throw bad('Only supported internal staging tasks can be delegated');
 validateSynthetic({synthetic:true,projectId:command.projectId,input:command.input});
 await requireRoleRunning(env,command.role);
 if(customAgentId)await requireRoleRunning(env,customAgentId);
 if(command.role!=='manager')requireRemoteRole(env,command.role);
 const proposal=await proposeCommand(env,command,{customAgentId});
 // The explicit owner chat command is the authorization. Existing decision
 // engine claims the task once, enforces safety and checks real job results.
 const result=await decideCommand(env,proposal.id,{decision:'approve'},{dispatch});
 return {reply:'Manager assigned '+name+' — '+command.action+' for '+command.projectId+'.\n'+(scope?scope+'\n':'')+'Result: '+result.state+' — '+(result.resultStatus||'No result confirmed')+'.\nTask reference: '+proposal.id+'. Publication remains blocked.',jobExecuted:result.state==='COMPLETED',taskResult:result};
}
