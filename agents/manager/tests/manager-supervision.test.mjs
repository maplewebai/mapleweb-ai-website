import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {supervisorInstruction,supervisionDirectory} from '../src/manager-supervision.mjs';
function setup(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());const dir=new URL('../migrations/',import.meta.url);
 for(const file of readdirSync(dir).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL(file,dir),'utf8'));
 return {sql,env:{MODE:'staging',MANAGER_COMMANDS_ENABLED:'true',MANAGER_THREADS_ENABLED:'true',MANAGER_OWNER_TOKEN:'owner-'.repeat(8),ROLE_INTERNAL_TOKEN:'role-'.repeat(8),AGENT_EXECUTION_URLS:'{}',ROLE_RESEARCH:{fetch(){}},DB:{prepare(s){let a=[];return {bind(...v){a=v;return this},first(){return sql.prepare(s).get(...a)||null},all(){return {results:sql.prepare(s).all(...a)}},run(){return {meta:{changes:Number(sql.prepare(s).run(...a).changes)}}}}},async batch(stmts){return Promise.all(stmts.map(s=>s.run()))}}}};
}
test('Manager explicit direct assignments verify remote result and respect pause',async t=>{
 const {env,sql}=setup(t);let calls=0;
 const dispatch=async req=>{calls++;const task=await req.json();assert.equal(task.role,'research');assert.equal(task.input.sector,'fictional bakery');return Response.json({jobId:'test-job',result:{agent:'research',status:'RESEARCH_PLAN_ONLY'}},{status:201});};
 assert.equal((await supervisionDirectory(env)).length,9);
 assert.equal(await supervisorInstruction(env,'Do not assign research for project CASE001',{dispatch}),null);
 await supervisorInstruction(env,'Pause agent Research');
 await assert.rejects(supervisorInstruction(env,'Assign Research for project CASE001: fictional bakery',{dispatch}),/paused/);
 assert.equal(calls,0);
 await supervisorInstruction(env,'Resume agent Research');
 const result=await supervisorInstruction(env,'Assign Research for project CASE001: fictional bakery',{dispatch});
 assert.equal(result.taskResult.state,'COMPLETED');assert.equal(calls,1);
 const id='abcdefab-abcd-4abc-8abc-abcdefabcdef';
 sql.prepare('INSERT INTO manager_custom_agents(id,name,description,instructions,base_role,created_at) VALUES(?,?,?,?,?,?)').run(id,'Custom Research','Fictional research','','research',new Date().toISOString());
 await supervisorInstruction(env,'Pause agent Custom Research');
 await assert.rejects(supervisorInstruction(env,'Assign Custom Research for project CASE002: fictional bakery',{dispatch}),/paused/);
 await supervisorInstruction(env,'Resume agent Custom Research');
 const custom=await supervisorInstruction(env,'Assign Custom Research for project CASE002: fictional bakery',{dispatch});
 assert.equal(custom.taskResult.state,'COMPLETED');
 assert.equal(sql.prepare('SELECT agent_id FROM manager_custom_agent_tasks WHERE command_id=?').get(custom.taskResult.id).agent_id,id);
 assert.equal(calls,2);
 const chatId='fedcbafe-dcba-4abc-8abc-fedcbafedcba';
 sql.prepare('INSERT INTO manager_custom_agents(id,name,description,instructions,base_role,created_at) VALUES(?,?,?,?,?,?)').run(chatId,'Chat Helper','Fictional helper','','chat-only',new Date().toISOString());
 const chat=await supervisorInstruction(env,'Assign Chat Helper for project CASE003: Review the draft.',{dispatch});
 assert.match(chat.reply,/execution has not started/);
 assert.equal(sql.prepare('SELECT recipient FROM internal_mail').get().recipient,chatId);
 assert.equal(calls,2);
 assert.match((await supervisorInstruction(env,'Show all agents')).reply,/Chat Helper/);
});

test('ordinary supervision questions use real records, do not run a task or consume AI',async t=>{
 const {env,sql}=setup(t);
 await supervisorInstruction(env,'Pause agent Research');
 sql.prepare('INSERT INTO manager_commands(id,role,action,project_id,input_json,state,result_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run('test-failed','finance','status','CASE999','{}','FAILED_OR_UNCERTAIN','test failure',new Date().toISOString(),new Date().toISOString());
 let dispatches=0,checks=0;
 const options={dispatch:async()=>{dispatches++;throw Error('No execution allowed');},health:async()=>{checks++;return {liveRolesVerified:1,totalRoles:8,results:[{agent:'finance',verified:true},{agent:'research',verified:false}]}}};
 assert.match((await supervisorInstruction(env,'Do you have access to execute tasks, trigger agents, or interact with the live staging environment?',options)).reply,/authenticated Manager application can access/);
 assert.match((await supervisorInstruction(env,'Access the agent directory',options)).reply,/Research/);
 for(const message of ['Check agents’ activity and progress','Identify problems','Check agent activity and progress']){
  const result=await supervisorInstruction(env,message,options);
  assert.match(result.reply,/1 of 8/);
  assert.match(result.reply,/CASE999: failed or uncertain/);
  assert.match(result.reply,/Research: paused/);
  assert.match(result.reply,/No job was started/);
 }
 assert.equal(checks,3);assert.equal(dispatches,0);
 assert.equal(await supervisorInstruction(env,'Do not assign research for project CASE001',options),null);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM manager_commands').get().n,1);
});
