import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Eye,
  GraduationCap,
  Layers,
  LoaderCircle,
  Minus,
  Paperclip,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { Empty } from '../components/ui/Empty';
import { PageHeading } from '../components/ui/PageHeading';
import { OpeningForm } from '../features/budget/OpeningForm';
import { TransactionForm } from '../features/budget/TransactionForm';
import { PaymentForm } from '../features/subscriptions/PaymentForm';
import { api } from '../lib/api';
import { getAuthHeaders, getAuthSettings } from '../lib/auth';
import {
  canManageBudget,
  combineFunds,
  CURRENCIES,
  CURRENCY_IDS,
  CURRENCY_NAMES,
  currenciesOf,
  FUND_IDS,
  FUNDS,
  money,
  type BudgetReport,
  type BudgetTransaction,
  type Currency,
  type Fund,
  type TransactionKind,
} from '../lib/budget';
import type { SubscriptionsReport } from '../lib/subscriptions';
import type { User } from '../types';

type Props = { user: User; cycleId: number | null; onToast: (message: string) => void };

/**
 * The union's five budgets for the year being browsed, with their combined total (all except صندوق فزعة) on top. Lira
 * and dollars are separate balances: the total shows each on its own row, every budget except student subscriptions
 * (lira only) has a currency switch, and amounts are never converted. On the
 * student subscriptions tab the financial officer registers a named student's subscription (same form as the
 * subscriptions page) instead of typing a bare amount. The
 * financial officer adds, edits or deletes money (with an optional receipt) and corrects opening balances in the
 * current year; everyone else who may open this page, the developer included, only looks.
 */
