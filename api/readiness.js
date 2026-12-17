import { createHash, timingSafeEqual } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest();
const sql = '{"requests":[{"type":"execute","stmt":{"sql":"SELECT 1"}},{"type":"close"}]}';
const authorized = (header, secret) => typeof secret === 'string' && secret.length >= 32 &&
  typeof header === 'string' && header.length <= 1024 &&
  timingSafeEqual(digest(header), digest('Bearer ' + secret));

function databaseEndpoint(raw) {
  if (typeof raw !== 'string') return null;
  const url = new URL(raw.replace(/^(?:libsql|turso):\/\//, 'https://'));
  if (url.protocol !== 'https:' || !/^[a-z0-9.-]+\.turso\.io$/.test(url.hostname) ||
      url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
  return new URL('/v2/pipeline', url);
}

export function makeReadiness({ env = process.env, transport = fetch } = {}) {
  return async function readiness(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method !== 'GET' || !authorized(req.headers.authorization, env.SMS_READINESS_TOKEN)) {
      res.statusCode = 404;
      return res.end('{"status":"not_found"}');
    }
    let ready = false;
    try {
      const endpoint = databaseEndpoint(env.TURSO_DATABASE_URL);
      const token = env.TURSO_AUTH_TOKEN;
      if (endpoint && typeof token === 'string' && token.trim()) {
        const response = await transport(endpoint, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: sql,
        });
        if (response.ok) {
          const payload = await response.json();
          const results = payload?.results;
          const execution = results?.[0]?.response;
          const cell = execution?.result?.rows?.[0]?.[0];
          ready = results?.length === 2 && results[0]?.type === 'ok' &&
            execution?.type === 'execute' && results[1]?.type === 'ok' &&
            results[1]?.response?.type === 'close' &&
            cell?.type === 'integer' && cell.value === '1';
        }
      }
    } catch {
      // Do not send upstream response details or environment information.
    }
    res.statusCode = ready ? 200 : 503;
    return res.end(ready ? '{"status":"ready"}' : '{"status":"unavailable"}');
  };
}

export default makeReadiness();
