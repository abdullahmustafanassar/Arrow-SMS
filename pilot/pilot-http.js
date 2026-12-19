const pilotOps = new Map([
  ['/pilot/class-attendance-summary', ['classId,day', (store,p,b)=>store.classAttendanceSummary(p,b.classId,b.day)]],
  ['/pilot/admissions', ['learner', (store,p,b)=>store.admit(p,b.learner)]],
  ['/pilot/attendance', ['day,learner,state', (store,p,b)=>store.recordAttendance(p,b.learner,b.day,b.state)]],
  ['/pilot/guardian-attendance', ['day,learner', (store,p,b)=>store.guardianAttendance(p,b.learner,b.day)]],
]);
const codes = new Map(Object.entries({invalid:400,denied:404,saved:201,unchanged:200,conflict:409,ok:200,not_recorded:200}));

// No link to Vercel API routes; caller must inject a trusted session verifier.
// A loaded session fixes school and subject. Body and query cannot select them.
export function createPilotHandler({store,verifySession}={}) {
  if (typeof verifySession!=='function' || !store) throw new TypeError('Pilot requires a store and trusted session verifier');
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options','nosniff');
    const respond=(code,payload)=>{res.statusCode=code;res.end(JSON.stringify(payload));};
    const error=(code,status)=>respond(code,{status});
    if (!pilotOps.has(req.url)) return error(404,'not_found');
    if (req.method!=='POST') {
      res.setHeader('Allow','POST');
      return error(405,'method_not_allowed');
    }
    const header=req.headers.authorization;
    if (typeof header!=='string' || !/^Bearer [A-Za-z0-9_.~-]{20,750}$/.test(header)) return error(401,'unauthorized');
    let principal;
    try {principal=await verifySession(header.slice(7));}
    catch {return error(503,'unavailable');}
    if (!principal || typeof principal.school!=='string' || typeof principal.subject!=='string') return error(401,'unauthorized');

    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??'')) return error(415,'unsupported_media');
    const length=req.headers['content-length'];
    if (typeof length!=='string' || !/^\d{1,4}$/.test(length) || Number(length)>1024 ||
        req.headers['transfer-encoding']!==undefined) return error(413,'size_rejected');
    try {
      let size=0;
      const chunks=[];
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>1024) return error(413,'size_rejected');
        chunks.push(chunk);
      }
      if (size!==Number(length)) return error(400,'invalid');
      let body;
      try {body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
      catch {return error(400,'invalid');}
      const [expected,invoke]=pilotOps.get(req.url);
      if (!body || typeof body!=='object' || Array.isArray(body) ||
          Object.keys(body).length!==expected.split(',').length ||
          !expected.split(',').every(key=>Object.hasOwn(body,key)) ||
          !Object.values(body).every(v=>typeof v==='string')) return error(400,'invalid');
      const result=await invoke(store,{school:principal.school,subject:principal.subject},body);
      const code=codes.get(result.status);
      if (!code) return error(503,'unavailable');
      if (result.status==='denied') return error(404,'not_found');
      return respond(code,result);
    } catch {
      return error(503,'unavailable');
    }
  };
}
