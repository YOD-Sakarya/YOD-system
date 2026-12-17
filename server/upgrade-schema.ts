import { pool } from './db.js';
import { auditIndexSql, auditLogsSql } from './services/audit.js';
import { budgetDataUpgradeSql, budgetTablesSql } from './services/budget.js';
import { subscriptionTablesSql } from './services/subscriptions.js';
import { authRevocationsSql } from './services/authSchema.js';

/**
 * One-off, idempotent upgrade that adds yearly cycles and the developer role.
 * Everything is additive: no row is deleted and existing columns are untouched, so the previous
 * deployment keeps working while this runs. Run with `npm run db:upgrade`.
 *
 * Existing documents and vote sessions become the PREVIOUS cycle; a new, empty cycle starts as the current one.
 */
const PREVIOUS = { name: '2025/2026', start: '2025-09-01', end: '2026-08-31' };
const CURRENT = { name: '2026/2027', start: '2026-09-01' };
const DEVELOPER_ROLE = { id: 11, name: 'مطوّر' };
/** Read-only visitor from the General Union; it has no document permissions, so it can upload nothing. */
const OBSERVER_ROLE = { id: 14, name: 'مراقب من الاتحاد العام' };
/** The observer role (10) became the oversight committee: chair, deputy chair and rapporteur. */
const OVERSIGHT_ROLES = [
  { id: 10, name: 'رئيس لجنة الرقابة' },
  { id: 12, name: 'نائب رئيس لجنة الرقابة' },
  { id: 13, name: 'المقرر' },
];
/** Oversight members only upload reports (type 2): no proposals, statements, minutes or plans. */
const OVERSIGHT_DOC_TYPES = [2];

const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(authRevocationsSql);
  // Activity log (who did what); read by the developer in the admin console.
  await client.query(auditLogsSql);
  await client.query(auditIndexSql);
  // Budgets (student subscriptions, union treasury, ذي يزن, ارم and صندوق فزعة) per yearly cycle.
  for (const statement of budgetTablesSql) await client.query(statement);
  // Student subscriptions (each payment also creates a treasury income line).
  for (const statement of subscriptionTablesSql) await client.query(statement);
  // Five budgets: rename the treasury's advertising subscriptions and move student payment lines to their own budget.
  for (const statement of budgetDataUpgradeSql) await client.query(statement);

  await client.query(`CREATE TABLE IF NOT EXISTS "Cycles" (
    "CycleId" SERIAL PRIMARY KEY,
    "Name" text NOT NULL UNIQUE,
    "StartDate" date NOT NULL,
    "EndDate" date,
    "IsCurrent" boolean NOT NULL DEFAULT false,
    "CreatedAt" timestamptz NOT NULL DEFAULT NOW())`);
  // At most one current cycle, enforced by the database.
  await client.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS "Cycles_single_current" ON "Cycles" ("IsCurrent") WHERE "IsCurrent"`,
  );

  // Nullable on purpose: the previous app version inserts rows without a cycle until it is replaced.
  await client.query(
    'ALTER TABLE "Documents" ADD COLUMN IF NOT EXISTS "CycleId" integer REFERENCES "Cycles"("CycleId")',
  );
  await client.query(
    'ALTER TABLE "VoteSessions" ADD COLUMN IF NOT EXISTS "CycleId" integer REFERENCES "Cycles"("CycleId")',
  );
  // Vote type: oversight members vote on meeting sessions only. The default keeps every existing session a meeting.
  await client.query(`ALTER TABLE "VoteSessions" ADD COLUMN IF NOT EXISTS "Kind" text NOT NULL DEFAULT 'اجتماع'`);
  await client.query('CREATE INDEX IF NOT EXISTS "Documents_CycleId" ON "Documents" ("CycleId")');
  await client.query('CREATE INDEX IF NOT EXISTS "VoteSessions_CycleId" ON "VoteSessions" ("CycleId")');

  const existing = await client.query('SELECT count(*)::int AS count FROM "Cycles"');
  if (existing.rows[0].count === 0) {
    await client.query('INSERT INTO "Cycles" ("Name","StartDate","EndDate","IsCurrent") VALUES ($1,$2,$3,false)', [
      PREVIOUS.name,
      PREVIOUS.start,
      PREVIOUS.end,
    ]);
    await client.query('INSERT INTO "Cycles" ("Name","StartDate","IsCurrent") VALUES ($1,$2,true)', [
      CURRENT.name,
      CURRENT.start,
    ]);
    console.log(`Created cycles ${PREVIOUS.name} (previous) and ${CURRENT.name} (current).`);
  }

  // Everything created before cycles existed belongs to the earliest cycle.
  const first = (await client.query('SELECT "CycleId" FROM "Cycles" ORDER BY "StartDate" LIMIT 1')).rows[0].CycleId;
  const docs = await client.query('UPDATE "Documents" SET "CycleId"=$1 WHERE "CycleId" IS NULL', [first]);
  const votes = await client.query('UPDATE "VoteSessions" SET "CycleId"=$1 WHERE "CycleId" IS NULL', [first]);
  console.log(`Assigned ${docs.rowCount} documents and ${votes.rowCount} vote sessions to cycle ${first}.`);

  await client.query(
    'INSERT INTO "Roles" ("RoleId","RoleName") OVERRIDING SYSTEM VALUE VALUES ($1,$2) ON CONFLICT ("RoleId") DO NOTHING',
    [DEVELOPER_ROLE.id, DEVELOPER_ROLE.name],
  );

  await client.query(
    'INSERT INTO "Roles" ("RoleId","RoleName") OVERRIDING SYSTEM VALUE VALUES ($1,$2) ON CONFLICT ("RoleId") DO NOTHING',
    [OBSERVER_ROLE.id, OBSERVER_ROLE.name],
  );

  for (const role of OVERSIGHT_ROLES) {
    await client.query(
      `INSERT INTO "Roles" ("RoleId","RoleName") OVERRIDING SYSTEM VALUE VALUES ($1,$2)
        ON CONFLICT ("RoleId") DO UPDATE SET "RoleName"=EXCLUDED."RoleName"`,
      [role.id, role.name],
    );
    for (const docTypeId of OVERSIGHT_DOC_TYPES)
      await client.query(
        `INSERT INTO "RoleDocPerms" ("RoleId","DocTypeId") SELECT $1,$2
          WHERE NOT EXISTS (SELECT 1 FROM "RoleDocPerms" WHERE "RoleId"=$1 AND "DocTypeId"=$2)`,
        [role.id, docTypeId],
      );
  }

  // Narrow older installs that had granted the oversight roles more types.
  await client.query('DELETE FROM "RoleDocPerms" WHERE "RoleId" = ANY($1::int[]) AND "DocTypeId" <> ALL($2::int[])', [
    OVERSIGHT_ROLES.map(role => role.id),
    OVERSIGHT_DOC_TYPES,
  ]);

  await client.query('COMMIT');
  console.log('Schema upgrade complete.');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Schema upgrade failed and was rolled back:', error instanceof Error ? error.message : 'service error');
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
