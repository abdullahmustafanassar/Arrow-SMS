import {attendanceSummaryQuery,toAttendanceSummary} from './attendance-summary.js';
export const SMS_SYNTHETIC_SCHEMA = `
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


const MARKER = 'arrow-sms-synthetic-v1';
const unavailable = () => { throw new Error('SMS staging unavailable'); };

// Only trusted composition code may supply the exact, independently verified staging hostname.
// Never pass env or request data as trustedStageHost. This module mounts no route.
export async function openStageStore({env, trustedStageHost, connect, rollbackOnly = true}) {
  if (env?.VERCEL_ENV !== 'preview' || env.SMS_ENABLE_SYNTHETIC_PILOT !== '1' ||
      typeof trustedStageHost !== 'string' || !/^arrow-sms-staging-[a-z0-9-]+\.[a-z0-9-]+\.turso\.io$/.test(trustedStageHost) ||
      typeof connect !== 'function') unavailable();
  const token = env.SMS_PILOT_DATABASE_TOKEN;
  const raw = env.SMS_PILOT_DATABASE_URL;
  if ((raw !== 'libsql://'+trustedStageHost && raw !== 'libsql://'+trustedStageHost+'/') ||
      typeof token !== 'string' || !token.trim() || token === env.TURSO_AUTH_TOKEN) unavailable();
  if (env.TURSO_DATABASE_URL) {
    let productionHost;
    try { productionHost = new URL(env.TURSO_DATABASE_URL).hostname; } catch { unavailable(); }
    if (productionHost === trustedStageHost) unavailable();
  }
  let client;
  try { client = await connect({url:raw,authToken:token}); } catch { unavailable(); }
  async function run(fn) {
    let tx;
    try {
      tx = await client.transaction('write');
      const exec = (sql,...args) => tx.execute({sql,args});
      const get = async (sql,...args) => (await exec(sql,...args)).rows[0];
      const marker = await get('SELECT marker FROM sms_stage_guard WHERE id=1');
      if (marker?.marker !== MARKER) unavailable();
      const result = await fn(get,exec);
      if (rollbackOnly !== false) await tx.rollback(); else await tx.commit();
      return result;
    } catch {
      try { if (tx && !tx.closed) await tx.rollback(); } catch {}
      unavailable();
    } finally { try { tx?.close(); } catch {} }
  }
  function valid(p,id) { return validId(p?.school) && validId(p.subject) && validId(id); }
  const role=(get,p) => get('SELECT role FROM member WHERE school=? AND subject=? AND active=1',p.school,p.subject);
  const learner=(get,p,id) => get('SELECT state,class FROM learner WHERE school=? AND id=?',p.school,id);
  const dayState=(get,p,id,day) => get('SELECT state FROM attendance WHERE school=? AND learner=? AND day=?',p.school,id,day);
  const audit=(exec,p,id,action,day) => exec('INSERT INTO audit(school,subject,learner,action,day) VALUES (?,?,?,?,?)',p.school,p.subject,id,action,day);
  return {
    close: () => client.close(),
    async admit(p,id) {
      if (!valid(p,id)) return {status:'invalid'};
      return run(async (get,exec) => {
        if ((await role(get,p))?.role !== 'registrar') return {status:'denied'};
        const record = await learner(get,p,id);
        if (!record) return {status:'denied'};
        if (record.state === 'enrolled') return {status:'unchanged'};
        await exec("UPDATE learner SET state='enrolled' WHERE school=? AND id=? AND state='pending'",p.school,id);
        await audit(exec,p,id,'admitted',null);
        return {status:'saved'};
      });
    },
    async recordAttendance(p,id,day,state) {
      if (!valid(p,id) || !validDay(day) || !['present','absent'].includes(state)) return {status:'invalid'};
      return run(async (get,exec) => {
        if ((await role(get,p))?.role !== 'teacher') return {status:'denied'};
        const record = await learner(get,p,id);
        if (record?.state !== 'enrolled' || !await get('SELECT 1 FROM teacher_class WHERE school=? AND subject=? AND class=?',p.school,p.subject,record.class)) return {status:'denied'};
        const previous = await dayState(get,p,id,day);
        if (previous) return {status:previous.state===state?'unchanged':'conflict'};
        await exec('INSERT INTO attendance(school,learner,day,state) VALUES (?,?,?,?)',p.school,id,day,state);
        await audit(exec,p,id,state,day);
        return {status:'saved'};
      });
    },
    async classAttendanceSummary(p,classId,day) {
      if (!valid(p,classId) || !validDay(day)) return {status:'invalid'};
      return run(async get => {
        if ((await role(get,p))?.role !== 'teacher' ||
          !await get('SELECT 1 FROM teacher_class WHERE school=? AND subject=? AND class=?',p.school,p.subject,classId)) return {status:'denied'};
        return toAttendanceSummary(await get(attendanceSummaryQuery,day,p.school,classId));
      });
    },
    async guardianAttendance(p,id,day) {
      if (!valid(p,id) || !validDay(day)) return {status:'invalid'};
      return run(async (get) => {
        if ((await role(get,p))?.role !== 'guardian' ||
          !await get('SELECT 1 FROM guardian_link WHERE school=? AND subject=? AND learner=? AND active=1',p.school,p.subject,id) ||
          (await learner(get,p,id))?.state !== 'enrolled') return {status:'denied'};
        const row=await dayState(get,p,id,day);
        return row ? {status:'ok',state:row.state} : {status:'not_recorded'};
      });
    }
  };
}
