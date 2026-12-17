export default function health(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.statusCode = 405;
    return res.end('{"error":"method_not_allowed"}');
  }
  res.statusCode = 200;
  return res.end(req.method === 'HEAD' ? undefined : '{"service":"arrow-sms","status":"ok"}');
}
