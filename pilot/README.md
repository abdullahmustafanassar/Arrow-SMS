# Arrow SMS local durable pilot

Run `npm test` with Node 22+. This adds no API routes, public data, production migration, fixtures for real learners, or dependency. The tests create unique disposable SQLite files and delete them. The database contains only fictional school, actor, learner and class identifiers, one attendance state and date, and scoped audit entries.

- A server-authenticated principal supplies a trusted school and subject. Active registrar membership gates admission. Attendance requires an active teacher assigned to the learner’s class and an enrolled learner in the same school.
- Guardians can read only attendance for an enrolled learner linked to their active membership; they cannot write. Active role and scope are evaluated from the database on every call.
- Repeated submissions do not add duplicate audit entries. Changing an existing attendance value returns a conflict rather than overwriting it. Writes and audit are atomic. A separate Node process verifies persistence after reopening the local file.

Do not use this local SQLite adapter in Vercel production or point it at Turso. Before hosted work, review an equivalent migration and transaction authorization with the dedicated test database; bind verified login to school membership, provide a protected preview, test cross-school and revocation there using fictional records, and document rollback, retention and audit access. No production launch is requested in this PR.

## Private HTTP entry point

`pilot/pilot-http.js` is an unmounted Node handler, used only by a loopback acceptance test with a synthetic session verifier. It requires an injected trusted verifier and uses its school and subject; body/query identity fields are rejected. No unauthenticated route, fixture key, or prototype sign-in is available on Vercel. Protected staging requires a real session verifier with expiry, issuer, audience and revocation validation as applicable; deny-default route mounting, TLS and abuse controls; and a dedicated staging Turso adapter with transactional migrations and fictional fixtures. The loopback adapter is not an authorization claim for hosted SMS.

The private class attendance summary returns only enrolled, present, absent and unrecorded counts for one date. Only a currently assigned teacher may read it; it returns no student identifiers, does not create records or audit writes, and is not exposed by Vercel.
