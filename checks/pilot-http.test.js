import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {openSchoolPilot} from '../pilot/school-store.js';
import {createPilotHandler} from '../pilot/pilot-http.js';

test('private pilot HTTP: only a verified active subject can act in their own school',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'sms-http-'));
  const path=join(dir,'fictional.sqlite');
  const store=openSchoolPilot(path);
  const db=new DatabaseSync(path);
  db.exec(`
    INSERT INTO member VALUES ('north','reg','registrar',1),('north','teach','teacher',1),
     ('north','read','guardian',1),('south','teach','teacher',1);
    INSERT INTO learner(school,id,class) VALUES ('north','F01','fixture'),('south','F01','fixture');
    INSERT INTO teacher_class VALUES ('north','teach','fixture'),('south','teach','fixture');
    INSERT INTO guardian_link VALUES ('north','read','F01',1);
  `);
  const token=name=>'synthetic-session-'+name;
  const sessions=new Map([
   [token('registry'),{school:'north',subject:'reg'}],[token('teacher1'),{school:'north',subject:'teach'}],
   [token('guardian'),{school:'north',subject:'read'}],[token('teacher2'),{school:'south',subject:'teach'}],
  ]);
  const gateway=createPilotHandler({store,verifySession:key=>sessions.get(key)});
  const server=createServer(gateway);
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    db.close();store.close();rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const send=async(route,key,input,options={})=>{
    const body=typeof input==='string'?input:JSON.stringify(input);
    const headers={'Content-Type':options.media??'application/json'};
    if(key) headers.Authorization='Bearer '+token(key);
    const response=await fetch(base+route,{method:'POST',headers,body});
    assert.equal(response.headers.get('cache-control'),'no-store');
    return [response.status,await response.json()];
  };
  const adm='/pilot/admissions',att='/pilot/attendance',guard='/pilot/guardian-attendance';
  const input={learner:'F01'}, day='2026-12-18';
  assert.deepEqual(await send(adm,null,input),[401,{status:'unauthorized'}]);
  assert.deepEqual(await send(adm,'invalid-fixture',input),[401,{status:'unauthorized'}]);
  assert.deepEqual(await send(adm,'registry','{'),[400,{status:'invalid'}]);
  assert.deepEqual(await send(adm,'registry',{...input,school:'south'}),[400,{status:'invalid'}]);
  assert.deepEqual(await send(adm+'?school=south','registry',input),[404,{status:'not_found'}]);
  assert.deepEqual(await send(adm,'registry',input,{media:'text/plain'}),[415,{status:'unsupported_media'}]);
  assert.deepEqual(await send(adm,'registry','a'.repeat(1025)),[413,{status:'size_rejected'}]);
  assert.deepEqual(await send(adm,'registry',input),[201,{status:'saved'}]);
  assert.deepEqual(await send(guard,'guardian',{...input,day}),[200,{status:'not_recorded'}]);
  assert.deepEqual(await send(att,'teacher2',{...input,day,state:'present'}),[404,{status:'not_found'}]);
  assert.deepEqual(await send(att,'guardian',{...input,day,state:'present'}),[404,{status:'not_found'}]);
  assert.deepEqual(await send(att,'teacher1',{...input,day,state:'present'}),[201,{status:'saved'}]);
  assert.deepEqual(await send(att,'teacher1',{...input,day,state:'present'}),[200,{status:'unchanged'}]);
  assert.deepEqual(await send(att,'teacher1',{...input,day,state:'absent'}),[409,{status:'conflict'}]);
  assert.deepEqual(await send(guard,'guardian',{...input,day}),[200,{status:'ok',state:'present'}]);
  sessions.delete(token('guardian'));
  assert.deepEqual(await send(guard,'guardian',{...input,day}),[401,{status:'unauthorized'}]);
  assert.equal(db.prepare("SELECT state FROM learner WHERE school='south'").get().state,'pending');
  assert.deepEqual(db.prepare('SELECT action FROM audit ORDER BY id').all().map(row=>row.action),['admitted','present']);
});
