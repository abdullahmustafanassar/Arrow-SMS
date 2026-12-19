import {attendanceSummaryQuery,toAttendanceSummary} from './attendance-summary.js';
import { DatabaseSync } from 'node:sqlite';

const schema = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS member (
  school TEXT NOT NULL, subject TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('registrar','teacher','guardian')),
  active INTEGER NOT NULL CHECK(active IN (0,1)), PRIMARY KEY(school,subject)
) STRICT;
CREATE TABLE IF NOT EXISTS learner (
  school TEXT NOT NULL, id TEXT NOT NULL, class TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','enrolled')),
  PRIMARY KEY(school,id)
) STRICT;
CREATE TABLE IF NOT EXISTS teacher_class (
  school TEXT NOT NULL, subject TEXT NOT NULL, class TEXT NOT NULL,
  PRIMARY KEY(school,subject,class), FOREIGN KEY(school,subject) REFERENCES member(school,subject)
) STRICT;
CREATE TABLE IF NOT EXISTS guardian_link (
  school TEXT NOT NULL, subject TEXT NOT NULL, learner TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1)), PRIMARY KEY(school,subject,learner),
  FOREIGN KEY(school,subject) REFERENCES member(school,subject),
  FOREIGN KEY(school,learner) REFERENCES learner(school,id)
) STRICT;
CREATE TABLE IF NOT EXISTS attendance (
  school TEXT NOT NULL, learner TEXT NOT NULL, day TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('present','absent')),
  PRIMARY KEY(school,learner,day), FOREIGN KEY(school,learner) REFERENCES learner(school,id)
) STRICT;
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, school TEXT NOT NULL, subject TEXT NOT NULL,
  learner TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('admitted','present','absent')),
  day TEXT, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(school,subject) REFERENCES member(school,subject),
  FOREIGN KEY(school,learner) REFERENCES learner(school,id)
) STRICT;`;

const validId = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(s);
const validDay = s => {
  if (typeof s !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0,10) === s;
};

// Local pilot only. principal must come from trusted server-side authentication.
// Never feed a user-supplied school/subject pair into this boundary.
export function openSchoolPilot(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(schema);
  } catch (e) { db.close(); throw e; }
  const member = db.prepare('SELECT role FROM member WHERE school=? AND subject=? AND active=1');
  const learner = db.prepare('SELECT state,class FROM learner WHERE school=? AND id=?');
  const assigned = db.prepare('SELECT 1 FROM teacher_class WHERE school=? AND subject=? AND class=?');
  const linked = db.prepare('SELECT 1 FROM guardian_link WHERE school=? AND subject=? AND learner=? AND active=1');
  const dayState = db.prepare('SELECT state FROM attendance WHERE school=? AND learner=? AND day=?');
  const audit = db.prepare('INSERT INTO audit(school,subject,learner,action,day) VALUES (?,?,?,?,?)');
  const scoped = (p,id) => validId(p?.school) && validId(p.subject) && validId(id);
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r=fn(); db.exec('COMMIT'); return r; }
    catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  return {
    close: () => db.close(),
    admit(principal,id) {
      if (!scoped(principal,id)) return {status:'invalid'};
      const {school,subject}=principal;
      return tx(()=>{
        if (member.get(school,subject)?.role!=='registrar') return {status:'denied'};
        const record=learner.get(school,id);
        if (!record) return {status:'denied'};
        if (record.state==='enrolled') return {status:'unchanged'};
        db.prepare("UPDATE learner SET state='enrolled' WHERE school=? AND id=? AND state='pending'").run(school,id);
        audit.run(school,subject,id,'admitted',null);
        return {status:'saved'};
      });
    },
    recordAttendance(principal,id,day,state) {
      if (!scoped(principal,id) || !validDay(day) || !['present','absent'].includes(state)) return {status:'invalid'};
      const {school,subject}=principal;
      return tx(()=>{
        if (member.get(school,subject)?.role!=='teacher') return {status:'denied'};
        const record=learner.get(school,id);
        if (record?.state!=='enrolled' || !assigned.get(school,subject,record.class)) return {status:'denied'};
        const previous = dayState.get(school,id,day);
        if (previous) return {status:previous.state===state?'unchanged':'conflict'};
        db.prepare('INSERT INTO attendance(school,learner,day,state) VALUES (?,?,?,?)').run(school,id,day,state);
        audit.run(school,subject,id,state,day);
        return {status:'saved'};
      });
    },
    classAttendanceSummary(principal,classId,day) {
      if (!scoped(principal,classId) || !validDay(day)) return {status:'invalid'};
      const {school,subject}=principal;
      return tx(()=>{
        if (member.get(school,subject)?.role!=='teacher' || !assigned.get(school,subject,classId)) return {status:'denied'};
        return toAttendanceSummary(db.prepare(attendanceSummaryQuery).get(day,school,classId));
      });
    },
    guardianAttendance(principal,id,day) {
      if (!scoped(principal,id) || !validDay(day)) return {status:'invalid'};
      const {school,subject}=principal;
      return tx(()=>{
        if (member.get(school,subject)?.role!=='guardian' || !linked.get(school,subject,id) ||
            learner.get(school,id)?.state!=='enrolled') return {status:'denied'};
        const row=dayState.get(school,id,day);
        return row ? {status:'ok',state:row.state} : {status:'not_recorded'};
      });
    },
  };
}
