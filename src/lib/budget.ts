/** Mirrors server/services/budget.ts and the budget rules in server/security.ts. */
export const FUNDS = {
  subs: 'اشتراكات الطلاب',
  union: 'خزينة الاتحاد',
  dhiyazan: 'منصة ذي يزن',
  aram: 'منصة ارم',
  faza: 'صندوق فزعة',
} as const;
export type Fund = keyof typeof FUNDS;
export const FUND_IDS = Object.keys(FUNDS) as Fund[];
/** Budgets added together in the combined total: every fund except صندوق فزعة. */
export const SHARED_FUNDS = FUND_IDS.filter(fund => fund !== 'faza');
/** Budgets that take typed amounts: student subscriptions only take named student payments. */
export const MANUAL_FUNDS = FUND_IDS.filter(fund => fund !== 'subs');

/**
 * Lira and dollars are two separate balances in each budget, never converted or added together. Student subscriptions
 * are always paid in lira, so that budget has no dollar side.
 */
export const CURRENCIES = { TRY: '₺', USD: '$' } as const;
export type Currency = keyof typeof CURRENCIES;
export const CURRENCY_IDS = Object.keys(CURRENCIES) as Currency[];
export const CURRENCY_NAMES: Record<Currency, string> = { TRY: 'ليرة', USD: 'دولار' };
/** Budgets with a dollar side: all but student subscriptions. */
export const DOLLAR_FUNDS: readonly Fund[] = FUND_IDS.filter(fund => fund !== 'subs');
export const currenciesOf = (fund: Fund): Currency[] => (DOLLAR_FUNDS.includes(fund) ? CURRENCY_IDS : ['TRY']);

/** Advertising subscriptions (union treasury); student subscriptions have their own budget. */
export const INCOME_CATEGORIES = ['اشتراكات إعلانية', 'إعلانات', 'دعم', 'أخرى'];
export const EXPENSE_CATEGORIES = ['أنشطة', 'مواصلات', 'ضيافة', 'مطبوعات', 'أخرى'];
export type TransactionKind = 'income' | 'expense';
export const categoriesFor = (kind: TransactionKind) => (kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES);

const FINANCE_ROLE_ID = 4;
/** President, secretary general, financial officer and the oversight committee (and the developer) see the budgets. */
const BUDGET_VIEWER_ROLE_IDS = [1, 3, FINANCE_ROLE_ID, 10, 12, 13, 11, 14];
export const canViewBudget = (user: { roleId: number }) => BUDGET_VIEWER_ROLE_IDS.includes(user.roleId);
/** Only the financial officer records money in or out; everyone else, the developer included, only looks. */
export const canManageBudget = (user: { roleId: number }) => user.roleId === FINANCE_ROLE_ID;

const amountFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/**
 * Latin digits (easier to read for amounts) with the currency sign (lira unless told otherwise); the isolate keeps it in
 * order inside right-to-left text.
 */
export const money = (value: number, currency: Currency = 'TRY') =>
  `\u2066${amountFormat.format(value)} ${CURRENCIES[currency]}\u2069`;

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
/** Adds up several budgets in one currency: the combined total on the budget page leaves out صندوق فزعة. */
export function combineFunds(funds: FundSummary[], currency: Currency, include: readonly Fund[] = SHARED_FUNDS) {
  const picked = funds.filter(item => item.currency === currency && include.includes(item.fund));
  const sum = (key: 'opening' | 'income' | 'expense' | 'balance') =>
    Math.round(picked.reduce((total, item) => total + item[key], 0) * 100) / 100;
  return { opening: sum('opening'), income: sum('income'), expense: sum('expense'), balance: sum('balance') };
}

export type BudgetTransaction = {
  id: number;
  fund: Fund;
  currency: Currency;
  kind: TransactionKind;
  amount: number;
  category: string;
  description: string;
  txDate: string;
  createdAt: string;
  createdByName: string;
  hasAttachment: boolean;
  /** Set once the financial officer has corrected the entry. */
  updatedAt: string | null;
  /** Created by a student subscription: it is removed from the subscriptions page, not here. */
  fromSubscription: boolean;
};
export type BudgetReport = {
  cycleId: number;
  cycleName: string;
  isCurrent: boolean;
  funds: FundSummary[];
  transactions: BudgetTransaction[];
};
