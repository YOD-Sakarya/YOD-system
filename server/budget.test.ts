import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import { createApp } from './app.js';
import { config } from './config.js';
import type { query, transaction } from './db.js';
import { canManageBudget, canViewBudget, DEVELOPER_ROLE_ID, sessionVersion, type Actor } from './security.js';
import { budgetSummary, combineFunds, FUND_IDS, roundMoney } from './services/budget.js';

const storedHash = 'stored-password-hash';
const actor = (userId: number, roleId: number): Actor => ({
  userId,
  fullName: `User ${roleId}`,
  roleId,
  roleName: 'role',
});
const finance = actor(4, 4);
const president = actor(1, 1);
const secretary = actor(3, 3);
const oversight = actor(10, 10);
const developer = actor(11, DEVELOPER_ROLE_ID);
const member = actor(7, 7);
const cookieFor = (user: Actor) =>
  'yod_session=' +
  jwt.sign({ sub: String(user.userId), ver: sessionVersion(storedHash) }, config.jwtSecret, {
    issuer: 'yod-express',
    audience: 'yod-react',
    expiresIn: '1m',
  });

type Call = { sql: string; values: unknown[] };

async function withActor(
  user: Actor,
  run: (base: string, calls: Call[]) => Promise<void>,
  handler: (sql: string, values: unknown[]) => unknown[] = () => [],
  tx?: typeof transaction,
) {
  const calls: Call[] = [];
  const database = (async (sql: string, values: unknown[] = []) => {
    calls.push({ sql, values });
    if (sql.includes('WHERE u."UserId"=$1')) return [{ ...user, passwordHash: storedHash }];
    return handler(sql, values);
  }) as unknown as typeof query;
  // Without a scripted transaction, a transaction's client sends its statements to the same fake database.
  const viaDatabase = (async (work: (client: unknown) => unknown) =>
    work({
      query: async (sql: string, values: unknown[] = []) => {
        const rows = (await database(sql, values)) as unknown[];
        return { rows, rowCount: rows.length };
      },
    })) as unknown as typeof transaction;
  const server = createApp({ authProvider: 'legacy', query: database, transaction: tx ?? viaDatabase }).listen(
    0,
    '127.0.0.1',
  );
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server address');
  try {
    await run(`http://127.0.0.1:${address.port}`, calls);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

const budgetHandler = (sql: string) => {
  if (sql.includes('FROM "Cycles" WHERE "IsCurrent"')) return [{ id: 2 }];
  if (sql.includes('SELECT "Name" AS name FROM "Cycles"')) return [{ name: '2026/2027' }];
  if (sql.includes('INSERT INTO "BudgetTransactions"')) return [{ id: 9 }];
  if (sql.includes('AS balance')) return [{ balance: 1000000 }];
  return [];
};
const entry = {
  fund: 'union',
  kind: 'income',
  amount: 150.5,
  category: 'اشتراكات إعلانية',
  description: '',
  txDate: '2026-11-01',
};

test('budget access rules: seven roles see it, only the financial officer changes it', () => {
  for (const user of [finance, president, secretary, oversight, developer]) assert.equal(canViewBudget(user), true);
  assert.equal(canViewBudget(member), false);
  assert.equal(canManageBudget(finance), true);
  // The developer only looks.
  for (const user of [developer, president, secretary, oversight]) assert.equal(canManageBudget(user), false);
});

test('members cannot open the budget, its receipts or the totals', async () => {
  await withActor(
    member,
    async (base, calls) => {
      for (const path of ['/api/budget', '/api/budget/transactions/3/view', '/api/budget/transactions/3/download']) {
        const response = await fetch(base + path, { headers: { Cookie: cookieFor(member) } });
        assert.equal(response.status, 403, path);
      }
      assert.equal(calls.filter(call => call.sql.includes('Budget')).length, 0);
    },
    budgetHandler,
  );
});

test('the president, oversight and the developer can read the budget', async () => {
  for (const user of [president, oversight, developer, finance]) {
    await withActor(
      user,
      async base => {
        const response = await fetch(base + '/api/budget', { headers: { Cookie: cookieFor(user) } });
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.cycleName, '2026/2027');
        assert.equal(body.isCurrent, true);
      },
      budgetHandler,
    );
  }
});

test('only the financial officer records money; the developer and others are refused before any upload is read', async () => {
  for (const user of [developer, president, oversight, member]) {
    await withActor(
      user,
      async (base, calls) => {
        const headers = { Cookie: cookieFor(user), Origin: base, 'Content-Type': 'application/json' };
        const add = await fetch(base + '/api/budget/transactions', {
          method: 'POST',
          headers,
          body: JSON.stringify(entry),
        });
        assert.equal(add.status, 403);
        const remove = await fetch(base + '/api/budget/transactions/5', { method: 'DELETE', headers });
        assert.equal(remove.status, 403);
        const edit = await fetch(base + '/api/budget/transactions/5', {
          method: 'PUT',
          headers,
          body: JSON.stringify(entry),
        });
        assert.equal(edit.status, 403);
        const opening = await fetch(base + '/api/budget/opening', {
          method: 'PUT',
          headers,
          body: JSON.stringify({ fund: 'aram', amount: 5 }),
        });
        assert.equal(opening.status, 403);
        assert.equal(
          calls.filter(call => /INSERT INTO "Budget|DELETE FROM "Budget|UPDATE "Budget/.test(call.sql)).length,
          0,
        );
      },
      budgetHandler,
    );
  }
});

test('the financial officer adds an entry; categories, dates and amounts are validated', async () => {
  await withActor(
    finance,
    async (base, calls) => {
      const headers = { Cookie: cookieFor(finance), Origin: base, 'Content-Type': 'application/json' };
      const post = (body: object) =>
        fetch(base + '/api/budget/transactions', { method: 'POST', headers, body: JSON.stringify(body) });
      assert.equal((await post({ ...entry, category: 'مواصلات' })).status, 400); // spending category on income
      assert.equal((await post({ ...entry, amount: 0 })).status, 400);
      assert.equal((await post({ ...entry, amount: 1.234 })).status, 400);
      assert.equal((await post({ ...entry, fund: 'other' })).status, 400);
      assert.equal((await post({ ...entry, txDate: '2999-01-01' })).status, 400);
      assert.equal(calls.filter(call => call.sql.includes('INSERT INTO "BudgetTransactions"')).length, 0);
      assert.equal((await post(entry)).status, 201);
      const insert = calls.find(call => call.sql.includes('INSERT INTO "BudgetTransactions"'));
      assert.deepEqual(insert?.values.slice(0, 7), [2, 'union', 'income', 150.5, 'اشتراكات إعلانية', '', '2026-11-01']);
      assert.equal(insert?.values[7], null); // no attachment
      assert.equal(insert?.values[8], finance.userId);
      assert.equal(insert?.values[9], 'TRY'); // lira unless the entry says otherwise
      assert.ok(calls.some(call => call.sql.includes('INSERT INTO "AuditLogs"') && call.values[3] === 'budget.add'));
      // Spending uses its own list, which includes «أخرى».
      assert.equal((await post({ ...entry, kind: 'expense', category: 'أخرى' })).status, 201);
      // The three newer budgets accept entries too.
      for (const fund of ['dhiyazan', 'aram']) assert.equal((await post({ ...entry, fund })).status, 201);
      // The four other budgets also keep dollars, as a separate balance; an unknown currency is refused.
      for (const fund of ['union', 'dhiyazan', 'aram', 'faza']) {
        assert.equal((await post({ ...entry, fund, currency: 'USD' })).status, 201);
        assert.equal(
          calls.filter(call => call.sql.includes('INSERT INTO "BudgetTransactions"')).at(-1)?.values[9],
          'USD',
        );
      }
      assert.equal((await post({ ...entry, currency: 'EUR' })).status, 400);
      // The student subscriptions budget only takes named student payments (from the subscriptions page), in lira.
      assert.equal((await post({ ...entry, fund: 'subs', currency: 'USD' })).status, 400);
      const inserts = () => calls.filter(call => call.sql.includes('INSERT INTO "BudgetTransactions"')).length;
      const before = inserts();
      assert.equal((await post({ ...entry, fund: 'subs' })).status, 400);
      assert.equal((await post({ ...entry, fund: 'subs', kind: 'expense', category: 'أخرى' })).status, 400);
      assert.equal(inserts(), before);
      // The old name «اشتراكات» is now «اشتراكات إعلانية»; student subscriptions come from their own page.
      assert.equal((await post({ ...entry, category: 'اشتراكات' })).status, 400);
    },
    budgetHandler,
  );
});

test('entries of a finished year cannot be deleted', async () => {
  await withActor(
    finance,
    async base => {
      const response = await fetch(base + '/api/budget/transactions/5', {
        method: 'DELETE',
        headers: { Cookie: cookieFor(finance), Origin: base },
      });
      assert.equal(response.status, 403);
    },
    sql => {
      if (sql.includes('FROM "Cycles" WHERE "IsCurrent"')) return [{ id: 2 }];
      if (sql.includes('FROM "BudgetTransactions" WHERE "TransactionId"'))
        return [{ cycleId: 1, fund: 'union', kind: 'income', amount: 10, category: 'دعم', txDate: '2025-10-01' }];
      return [];
    },
  );
});

const editHandler =
  (row: Record<string, unknown>, linked = false) =>
  (sql: string) => {
    if (sql.includes('FROM "Cycles" WHERE "IsCurrent"')) return [{ id: 2 }];
    if (sql.includes('FROM "BudgetTransactions" WHERE "TransactionId"')) return [row];
    if (sql.includes('FROM "SubscriptionPayments" WHERE "BudgetTransactionId"'))
      return linked ? [{ '?column?': 1 }] : [];
    if (sql.includes('AS balance')) return [{ balance: 1000000 }];
    return [];
  };
const storedEntry = {
  cycleId: 2,
  fund: 'union',
  kind: 'income',
  amount: 100,
  category: 'دعم',
  description: '',
  txDate: '2026-10-01',
  filePath: 'https://example.invalid/receipt.pdf',
};

test('the financial officer edits any field of an entry; the receipt is kept unless replaced or removed', async () => {
  await withActor(
    finance,
    async (base, calls) => {
      const headers = { Cookie: cookieFor(finance), Origin: base, 'Content-Type': 'application/json' };
      const put = (body: object) =>
        fetch(base + '/api/budget/transactions/5', { method: 'PUT', headers, body: JSON.stringify(body) });
      assert.equal((await put({ ...entry, category: 'مواصلات' })).status, 400);
      assert.equal((await put({ ...entry, txDate: '2999-01-01' })).status, 400);
      assert.equal((await put({ ...entry, fund: 'subs' })).status, 400); // student money comes only from payments
      assert.equal(calls.filter(call => call.sql.includes('UPDATE "BudgetTransactions"')).length, 0);

      const moved = { ...entry, fund: 'aram', kind: 'expense', amount: 75.25, category: 'ضيافة', description: 'قهوة' };
      assert.equal((await put(moved)).status, 200);
      const update = calls.find(call => call.sql.includes('UPDATE "BudgetTransactions"'));
      assert.deepEqual(update?.values, [
        5,
        'aram',
        'expense',
        75.25,
        'ضيافة',
        'قهوة',
        '2026-11-01',
        storedEntry.filePath,
        4,
        'TRY',
      ]);
      // An entry typed in the wrong currency is corrected by editing it.
      assert.equal((await put({ ...moved, currency: 'USD' })).status, 200);
      assert.equal(calls.filter(call => call.sql.includes('UPDATE "BudgetTransactions"')).at(-1)?.values[9], 'USD');
      const log = calls.find(call => call.sql.includes('INSERT INTO "AuditLogs"') && call.values[3] === 'budget.edit');
      assert.ok(log);
      assert.equal(JSON.parse(String(log.values[7])).before.amount, 100);

      assert.equal((await put({ ...entry, removeFile: 'true' })).status, 200);
      const updates = calls.filter(call => call.sql.includes('UPDATE "BudgetTransactions"'));
      assert.equal(updates.at(-1)?.values[7], null);
    },
    editHandler(storedEntry),
  );
});

test('entries of a finished year and subscription lines cannot be edited from the budget page', async () => {
  const attempt = async (row: Record<string, unknown>, linked: boolean, expected: number) =>
    withActor(
      finance,
      async (base, calls) => {
        const response = await fetch(base + '/api/budget/transactions/5', {
          method: 'PUT',
          headers: { Cookie: cookieFor(finance), Origin: base, 'Content-Type': 'application/json' },
          body: JSON.stringify(entry),
        });
        assert.equal(response.status, expected);
        assert.equal(calls.filter(call => call.sql.includes('UPDATE "BudgetTransactions"')).length, 0);
      },
      editHandler(row, linked),
    );
  await attempt({ ...storedEntry, cycleId: 1 }, false, 403);
  await attempt(storedEntry, true, 409);
});

test('the financial officer sets the opening balance of any budget in the current year', async () => {
  await withActor(
    finance,
    async (base, calls) => {
      const headers = { Cookie: cookieFor(finance), Origin: base, 'Content-Type': 'application/json' };
      const put = (body: object) =>
        fetch(base + '/api/budget/opening', { method: 'PUT', headers, body: JSON.stringify(body) });
      assert.equal((await put({ fund: 'other', amount: 1 })).status, 400);
      assert.equal((await put({ fund: 'aram', amount: 1.234 })).status, 400);
      assert.equal((await put({ fund: 'dhiyazan', amount: 1250.5 })).status, 200);
      const upsert = calls.find(call => call.sql.includes('INSERT INTO "BudgetOpening"'));
      assert.match(upsert!.sql, /ON CONFLICT/);
      assert.deepEqual(upsert?.values, [2, 'dhiyazan', 1250.5]);
      assert.match(upsert!.sql, /\("CycleId","Fund","Amount"\)/);
      // The dollar opening is its own amount; student subscriptions have none.
      assert.equal((await put({ fund: 'faza', currency: 'USD', amount: 300 })).status, 200);
      const dollars = calls.filter(call => call.sql.includes('INSERT INTO "BudgetOpening"')).at(-1);
      assert.match(dollars!.sql, /\("CycleId","Fund","AmountUsd"\)/);
      assert.match(dollars!.sql, /SET "AmountUsd"=EXCLUDED."AmountUsd"/);
      assert.deepEqual(dollars?.values, [2, 'faza', 300]);
      assert.equal((await put({ fund: 'subs', currency: 'USD', amount: 1 })).status, 400);
      assert.ok(
        calls.some(call => call.sql.includes('INSERT INTO "AuditLogs"') && call.values[3] === 'budget.opening'),
      );
    },
    sql => {
      if (sql.includes('FROM "Cycles" WHERE "IsCurrent"')) return [{ id: 2 }];
      if (sql.includes('FROM "BudgetOpening"')) return [{ amount: 0 }];
      return [];
    },
  );
});

test('a year with financial records cannot be deleted by the developer', async () => {
  const tx = (async (work: (client: unknown) => unknown) =>
    work({
      query: async (sql: string) => {
        if (sql.includes('FROM "Cycles" WHERE "CycleId"')) return { rows: [{ Name: '2025/2026', IsCurrent: false }] };
        if (sql.includes('count(*)')) return { rows: [{ n: 2 }] };
        if (sql.includes('FROM "BudgetTransactions"')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
    })) as unknown as typeof transaction;
  await withActor(
    developer,
    async base => {
      const response = await fetch(base + '/api/cycles/1', {
        method: 'DELETE',
        headers: { Cookie: cookieFor(developer), Origin: base, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: '2025/2026' }),
      });
      assert.equal(response.status, 409);
    },
    budgetHandler,
    tx,
  );
});

test('a new year stores an opening balance for each of the five budgets', async () => {
  const inserted: unknown[][] = [];
  const tx = (async (work: (client: unknown) => unknown) =>
    work({
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.includes('FROM "Cycles" WHERE "IsCurrent"')) return { rows: [{ CycleId: 1, start: '2025-09-01' }] };
        if (sql.includes('INSERT INTO "Cycles"')) return { rows: [{ id: 3 }] };
        if (sql.includes('INSERT INTO "BudgetOpening"')) inserted.push(values);
        return { rows: [], rowCount: 0 };
      },
    })) as unknown as typeof transaction;
  await withActor(
    developer,
    async base => {
      const headers = { Cookie: cookieFor(developer), Origin: base, 'Content-Type': 'application/json' };
      const post = (body: object) =>
        fetch(base + '/api/cycles', { method: 'POST', headers, body: JSON.stringify(body) });
      assert.equal((await post({ name: '2027/2028', startDate: '2027-09-01' })).status, 400);
      assert.equal((await post({ name: '2027/2028', startDate: '2027-09-01', openings: { union: 'x' } })).status, 400);
      // Student subscriptions have no dollar side.
      const subsDollars = { name: '2027/2028', startDate: '2027-09-01', openings: {}, openingsUsd: { subs: 5 } };
      assert.equal((await post(subsDollars)).status, 400);
      const ok = await post({
        name: '2027/2028',
        startDate: '2027-09-01',
        openings: { union: 4396.52, faza: 45067.89, aram: 10 },
        openingsUsd: { union: 120, faza: 50.5 },
      });
      assert.equal(ok.status, 201);
      // Every budget gets a row; the ones left out start at zero.
      assert.deepEqual(inserted, [
        [3, 'subs', 0, 0],
        [3, 'union', 4396.52, 120],
        [3, 'dhiyazan', 0, 0],
        [3, 'aram', 10, 0],
        [3, 'faza', 45067.89, 50.5],
      ]);
    },
    budgetHandler,
    tx,
  );
});

test('totals add opening and income, subtract spending and round to two decimals', async () => {
  const summary = await budgetSummary(
    (async () => [
      { fund: 'union', currency: 'TRY', opening: 4396.52, income: 0.1 + 0.2, expense: 100 },
      { fund: 'union', currency: 'USD', opening: 20, income: 5, expense: 0 },
      { fund: 'faza', currency: 'TRY', opening: 45067.89, income: 0, expense: 0 },
    ]) as unknown as typeof query,
    2,
  );
  assert.equal(summary[0].balance, 4296.82);
  assert.equal(summary[0].income, 0.3);
  assert.equal(summary[1].currency, 'USD');
  assert.equal(summary[1].balance, 25);
  assert.equal(summary[2].label, 'صندوق فزعة');
  assert.equal(roundMoney(1.005 + 1.005), 2.01);
});

test('five budgets, and the combined total leaves out صندوق فزعة', () => {
  assert.deepEqual(FUND_IDS, ['subs', 'union', 'dhiyazan', 'aram', 'faza']);
  const fund = (id: (typeof FUND_IDS)[number], balance: number, currency: 'TRY' | 'USD' = 'TRY') => ({
    fund: id,
    label: id,
    currency,
    opening: balance,
    income: 0.1,
    expense: 0.2,
    balance,
  });
  const funds = [
    fund('subs', 100),
    fund('union', 4296.82),
    fund('union', 300, 'USD'),
    fund('dhiyazan', 0.1),
    fund('aram', 0.2),
    fund('aram', 25.5, 'USD'),
    fund('faza', 45067.89),
    fund('faza', 999, 'USD'),
  ];
  const total = combineFunds(funds, 'TRY');
  assert.equal(total.balance, 4397.12);
  assert.equal(total.income, 0.4);
  assert.equal(total.expense, 0.8);
  // Dollars are totalled apart, never added to lira, and صندوق فزعة stays out.
  assert.equal(combineFunds(funds, 'USD').balance, 325.5);
});

test('a budget never goes below zero, in lira or in dollars', async () => {
  // What is left in each budget and currency, leaving out the entry being changed.
  const left: Record<string, number> = { 'union:TRY': 5000, 'union:USD': 40, 'aram:TRY': 0 };
  let stored: Record<string, unknown> = {};
  await withActor(
    finance,
    async (base, calls) => {
      const send = (method: string, path: string, body?: object) =>
        fetch(base + '/api/budget/transactions' + path, {
          method,
          headers: { Cookie: cookieFor(finance), Origin: base, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        });
      const spend = { ...entry, kind: 'expense', category: 'أنشطة' };
      const writes = () =>
        calls.filter(call =>
          /INSERT INTO "BudgetTransactions"|UPDATE "BudgetTransactions"|DELETE FROM "BudgetTransactions"/.test(
            call.sql,
          ),
        ).length;
      // 6,000 ₺ from 5,000 ₺ is refused, with what is left in the message; 5,000 ₺ exactly is fine.
      const refused = await send('POST', '', { ...spend, amount: 6000 });
      assert.equal(refused.status, 400);
      assert.match((await refused.json()).message, /الرصيد لا يكفي.*5,000\.00 ₺/);
      assert.equal(writes(), 0);
      assert.equal((await send('POST', '', { ...spend, amount: 5000 })).status, 201);
      // The same in dollars, which are counted on their own.
      assert.equal((await send('POST', '', { ...spend, currency: 'USD', amount: 40.01 })).status, 400);
      assert.equal((await send('POST', '', { ...spend, currency: 'USD', amount: 40 })).status, 201);
      // Income is always allowed.
      assert.equal((await send('POST', '', { ...entry, fund: 'aram', amount: 10 })).status, 201);
      // Raising a stored 100 ₺ expense to 6,000 ₺ (5,000 ₺ left without it) is refused; 5,100 ₺ is fine.
      stored = { cycleId: 2, fund: 'union', currency: 'TRY', kind: 'expense', amount: 100, category: 'أنشطة' };
      assert.equal((await send('PUT', '/5', { ...spend, amount: 6000 })).status, 400);
      assert.equal((await send('PUT', '/5', { ...spend, amount: 5000 })).status, 200);
      // Moving a spent income out of the budget, or deleting it, would leave its budget below zero.
      left['aram:TRY'] = -50;
      stored = { cycleId: 2, fund: 'aram', currency: 'TRY', kind: 'income', amount: 100, category: 'دعم' };
      assert.equal((await send('PUT', '/5', { ...entry, fund: 'union' })).status, 400);
      const before = writes();
      assert.equal((await send('DELETE', '/5')).status, 400);
      assert.equal(writes(), before);
      // The checks run under a lock for the year, so two entries saved together cannot both pass.
      assert.ok(calls.some(call => call.sql.includes('pg_advisory_xact_lock') && call.values[0] === 'budget:2'));
    },
    (sql: string, values: unknown[]) => {
      if (sql.includes('FROM "Cycles" WHERE "IsCurrent"')) return [{ id: 2 }];
      if (sql.includes('INSERT INTO "BudgetTransactions"')) return [{ id: 9 }];
      if (sql.includes('AS balance')) return [{ balance: left[`${values[1]}:${values[2]}`] ?? 0 }];
      if (sql.includes('FROM "BudgetTransactions" WHERE "TransactionId"')) return [stored];
      return [];
    },
  );
});