export function BudgetPage({ user, cycleId, onToast }: Props) {
  const [report, setReport] = useState<BudgetReport | null>(null);
  const [error, setError] = useState('');
  const [fund, setFund] = useState<Fund>('union');
  const [chosenCurrency, setCurrency] = useState<Currency>('TRY');
  // Student subscriptions are lira only: switching to that tab shows lira whatever was picked before.
  const currency: Currency = currenciesOf(fund).includes(chosenCurrency) ? chosenCurrency : 'TRY';
  const [adding, setAdding] = useState<TransactionKind | null>(null);
  const [editing, setEditing] = useState<BudgetTransaction | null>(null);
  const [editingOpening, setEditingOpening] = useState(false);
  // Students and this year's payments, loaded when a subscription is registered from the student subscriptions tab.
  const [subscribing, setSubscribing] = useState<SubscriptionsReport | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const mayEdit = canManageBudget(user) && !!report?.isCurrent;

  const load = useCallback(async () => {
    try {
      setReport(await api<BudgetReport>(cycleId ? `/budget?cycleId=${cycleId}` : '/budget'));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل الميزانية.');
    }
  }, [cycleId]);
  useEffect(() => {
    setReport(null);
    void load();
  }, [load]);

  async function remove(transaction: BudgetTransaction) {
    setBusy(true);
    try {
      await api(`/budget/transactions/${transaction.id}`, { method: 'DELETE' });
      setRemoving(null);
      onToast('تم حذف الحركة.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر حذف الحركة.');
    } finally {
      setBusy(false);
    }
  }

  /** Receipts are served by the API only to people who may see the budget, so they open through a request. */
  async function openAttachment(transaction: BudgetTransaction, mode: 'view' | 'download') {
    const url = `/api/budget/transactions/${transaction.id}/${mode}`;
    // Cookie sign-in: the new tab loads the file straight from the server.
    if ((await getAuthSettings()).provider === 'legacy') {
      window.open(url, '_blank');
      return;
    }
    const tab = mode === 'view' ? window.open('', '_blank') : null;
    try {
      const response = await fetch(url, { headers: await getAuthHeaders() });
      if (!response.ok) throw new Error((await response.json()).message);
      const blobUrl = URL.createObjectURL(await response.blob());
      if (tab) tab.location.href = blobUrl;
      else {
        const link = window.document.createElement('a');
        link.href = blobUrl;
        link.download = `مرفق-${transaction.txDate}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      }
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : 'تعذر فتح المرفق.');
    }
  }

  const summary = report?.funds.find(item => item.fund === fund && item.currency === currency);
  async function openSubscription() {
    try {
      setSubscribing(await api<SubscriptionsReport>('/subscriptions'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل قائمة الطلاب.');
    }
  }
  async function saved(message: string) {
    setSubscribing(null);
    setAdding(null);
    setEditing(null);
    setEditingOpening(false);
    onToast(message);
    await load();
  }
  const rows = report?.transactions.filter(item => item.fund === fund && item.currency === currency) ?? [];
  // Deleting a line changes the balance: spell out by how much before the financial officer confirms.
  const pending = rows.find(item => item.id === removing);
  const balanceAfter =
    pending && summary
      ? Math.round((summary.balance + (pending.kind === 'income' ? -pending.amount : pending.amount)) * 100) / 100
      : 0;

  return (
    <>
      <PageHeading
        title="الميزانية"
        description={
          report
            ? `ميزانيات الاتحاد في عام ${report.cycleName}. يراها الرئيس والأمين العام والمسؤول المالي ولجنة الرقابة فقط.`
            : 'ميزانيات الاتحاد.'
        }
        action={
          mayEdit &&
          (fund === 'subs' ? (
            // Student money always belongs to a named student: this tab registers a subscription, like the subscriptions page.
            <button className="button primary" onClick={() => void openSubscription()}>
              <GraduationCap size={18} />
              تسجيل اشتراك
            </button>
          ) : (
            <div className="detail-actions">
              <button className="button primary" onClick={() => setAdding('income')}>
                <Plus size={18} />
                إضافة مبلغ
              </button>
              <button className="button secondary" onClick={() => setAdding('expense')}>
                <Minus size={18} />
                خصم مبلغ
              </button>
            </div>
          ))
        }
      />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {!report && !error && (
        <div className="table-loading" role="status">
          <LoaderCircle className="spin" size={24} />
          جارٍ تحميل الميزانية…
        </div>
      )}
      {report && (
        <>
          <section className="budget-total" aria-label="مجموع الميزانيات">
            <span className="stat-icon blue">
              <Layers size={20} />
            </span>
            <div className="budget-total-main">
              <strong>مجموع الميزانيات</strong>
              <small>
                {report.funds
                  .filter(item => item.fund !== 'faza' && item.currency === 'TRY')
                  .map(item => item.label)
                  .join(' + ')}
                ، دون صندوق فزعة
              </small>
            </div>
            <div className="budget-total-currencies">
              {CURRENCY_IDS.map(id => {
                const total = combineFunds(report.funds, id);
                return (
                  <dl key={id} aria-label={`المجموع بال${CURRENCY_NAMES[id]}`}>
                    <div className="currency-name">
                      <dt>العملة</dt>
                      <dd>
                        {CURRENCY_NAMES[id]} {CURRENCIES[id]}
                      </dd>
                    </div>
                    <div>
                      <dt>الرصيد المتبقي</dt>
                      <dd className="money-value">{money(total.balance, id)}</dd>
                    </div>
                    <div>
                      <dt>الرصيد الافتتاحي</dt>
                      <dd>{money(total.opening, id)}</dd>
                    </div>
                    <div>
                      <dt>إجمالي الدخل</dt>
                      <dd>{money(total.income, id)}</dd>
                    </div>
                    <div>
                      <dt>إجمالي المصروف</dt>
                      <dd>{money(total.expense, id)}</dd>
                    </div>
                  </dl>
                );
              })}
            </div>
          </section>
          <div className="segmented fund-tabs" role="tablist">
            {FUND_IDS.map(id => {
              const balances = report.funds.filter(entry => entry.fund === id);
              return (
                <button
                  key={id}
                  role="tab"
                  aria-selected={fund === id}
                  className={fund === id ? 'active' : ''}
                  onClick={() => setFund(id)}
                >
                  {FUNDS[id]}{' '}
                  {balances.map(item => (
                    <b key={item.currency}>{money(item.balance, item.currency)}</b>
                  ))}
                </button>
              );
            })}
          </div>
          {currenciesOf(fund).length > 1 && (
            <div className="segmented currency-tabs" role="group" aria-label="العملة">
              {currenciesOf(fund).map(id => (
                <button
                  key={id}
                  type="button"
                  className={currency === id ? 'active' : ''}
                  onClick={() => setCurrency(id)}
                >
                  بال{CURRENCY_NAMES[id]} {CURRENCIES[id]}
                </button>
              ))}
            </div>
          )}
          {summary && (
            <div className="stats-grid">
              {[
                { icon: Paperclip, className: 'blue', value: summary.opening, label: 'الرصيد الافتتاحي' },
                { icon: ArrowUpCircle, className: 'green', value: summary.income, label: 'إجمالي الدخل' },
                { icon: ArrowDownCircle, className: 'red', value: summary.expense, label: 'إجمالي المصروف' },
                { icon: Eye, className: 'amber', value: summary.balance, label: 'الرصيد المتبقي' },
              ].map(tile => (
                <div className="stat" key={tile.label}>
                  <span className={`stat-icon ${tile.className}`}>
                    <tile.icon size={20} />
                  </span>
                  <span className="stat-value money-value">{money(tile.value, currency)}</span>
                  <strong>{tile.label}</strong>
                  <small>
                    {FUNDS[fund]}
                    {mayEdit && tile.label === 'الرصيد الافتتاحي' && (
                      <>
                        {' · '}
                        <button type="button" className="text-link" onClick={() => setEditingOpening(true)}>
                          تعديل
                        </button>
                      </>
                    )}
                  </small>
                </div>
              ))}
            </div>
          )}
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h2>
                  حركات {FUNDS[fund]}
                  {currenciesOf(fund).length > 1 && ` بال${CURRENCY_NAMES[currency]}`}
                </h2>
                <p>من الأحدث إلى الأقدم، مع تاريخ كل حركة.</p>
              </div>
            </div>
            {pending && summary && (
              <div className="delete-confirm" role="alert">
                <strong>هل تريد حذف هذه الحركة؟</strong>
                <p>
                  {pending.kind === 'income'
                    ? `سيُخصم ${money(pending.amount, pending.currency)} من ${FUNDS[pending.fund]} لأنه دخل مسجَّل (${pending.category}).`
                    : `سيُعاد ${money(pending.amount, pending.currency)} إلى ${FUNDS[pending.fund]} لأنه مصروف مسجَّل (${pending.category}).`}{' '}
                  سيتغيّر الرصيد المتبقي من {money(summary.balance, currency)} إلى {money(balanceAfter, currency)}.
                </p>
                <button className="button danger-solid" disabled={busy} onClick={() => void remove(pending)}>
                  نعم، احذف الحركة
                </button>
                <button className="button secondary" disabled={busy} onClick={() => setRemoving(null)}>
                  تراجع
                </button>
              </div>
            )}
            {!rows.length && <Empty title="لا توجد حركات" text="لم تُسجَّل أي حركة في هذه الميزانية بعد." />}
            {rows.length > 0 && (
              <div className="table-scroll">
                <table className="document-table">
                  <thead>
                    <tr>
                      <th>التاريخ</th>
                      <th>النوع</th>
                      <th>التصنيف</th>
                      <th>المبلغ</th>
                      <th>ملاحظة</th>
                      <th>سجّلها</th>
                      <th>
                        <span className="sr-only">المرفق</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(item => (
                      <tr key={item.id}>
                        <td>
                          <span dir="ltr">{item.txDate}</span>
                        </td>
                        <td>
                          <span className={`status ${item.kind === 'income' ? 'success' : 'danger'}`}>
                            {item.kind === 'income' ? 'دخل' : 'مصروف'}
                          </span>
                        </td>
                        <td>
                          {item.category}
                          {item.fromSubscription && (
                            <span className="tag" style={{ marginInlineStart: 8 }}>
                              من الاشتراكات
                            </span>
                          )}
                        </td>
                        <td dir="ltr">
                          {item.kind === 'income' ? '+' : '−'} {money(item.amount, item.currency)}
                        </td>
                        <td>
                          {item.description || '—'}
                          {item.updatedAt && <small className="muted-note"> (معدَّلة)</small>}
                        </td>
                        <td>{item.createdByName}</td>
                        <td>
                          <div className="detail-actions">
                            {item.hasAttachment && (
                              <>
                                <button
                                  className="icon-button"
                                  aria-label="عرض المرفق"
                                  title="عرض المرفق"
                                  onClick={() => void openAttachment(item, 'view')}
                                >
                                  <Eye size={17} />
                                </button>
                                <button
                                  className="icon-button"
                                  aria-label="تنزيل المرفق"
                                  title="تنزيل المرفق"
                                  onClick={() => void openAttachment(item, 'download')}
                                >
                                  <Paperclip size={17} />
                                </button>
                              </>
                            )}
                            {mayEdit && !item.fromSubscription && (
                              <button
                                className="icon-button"
                                aria-label="تعديل الحركة"
                                title="تعديل الحركة"
                                onClick={() => setEditing(item)}
                              >
                                <Pencil size={17} />
                              </button>
                            )}
                            {mayEdit && !item.fromSubscription && (
                              <button
                                className="icon-button danger-icon"
                                aria-label="حذف الحركة"
                                title="حذف الحركة"
                                onClick={() => setRemoving(item.id)}
                              >
                                <Trash2 size={17} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {(adding || editing) && (
        <TransactionForm
          fund={fund}
          kind={editing?.kind ?? adding ?? 'income'}
          currency={currency}
          entry={editing ?? undefined}
          onClose={() => {
            setAdding(null);
            setEditing(null);
          }}
          onSaved={saved}
        />
      )}
      {subscribing && (
        <PaymentForm
          students={subscribing.students}
          payments={subscribing.payments}
          onClose={() => setSubscribing(null)}
          onSaved={saved}
        />
      )}
      {editingOpening && summary && (
        <OpeningForm
          fund={fund}
          currency={currency}
          current={summary.opening}
          onClose={() => setEditingOpening(false)}
          onSaved={saved}
        />
      )}
    </>
  );
}
