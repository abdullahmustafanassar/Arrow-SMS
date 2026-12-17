# Arrow SMS

Public Vercel foundation only. It presents the planned applicant-to-attendance workflow. No student data, fixture users, sign-in, uploads, guardian portal, or database calls are shipped publicly. `/api/health` confirms HTTP availability only.

Run `npm test` (Node 22+, no dependencies).

Next: protected Vercel preview; a dedicated free Turso database with server-only `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, never client variables; tenant-scoped school/learner IDs, role and active guardian link controls, and audit logs. Validate with synthetic users in an isolated environment before enabling data flows. Cloudflare DNS and branded hostname are managed separately. Do not import the local synthetic server into this public repo.


The database readiness route is `GET /api/readiness`. Set a separate strong server-side `SMS_READINESS_TOKEN` (32 characters minimum), plus the database URL and a database-specific read-only Turso token. Use the readiness token only in the request Authorization bearer header. Without authorization it returns `404`; authorized callers get an overall `ready` or `unavailable` result, not a URL, token or error. `/api/health` remains independent of database state.
