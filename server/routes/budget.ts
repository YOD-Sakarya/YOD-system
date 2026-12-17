import { Router, type RequestHandler } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import type { AppContext } from '../http/context.js';
import { fail, HttpError, id } from '../http/errors.js';
import { canManageBudget, canViewBudget } from '../security.js';
import {
  budgetSummary,
  categoriesFor,
  CURRENCIES,
  CURRENCY_IDS,
  FUND_IDS,
  fundHasCurrency,
  openingColumn,
  overdraftMessage,
  FUNDS,
  roundMoney,
  TRANSACTION_KINDS,
  type Currency,
  type Fund,
} from '../services/budget.js';
import { ARCHIVED_MESSAGE, getCurrentCycleId } from '../services/cycles.js';
import { saveFile, sendDocument, upload } from '../services/storage.js';

const money = z.coerce
  .number()
  .finite()
  .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'المبلغ بكسرين عشريين على الأكثر.');
const transactionSchema = z.object({
  fund: z.enum(FUND_IDS),
  currency: z.enum(CURRENCY_IDS).default('TRY'),
  kind: z.enum(TRANSACTION_KINDS),
  amount: money.refine(value => value > 0 && value <= 1e9, 'أدخل مبلغًا أكبر من صفر.'),
  category: z.string().trim().min(1).max(60),
  description: z.string().trim().max(500).default(''),
  txDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
/** An edit sends the same fields; removeFile drops the receipt (a new file replaces it). */
const editSchema = transactionSchema.extend({ removeFile: z.enum(['true', 'false']).default('false') });
const openingSchema = z.object({
  fund: z.enum(FUND_IDS),
  currency: z.enum(CURRENCY_IDS).default('TRY'),
  amount: money.refine(value => Math.abs(value) <= 1e9, 'المبلغ كبير جدًا.'),
});

/** Budget, category, date and future-date rules shared by adding and editing an entry. */
function checkEntry(body: z.infer<typeof transactionSchema>) {
  // The student subscriptions budget lives on the subscriptions page: its money comes only from named student payments.
  if (body.fund === 'subs') fail(400, 'ميزانية اشتراكات الطلاب تُدار من صفحة الاشتراكات باسم كل طالب.');
  if (!fundHasCurrency(body.fund, body.currency)) fail(400, 'هذه الميزانية بالليرة فقط.');
  if (!categoriesFor(body.kind).includes(body.category)) fail(400, 'اختر تصنيفًا من القائمة.');
  if (Number.isNaN(Date.parse(body.txDate))) fail(400, 'التاريخ غير صالح.');
  if (body.txDate > new Date().toISOString().slice(0, 10)) fail(400, 'لا يمكن تسجيل حركة بتاريخ في المستقبل.');
}

type Client = pg.PoolClient;
const signed = (kind: string, amount: number) => (kind === 'income' ? amount : -amount);

/**
 * Money changes of one year run one at a time (a lock per year), so two entries saved at the same moment cannot both
 * spend the same balance.
 */
const lockYear = (client: Client, cycleId: number) =>
  client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`budget:${cycleId}`]);

/** What is left in one budget and currency this year, leaving out one entry (the one being changed). */
async function balanceOf(client: Client, cycleId: number, fund: Fund, currency: Currency, without: number | null) {
  const { rows } = await client.query(
    `SELECT (COALESCE((SELECT ${openingColumn(currency)} FROM "BudgetOpening" WHERE "CycleId"=$1 AND "Fund"=$2),0)
        + COALESCE((SELECT SUM(CASE WHEN "Kind"='income' THEN "Amount" ELSE -"Amount" END) FROM "BudgetTransactions"
            WHERE "CycleId"=$1 AND "Fund"=$2 AND "Currency"=$3 AND ($4::int IS NULL OR "TransactionId"<>$4)),0))::float8 AS balance`,
    [cycleId, fund, currency, without],
  );
  return Number(rows[0]?.balance ?? 0);
}

type Effect = { fund: Fund; currency: Currency; kind: string; amount: number };
/**
 * Refuses a change (adding, editing or deleting an entry) that would take any budget it touches below zero: `before` is
 * the entry as stored (none when adding), `after` the entry as it will be (none when deleting).
 */
