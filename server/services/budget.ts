import type { query as databaseQuery } from '../db.js';

/**
 * The five budgets the union keeps, in the order people read them. Their ids are stored in the database; the labels
 * are what people read. Student subscriptions have their own budget (subs); advertising subscriptions stay in the union
 * treasury. صندوق فزعة is an emergency fund kept apart, so it is left out of the combined total (see SHARED_FUNDS).
 */
export const FUNDS = {
  subs: 'اشتراكات الطلاب',
  union: 'خزينة الاتحاد',
  dhiyazan: 'منصة ذي يزن',
  aram: 'منصة ارم',
  faza: 'صندوق فزعة',
} as const;
export type Fund = keyof typeof FUNDS;
export const FUND_IDS = Object.keys(FUNDS) as [Fund, ...Fund[]];
/** Budgets added together in the combined total: every fund except صندوق فزعة. */
export const SHARED_FUNDS = FUND_IDS.filter(fund => fund !== 'faza');

/** Category of the income line every student subscription payment creates in the subs budget. */
export const STUDENT_SUBSCRIPTION_CATEGORY = 'اشتراكات الطلاب';
/** Subscriptions paid by advertisers: what the union treasury used to call just «اشتراكات». */
export const AD_SUBSCRIPTION_CATEGORY = 'اشتراكات إعلانية';
export const INCOME_CATEGORIES = [AD_SUBSCRIPTION_CATEGORY, 'إعلانات', 'دعم', 'أخرى'] as const;
export const EXPENSE_CATEGORIES = ['أنشطة', 'مواصلات', 'ضيافة', 'مطبوعات', 'أخرى'] as const;

/**
 * Budgets hold Turkish lira and US dollars as two separate balances: each entry and each opening amount is in one
 * currency and nothing is ever converted, so each balance matches the cash actually held in that currency. Student
 * subscriptions are always paid in lira, so that budget has no dollar side (see currenciesOf).
 */
export const CURRENCIES = { TRY: '₺', USD: '$' } as const;
export type Currency = keyof typeof CURRENCIES;
export const CURRENCY_IDS = Object.keys(CURRENCIES) as [Currency, ...Currency[]];
/** Budgets with a dollar side: all but student subscriptions. */
export const DOLLAR_FUNDS: readonly Fund[] = FUND_IDS.filter(fund => fund !== 'subs');
export const currenciesOf = (fund: Fund): readonly Currency[] => (DOLLAR_FUNDS.includes(fund) ? CURRENCY_IDS : ['TRY']);
export const fundHasCurrency = (fund: Fund, currency: Currency) => currenciesOf(fund).includes(currency);
/** Opening amounts live in one row per budget and year: lira in "Amount" (the original column), dollars beside it. */
export const openingColumn = (currency: Currency) => (currency === 'USD' ? '"AmountUsd"' : '"Amount"');

export const TRANSACTION_KINDS = ['income', 'expense'] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

export const categoriesFor = (kind: TransactionKind): readonly string[] =>
  kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

/** Money is kept with two decimals; sums are rounded back so floating point noise never reaches the screen. */
export const roundMoney = (value: number) => Math.round(value * 100) / 100;

const fundList = FUND_IDS.map(fund => `'${fund}'`).join(',');
const fundCheck = `CHECK ("Fund" IN (${fundList}))`;

/** Budgets are kept per yearly cycle: an opening balance plus dated income and spending entries. */
export const budgetTablesSql = [
  `CREATE TABLE IF NOT EXISTS "BudgetOpening" (
    "CycleId" integer NOT NULL REFERENCES "Cycles"("CycleId"),
    "Fund" text NOT NULL ${fundCheck},
    "Amount" numeric(14,2) NOT NULL,
    PRIMARY KEY ("CycleId","Fund")
  )`,
  `CREATE TABLE IF NOT EXISTS "BudgetTransactions" (
    "TransactionId" serial PRIMARY KEY,
    "CycleId" integer NOT NULL REFERENCES "Cycles"("CycleId"),
    "Fund" text NOT NULL ${fundCheck},
    "Kind" text NOT NULL CHECK ("Kind" IN ('income','expense')),
    "Amount" numeric(14,2) NOT NULL CHECK ("Amount" > 0),
    "Category" text NOT NULL,
    "Description" text NOT NULL DEFAULT '',
    "TxDate" date NOT NULL,
    "FilePath" text,
    "CreatedByUserId" integer NOT NULL REFERENCES "Users"("UserId"),
    "CreatedAt" timestamptz NOT NULL DEFAULT NOW()
  )`,
  'CREATE INDEX IF NOT EXISTS "BudgetTransactions_Cycle" ON "BudgetTransactions" ("CycleId","TxDate" DESC)',
  // Tables created when only union/faza existed carry the old check: replace it so the new budgets are accepted.
  ...['BudgetOpening', 'BudgetTransactions'].flatMap(table => [
    `ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${table}_Fund_check"`,
    `ALTER TABLE "${table}" ADD CONSTRAINT "${table}_Fund_check" ${fundCheck}`,
  ]),
  // Edits are recorded: when and by whom an entry was last changed.
  'ALTER TABLE "BudgetTransactions" ADD COLUMN IF NOT EXISTS "UpdatedAt" timestamptz',
  'ALTER TABLE "BudgetTransactions" ADD COLUMN IF NOT EXISTS "UpdatedByUserId" integer REFERENCES "Users"("UserId")',
  // Dollars beside lira. Both columns default to the old meaning (lira; no dollars), so existing rows and the previous
  // app version keep working while the new one rolls out.
  `ALTER TABLE "BudgetTransactions" ADD COLUMN IF NOT EXISTS "Currency" text NOT NULL DEFAULT 'TRY'
    CHECK ("Currency" IN (${CURRENCY_IDS.map(currency => `'${currency}'`).join(',')}))`,
  'ALTER TABLE "BudgetOpening" ADD COLUMN IF NOT EXISTS "AmountUsd" numeric(14,2) NOT NULL DEFAULT 0',
  // A dollar opening may be typed before the lira one: the new row then starts with 0 lira.
  'ALTER TABLE "BudgetOpening" ALTER COLUMN "Amount" SET DEFAULT 0',
];

