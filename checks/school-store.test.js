import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openSchoolPilot } from '../pilot/school-store.js';

const p=(subject,school='east')=>({subject,school});
const day='2026-12-18';
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'sms-fixture-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'isolated.sqlite');
  const stage=openSchoolPilot(file);
  stage.close();
  const db=new DatabaseSync(file);
  db.exec(`
    INSERT INTO member VALUES ('east','registry','registrar',1),('east','class','teacher',1),
      ('east','other-class','teacher',1),('east','family','guardian',1),('east','unlinked','guardian',1),
      ('west','registry','registrar',1),('west','class','teacher',1),('west','family','guardian',1),
      ('east','revoked','teacher',0);
    INSERT INTO learner(school,id,class) VALUES ('east','A01','red'),('east','A02','blue'),('west','A01','red');
    INSERT INTO teacher_class VALUES ('east','class','red'),('east','other-class','blue'),
      ('west','class','red'),('east','revoked','red');
    INSERT INTO guardian_link VALUES ('east','family','A01',1),('west','family','A01',1),('east','unlinked','A01',0);
  `);
  db.close();
  return file;
}
test('persist admission, attendance and audit across restart; duplicate does not write',t=>{
  const file=fixture(t);
  let svc=openSchoolPilot(file);
  assert.deepEqual(svc.guardianAttendance(p('family'),'A01',day),{status:'denied'});
  assert.equal(svc.admit(p('registry'),'A01').status,'saved');
  assert.equal(svc.admit(p('registry'),'A01').status,'unchanged');
  assert.equal(svc.guardianAttendance(p('family'),'A01',day).status,'not_recorded');
  assert.equal(svc.recordAttendance(p('class'),'A01',day,'present').status,'saved');
  assert.equal(svc.recordAttendance(p('class'),'A01',day,'present').status,'unchanged');
  assert.equal(svc.recordAttendance(p('class'),'A01',day,'absent').status,'conflict');
  svc.close();
  const childCode = "import {openSchoolPilot} from " + JSON.stringify(new URL('../pilot/school-store.js',import.meta.url).href) +
    ";const s=openSchoolPilot(process.argv[1]); console.log(JSON.stringify(s.guardianAttendance({school:'east',subject:'family'},'A01','2026-12-18')));s.close();";
  const persisted=execFileSync(process.execPath,['--input-type=module','-e',childCode,file],{encoding:'utf8'});
  assert.deepEqual(JSON.parse(persisted),{status:'ok',state:'present'});
  const db=new DatabaseSync(file,{readOnly:true});
  assert.deepEqual(db.prepare('SELECT action FROM audit ORDER BY id').all().map(x=>x.action),['admitted','present']);
  db.close();
});
test('deny wrong tenant, unassigned class, revoked principal, and non-linked guardian',t=>{
  const file=fixture(t);
  const svc=openSchoolPilot(file);
  t.after(()=>svc.close());
  assert.equal(svc.admit(p('class'),'A01').status,'denied');
  assert.equal(svc.recordAttendance(p('class'),'A01',day,'present').status,'denied');
  assert.equal(svc.admit(p('registry'),'A01').status,'saved');
  assert.equal(svc.recordAttendance(p('class','west'),'A01',day,'present').status,'denied');
  assert.equal(svc.recordAttendance(p('other-class'),'A01',day,'present').status,'denied');
  assert.equal(svc.recordAttendance(p('revoked'),'A01',day,'present').status,'denied');
  assert.equal(svc.recordAttendance(p('family'),'A01',day,'present').status,'denied');
  assert.equal(svc.guardianAttendance(p('family','west'),'A01',day).status,'denied');
  assert.equal(svc.guardianAttendance(p('unlinked'),'A01',day).status,'denied');
  assert.equal(svc.guardianAttendance(p('family'),'A02',day).status,'denied');
  assert.equal(svc.guardianAttendance(p('class'),'A01',day).status,'denied');
  const db=new DatabaseSync(file);
  db.prepare("UPDATE guardian_link SET active=0 WHERE school='east' AND subject='family'").run();
  db.prepare("UPDATE member SET active=0 WHERE school='east' AND subject='class'").run();
  db.close();
  assert.equal(svc.recordAttendance(p('class'),'A01',day,'present').status,'denied');
  assert.equal(svc.guardianAttendance(p('family'),'A01',day).status,'denied');
  assert.equal(svc.recordAttendance(p('class'),'A01','2026-02-30','present').status,'invalid');
});
test('audit failure rolls back the admission and attendance writes',t=>{
  const file=fixture(t);
  const svc=openSchoolPilot(file);
  t.after(()=>svc.close());
  const db=new DatabaseSync(file);
  db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'synthetic fault'); END");
  assert.throws(()=>svc.admit(p('registry'),'A01'),/synthetic fault/);
  assert.equal(db.prepare("SELECT state FROM learner WHERE school='east' AND id='A01'").get().state,'pending');
  db.exec('DROP TRIGGER fail_audit');
  svc.admit(p('registry'),'A01');
  db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'synthetic fault'); END");
  assert.throws(()=>svc.recordAttendance(p('class'),'A01',day,'present'),/synthetic fault/);
  assert.equal(svc.guardianAttendance(p('family'),'A01',day).status,'not_recorded');
  db.close();
});