async function refuseOverdraft(
  client: Client,
  cycleId: number,
  entryId: number | null,
  before: Effect | null,
  after: Effect | null,
) {
  const touched = [before, after].filter((item): item is Effect => !!item);
  const keys = [...new Map(touched.map(item => [`${item.fund}:${item.currency}`, item])).values()];
  for (const { fund, currency } of keys) {
    const rest = await balanceOf(client, cycleId, fund, currency, entryId);
    const share = (item: Effect | null) =>
      item && item.fund === fund && item.currency === currency ? signed(item.kind, item.amount) : 0;
    const message = overdraftMessage(FUNDS[fund], currency, rest + share(before), rest + share(after));
    if (message) fail(400, message);
  }
}

const formatAmount = (value: number, currency: keyof typeof CURRENCIES = 'TRY') =>
  `${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 }).format(value)} ${CURRENCIES[currency]}`;

/**
 * The union's five budgets (see FUNDS), kept per year. The president, secretary general, financial officer, oversight
 * committee, observer and developer can see them and their receipts; only the financial officer records, edits or
 * deletes money in or out, and sets the current year's opening balances. The developer only looks (and types the
 * opening balances when creating a year). Finished years are read-only for everyone.
 */
export function budgetRoutes({ query, transaction, audit }: AppContext) {
  const router = Router();
  const finance: RequestHandler = (req, _res, next) =>
    next(canManageBudget(req.actor) ? undefined : new HttpError(403, 'تسجيل الدخل والمصروف متاح للمسؤول المالي فقط.'));
  router.use((req, _res, next) =>
    next(
      canViewBudget(req.actor)
        ? undefined
        : new HttpError(403, 'الميزانية متاحة للرئيس والأمين العام والمسؤول المالي ولجنة الرقابة فقط.'),
    ),
  );

  router.get('/', async (req, res) => {
    const current = await getCurrentCycleId(query);
    const cycleId = req.query.cycleId ? id(req.query.cycleId) : current;
    const [cycle] = await query('SELECT "Name" AS name FROM "Cycles" WHERE "CycleId"=$1', [cycleId]);
    if (!cycle) fail(404, 'العام غير موجود.');
    const transactions = await query(
      `SELECT t."TransactionId" AS id, t."Fund" AS fund, t."Currency" AS currency, t."Kind" AS kind, t."Amount"::float8 AS amount,
          t."Category" AS category, t."Description" AS description, t."TxDate"::text AS "txDate",
          t."CreatedAt" AS "createdAt", u."FullName" AS "createdByName", (t."FilePath" IS NOT NULL) AS "hasAttachment",
          t."UpdatedAt" AS "updatedAt",
          EXISTS (SELECT 1 FROM "SubscriptionPayments" sp WHERE sp."BudgetTransactionId"=t."TransactionId") AS "fromSubscription"
        FROM "BudgetTransactions" t JOIN "Users" u ON u."UserId"=t."CreatedByUserId"
        WHERE t."CycleId"=$1 ORDER BY t."TxDate" DESC, t."TransactionId" DESC LIMIT 2000`,
      [cycleId],
    );
    res.set('Cache-Control', 'no-store').json({
      cycleId,
      cycleName: cycle.name,
      isCurrent: cycleId === current,
      funds: await budgetSummary(query, cycleId),
      transactions,
    });
  });

  // The role check runs before the upload is read, so nobody else can make the server accept a file.
  router.post('/transactions', finance, upload.single('file'), async (req, res) => {
    const body = transactionSchema.parse(req.body);
    checkEntry(body);
    const cycleId = await getCurrentCycleId(query);
    // Checked before the receipt is stored, then again (under the lock) when saving.
    await transaction(async client => refuseOverdraft(client, cycleId, null, null, body));
    const filePath = req.file ? await saveFile(req.file) : null;
    const created = await transaction(async client => {
      await lockYear(client, cycleId);
      await refuseOverdraft(client, cycleId, null, null, body);
      const { rows } = await client.query(
        `INSERT INTO "BudgetTransactions" ("CycleId","Fund","Kind","Amount","Category","Description","TxDate","FilePath","CreatedByUserId","Currency")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING "TransactionId" AS id`,
        [
          cycleId,
          body.fund,
          body.kind,
          body.amount,
          body.category,
          body.description,
          body.txDate,
          filePath,
          req.actor.userId,
          body.currency,
        ],
      );
      return rows[0];
    });
    await audit(req, {
      action: 'budget.add',
      targetType: 'budget',
      targetId: created.id,
      summary: `${body.kind === 'income' ? 'سجّل دخلًا' : 'سجّل مصروفًا'} ${formatAmount(body.amount, body.currency)} في ${FUNDS[body.fund]} (${body.category})`,
      details: { ...body, hasAttachment: Boolean(filePath) },
    });
    res.status(201).json({ transactionId: created.id });
  });

  /** Corrects an entry of the current year: amount, date, budget, kind, category, note or receipt. */
  router.put('/transactions/:id', finance, upload.single('file'), async (req, res) => {
    const transactionId = id(req.params.id);
    const body = editSchema.parse(req.body);
    checkEntry(body);
    const cycleId = await getCurrentCycleId(query);
    const [row] = await query(
      `SELECT "CycleId" AS "cycleId","Fund" AS fund,"Currency" AS currency,"Kind" AS kind,"Amount"::float8 AS amount,
          "Category" AS category,"Description" AS description,"TxDate"::text AS "txDate","FilePath" AS "filePath"
        FROM "BudgetTransactions" WHERE "TransactionId"=$1`,
      [transactionId],
    );
    if (!row) fail(404, 'الحركة غير موجودة.');
    if (row.cycleId !== cycleId) fail(403, ARCHIVED_MESSAGE);
    const linked = await query('SELECT 1 FROM "SubscriptionPayments" WHERE "BudgetTransactionId"=$1', [transactionId]);
    if (linked.length) fail(409, 'هذه الحركة اشتراك طالب. عدّلها من لوحة الاشتراكات.');
    await transaction(async client => refuseOverdraft(client, cycleId, transactionId, row as Effect, body));
    const filePath = req.file ? await saveFile(req.file) : body.removeFile === 'true' ? null : row.filePath;
    await transaction(async client => {
      await lockYear(client, cycleId);
      await refuseOverdraft(client, cycleId, transactionId, row as Effect, body);
      await client.query(
        `UPDATE "BudgetTransactions" SET "Fund"=$2,"Kind"=$3,"Amount"=$4,"Category"=$5,"Description"=$6,"TxDate"=$7,
          "FilePath"=$8,"UpdatedAt"=NOW(),"UpdatedByUserId"=$9,"Currency"=$10 WHERE "TransactionId"=$1`,
        [
          transactionId,
          body.fund,
          body.kind,
          body.amount,
          body.category,
          body.description,
          body.txDate,
          filePath,
          req.actor.userId,
          body.currency,
        ],
      );
    });
    await audit(req, {
      action: 'budget.edit',
      targetType: 'budget',
      targetId: transactionId,
      summary: `عدّل ${body.kind === 'income' ? 'دخلًا' : 'مصروفًا'} في ${FUNDS[body.fund]}: ${formatAmount(row.amount, row.currency)} ← ${formatAmount(body.amount, body.currency)} (${body.category})`,
      details: {
        before: {
          fund: row.fund,
          currency: row.currency,
          kind: row.kind,
          amount: row.amount,
          category: row.category,
          description: row.description,
          txDate: row.txDate,
          hasAttachment: Boolean(row.filePath),
        },
        after: { ...body, removeFile: undefined, hasAttachment: Boolean(filePath) },
      },
    });
    res.json({ transactionId });
  });

  /** The financial officer sets or corrects what each budget held in one currency when the current year began. */
  router.put('/opening', finance, async (req, res) => {
    const body = openingSchema.parse(req.body);
    if (!fundHasCurrency(body.fund, body.currency)) fail(400, 'هذه الميزانية بالليرة فقط.');
    const column = openingColumn(body.currency);
    const cycleId = await getCurrentCycleId(query);
    const [previous] = await query(
      `SELECT ${column}::float8 AS amount FROM "BudgetOpening" WHERE "CycleId"=$1 AND "Fund"=$2`,
      [cycleId, body.fund],
    );
    const amount = roundMoney(body.amount);
    // A new row starts with 0 in the other currency; an existing row keeps it.
    await query(
      `INSERT INTO "BudgetOpening" ("CycleId","Fund",${column}) VALUES ($1,$2,$3)
        ON CONFLICT ("CycleId","Fund") DO UPDATE SET ${column}=EXCLUDED.${column}`,
      [cycleId, body.fund, amount],
    );
    const before = roundMoney(Number(previous?.amount ?? 0));
    await audit(req, {
      action: 'budget.opening',
      targetType: 'budget',
      targetId: cycleId,
      summary: `غيّر الرصيد الافتتاحي لـ${FUNDS[body.fund as Fund]}: ${formatAmount(before, body.currency)} ← ${formatAmount(amount, body.currency)}`,
      details: { fund: body.fund, currency: body.currency, before, after: amount },
    });
    res.json({ fund: body.fund, currency: body.currency, amount });
  });

  router.delete('/transactions/:id', finance, async (req, res) => {
    const transactionId = id(req.params.id);
    const cycleId = await getCurrentCycleId(query);
    const [row] = await query(
      `SELECT "CycleId" AS "cycleId","Fund" AS fund,"Currency" AS currency,"Kind" AS kind,"Amount"::float8 AS amount,
          "Category" AS category,"TxDate"::text AS "txDate","FilePath" IS NOT NULL AS "hasAttachment" FROM "BudgetTransactions" WHERE "TransactionId"=$1`,
      [transactionId],
    );
    if (!row) fail(404, 'الحركة غير موجودة.');
    if (row.cycleId !== cycleId) fail(403, ARCHIVED_MESSAGE);
    const linked = await query('SELECT 1 FROM "SubscriptionPayments" WHERE "BudgetTransactionId"=$1', [transactionId]);
    if (linked.length) fail(409, 'هذه الحركة اشتراك طالب. احذفها من لوحة الاشتراكات.');
    // Removing an income that was already spent would leave the budget below zero.
    await transaction(async client => {
      await lockYear(client, cycleId);
      await refuseOverdraft(client, cycleId, transactionId, row as Effect, null);
      await client.query('DELETE FROM "BudgetTransactions" WHERE "TransactionId"=$1', [transactionId]);
    });
    // Cloud receipts are kept for recovery, like documents: removing the row does not destroy the remote file.
    await audit(req, {
      action: 'budget.delete',
      targetType: 'budget',
      targetId: transactionId,
      summary: `حذف ${row.kind === 'income' ? 'دخلًا' : 'مصروفًا'} ${formatAmount(row.amount, row.currency)} من ${FUNDS[row.fund as keyof typeof FUNDS]} (${row.category})`,
      details: row,
    });
    res.sendStatus(204);
  });

  /** Same visibility as the budget itself: receipts never reach anyone who cannot see the amounts. */
  async function sendAttachment(
    req: Parameters<RequestHandler>[0],
    res: Parameters<RequestHandler>[1],
    inline: boolean,
  ) {
    const [row] = await query(
      'SELECT "TransactionId" AS id,"FilePath" AS "filePath","TxDate"::text AS "txDate" FROM "BudgetTransactions" WHERE "TransactionId"=$1',
      [id(req.params.id)],
    );
    if (!row?.filePath) fail(404, 'لا يوجد مرفق لهذه الحركة.');
    await audit(req, {
      action: 'budget.attachment',
      targetType: 'budget',
      targetId: row.id,
      summary: `${inline ? 'عرض' : 'نزّل'} مرفق حركة مالية بتاريخ ${row.txDate}`,
    });
    await sendDocument(res, { FilePath: row.filePath, Title: `مرفق-${row.txDate}-${row.id}` }, { inline });
  }
  router.get('/transactions/:id/download', (req, res) => sendAttachment(req, res, false));
  router.get('/transactions/:id/view', (req, res) => sendAttachment(req, res, true));

  return router;
}