/**
 * Data moves that come with the five budgets (run after the subscription tables exist):
 * the treasury's manual «اشتراكات» lines are advertising subscriptions, so they are renamed; any line made by a student
 * payment moves to the student subscriptions budget. Both are no-ops once done.
 */
export const budgetDataUpgradeSql = [
  `UPDATE "BudgetTransactions" t SET "Category"='${AD_SUBSCRIPTION_CATEGORY}'
    WHERE t."Fund"='union' AND t."Kind"='income' AND t."Category"='اشتراكات'
      AND NOT EXISTS (SELECT 1 FROM "SubscriptionPayments" sp WHERE sp."BudgetTransactionId"=t."TransactionId")`,
  `UPDATE "BudgetTransactions" t SET "Fund"='subs', "Category"='${STUDENT_SUBSCRIPTION_CATEGORY}'
    WHERE t."Fund"<>'subs'
      AND EXISTS (SELECT 1 FROM "SubscriptionPayments" sp WHERE sp."BudgetTransactionId"=t."TransactionId")`,
];

/** One budget in one currency. */
export type FundSummary = {
  fund: Fund;
  label: string;
  currency: Currency;
  opening: number;
  income: number;
  expense: number;
  balance: number;
};

/**
 * Adds up several budgets in one currency (the combined total shown on the budget page leaves out صندوق فزعة). Lira and
 * dollars are never added together.
 */
export function combineFunds(funds: FundSummary[], currency: Currency, include: readonly Fund[] = SHARED_FUNDS) {
  const picked = funds.filter(item => item.currency === currency && include.includes(item.fund));
  const sum = (key: 'opening' | 'income' | 'expense' | 'balance') =>
    roundMoney(picked.reduce((total, item) => total + item[key], 0));
  return { opening: sum('opening'), income: sum('income'), expense: sum('expense'), balance: sum('balance') };
}

/**
 * A budget may never go below zero in either currency: spending more than is left, or removing or moving an income it
 * has already spent, is refused. A change that does not lower the balance is always allowed (also when an opening
 * balance was typed below zero). Returns the Arabic refusal, or null when the change is fine.
 */
export function overdraftMessage(label: string, currency: Currency, before: number, after: number): string | null {
  const left = roundMoney(before);
  const result = roundMoney(after);
  if (result >= 0 || result >= left) return null;
  const format = (value: number) =>
    `${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 }).format(value)} ${CURRENCIES[currency]}`;
  return `الرصيد لا يكفي: المتبقي في ${label} ${format(left)}، وهذه العملية تجعله ${format(result)}.`;
}

/** Opening balance, income, spending and what is left, for every budget of one cycle, in each currency. */
export async function budgetSummary(query: typeof databaseQuery, cycleId: number): Promise<FundSummary[]> {
  const rows = await query(
    `SELECT f.fund, f.position, cur.currency, cur.position AS "currencyPosition",
        COALESCE(CASE WHEN cur.currency='USD' THEN o."AmountUsd" ELSE o."Amount" END,0)::float8 AS opening,
        COALESCE(SUM(t."Amount") FILTER (WHERE t."Kind"='income'),0)::float8 AS income,
        COALESCE(SUM(t."Amount") FILTER (WHERE t."Kind"='expense'),0)::float8 AS expense
      FROM (VALUES ${FUND_IDS.map((fund, index) => `('${fund}',${index})`).join(',')}) AS f(fund, position)
      JOIN (VALUES ${CURRENCY_IDS.map((currency, index) => `('${currency}',${index})`).join(',')}) AS cur(currency, position)
        ON cur.currency='TRY' OR f.fund<>'subs'
      LEFT JOIN "BudgetOpening" o ON o."Fund"=f.fund AND o."CycleId"=$1
      LEFT JOIN "BudgetTransactions" t ON t."Fund"=f.fund AND t."CycleId"=$1 AND t."Currency"=cur.currency
      GROUP BY f.fund, f.position, cur.currency, cur.position, o."Amount", o."AmountUsd"
      ORDER BY f.position, cur.position`,
    [cycleId],
  );
  return rows.map(row => {
    const opening = roundMoney(Number(row.opening));
    const income = roundMoney(Number(row.income));
    const expense = roundMoney(Number(row.expense));
    return {
      fund: row.fund as Fund,
      label: FUNDS[row.fund as Fund],
      currency: row.currency as Currency,
      opening,
      income,
      expense,
      balance: roundMoney(opening + income - expense),
    };
  });
}
