import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import {openStageStore,SMS_SYNTHETIC_SCHEMA} from '../pilot/stage-store.js';
import {createPilotHandler} from '../pilot/pilot-http.js';
const host='arrow-sms-staging-fixture.eu-test.turso.io';
const env={VERCEL_ENV:'preview',SMS_ENABLE_SYNTHETIC_PILOT:'1',SMS_PILOT_DATABASE_URL:'libsql://'+host,SMS_PILOT_DATABASE_TOKEN:'fixture-only'};
function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(SMS_SYNTHETIC_SCHEMA+`; CREATE TABLE sms_stage_guard(id INTEGER PRIMARY KEY, marker TEXT);
  INSERT INTO sms_stage_guard VALUES(1,'arrow-sms-synthetic-v1');
  INSERT INTO member VALUES('north','reg','registrar',1),('north','teach','teacher',1),('north','guardian','guardian',1),('south','teach','teacher',1);
  INSERT INTO learner(school,id,class) VALUES('north','F01','class-a'),('south','F01','class-a');
  INSERT INTO teacher_class VALUES('north','teach','class-a'),('south','teach','class-a');
  INSERT INTO guardian_link VALUES('north','guardian','F01',1);`);
  const connect=async()=>({close(){},async transaction(){
    db.exec('BEGIN IMMEDIATE');
    let closed=false;
    return {get closed(){return closed},async execute({sql,args}){
      const st=db.prepare(sql);
      return sql.trimStart().startsWith('SELECT')?{rows:st.all(...args)}:st.run(...args);
    },async rollback(){db.exec('ROLLBACK');closed=true},async commit(){db.exec('COMMIT');closed=true},close(){if(!closed) db.exec('ROLLBACK');}};
  }});
  return {db,connect};
}
test('rejects disabled, production, wrong-host and shared-credential settings before connecting',async()=>{
  let calls=0; const connect=()=>{calls++};
  for(const e of [{...env,VERCEL_ENV:'production'},{...env,SMS_ENABLE_SYNTHETIC_PILOT:'0'},
    {...env,SMS_PILOT_DATABASE_URL:'libsql://production.example'},
    {...env,TURSO_AUTH_TOKEN:env.SMS_PILOT_DATABASE_TOKEN},{...env,TURSO_DATABASE_URL:env.SMS_PILOT_DATABASE_URL}]){
    await assert.rejects(openStageStore({env:e,trustedStageHost:host,connect}),/SMS staging unavailable/);
  }
  assert.equal(calls,0);
});
test('defaults to rollback and refuses a store without the synthetic marker',async t=>{
  const {db,connect}=fixture(t);
  const store=await openStageStore({env,trustedStageHost:host,connect});
  assert.deepEqual(await store.admit({school:'north',subject:'reg'},'F01'),{status:'saved'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit').get().n,0);
  db.exec('DROP TABLE sms_stage_guard');
  await assert.rejects(store.admit({school:'north',subject:'reg'},'F01'),/SMS staging unavailable/);
});
test('private HTTP lifecycle with async SQL, role scope, audit and atomic rollback',async t=>{
  const {db,connect}=fixture(t);
  const store=await openStageStore({env,trustedStageHost:host,connect,rollbackOnly:false});
  const map={registrar:{school:'north',subject:'reg'},teacher:{school:'north',subject:'teach'},outsider:{school:'south',subject:'teach'},guardian:{school:'north',subject:'guardian'}};
  const server=createServer(createPilotHandler({store,verifySession:key=>map[key.replace('synthetic-session-','')]}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const submit=async (route,who,body)=>{
    const reply=await fetch('http://127.0.0.1:'+server.address().port+'/pilot/'+route,{method:'POST',
      headers:{'content-type':'application/json',authorization:'Bearer synthetic-session-'+who},body:JSON.stringify(body)});
    return [reply.status,await reply.json()];
  };
  const a={learner:'F01',day:'2026-12-19',state:'present'};
  assert.equal((await submit('admissions','registrar',{learner:'F01'}))[0],201);
  assert.equal((await submit('attendance','outsider',a))[0],404);
  db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'simulated private failure'); END");
  assert.deepEqual(await submit('attendance','teacher',a),[503,{status:'unavailable'}]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance').get().n,0);
  db.exec('DROP TRIGGER fail_audit');
  assert.equal((await submit('attendance','teacher',a))[0],201);
  assert.deepEqual(await submit('attendance','teacher',a),[200,{status:'unchanged'}]);
  assert.deepEqual(await submit('guardian-attendance','guardian',{learner:a.learner,day:a.day}),[200,{status:'ok',state:'present'}]);
  const summary={classId:'class-a',day:a.day};
  assert.deepEqual(await submit('class-attendance-summary','teacher',summary),[200,{status:'ok',enrolled:1,present:1,absent:0,unrecorded:0}]);
  assert.deepEqual(await submit('class-attendance-summary','outsider',summary),[200,{status:'ok',enrolled:0,present:0,absent:0,unrecorded:0}]);
  assert.deepEqual(await submit('class-attendance-summary','guardian',summary),[404,{status:'not_found'}]);
  assert.deepEqual(await submit('class-attendance-summary','registrar',summary),[404,{status:'not_found'}]);
  assert.deepEqual(await submit('class-attendance-summary','teacher',{...summary,school:'south'}),[400,{status:'invalid'}]);
  assert.deepEqual(await submit('class-attendance-summary','teacher',{...summary,classId:'missing'}),[404,{status:'not_found'}]);
  db.exec("DELETE FROM teacher_class WHERE school='north' AND subject='teach'");
  assert.deepEqual(await submit('class-attendance-summary','teacher',summary),[404,{status:'not_found'}]);
  db.exec("UPDATE member SET active=0 WHERE subject='guardian'");
  assert.equal((await submit('guardian-attendance','guardian',{learner:a.learner,day:a.day}))[0],404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit').get().n,2);
});
