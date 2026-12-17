import { useState, type FormEvent } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { api } from '../../lib/api';
import {
  categoriesFor,
  CURRENCIES,
  CURRENCY_IDS,
  CURRENCY_NAMES,
  MANUAL_FUNDS,
  FUNDS,
  type BudgetTransaction,
  type Currency,
  type Fund,
  type TransactionKind,
} from '../../lib/budget';

type Props = {
  fund: Fund;
  kind: TransactionKind;
  /** Currency picked at first (the one being viewed); the financial officer can switch it. */
  currency?: Currency;
  /** When given, the form corrects this entry instead of adding a new one. */
  entry?: BudgetTransaction;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
};

const today = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

/**
 * Records money coming in or going out, with its date, category and an optional receipt or document. With an entry it
 * edits that entry: every field can change, the receipt can be replaced or removed.
 */
export function TransactionForm({
  fund: initialFund,
  kind: initialKind,
  currency: initialCurrency = 'TRY',
  entry,
  onClose,
  onSaved,
}: Props) {
  const [kind, setKind] = useState(entry?.kind ?? initialKind);
  // Every budget offered here keeps lira and dollars (student subscriptions, lira only, are not offered).
  const [currency, setCurrency] = useState<Currency>(entry?.currency ?? initialCurrency);
  const [removeFile, setRemoveFile] = useState(false);
  // An old category that is no longer in the list (renamed since) stays selectable while editing.
  const categories =
    entry && entry.kind === kind && !categoriesFor(kind).includes(entry.category)
      ? [entry.category, ...categoriesFor(kind)]
      : categoriesFor(kind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    // An empty file input still sends an empty part; leave it out.
    const file = form.get('file');
    if (file instanceof File && !file.size) form.delete('file');
    form.set('kind', kind);
    form.set('currency', currency);
    try {
      if (entry) {
        form.set('removeFile', String(removeFile));
        await api(`/budget/transactions/${entry.id}`, { method: 'PUT', body: form });
        await onSaved('تم تعديل الحركة.');
      } else {
        await api('/budget/transactions', { method: 'POST', body: form });
        await onSaved(kind === 'income' ? 'تم تسجيل الدخل.' : 'تم تسجيل المصروف.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر حفظ الحركة.');
      setBusy(false);
    }
  }

  return (
    <Modal
      title={entry ? 'تعديل الحركة' : kind === 'income' ? 'إضافة مبلغ (دخل)' : 'خصم مبلغ (مصروف)'}
      onClose={onClose}
      busy={busy}
    >
      <form className="form-stack modal-body" onSubmit={submit}>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="segmented" role="group" aria-label="نوع الحركة">
          <button type="button" className={kind === 'income' ? 'active' : ''} onClick={() => setKind('income')}>
            دخل
          </button>
          <button type="button" className={kind === 'expense' ? 'active' : ''} onClick={() => setKind('expense')}>
            مصروف
          </button>
        </div>
        <div className="segmented" role="group" aria-label="العملة">
          {CURRENCY_IDS.map(id => (
            <button key={id} type="button" className={currency === id ? 'active' : ''} onClick={() => setCurrency(id)}>
              {CURRENCY_NAMES[id]} {CURRENCIES[id]}
            </button>
          ))}
        </div>
        <div className="form-grid">
          <label>
            الميزانية
            <select name="fund" defaultValue={entry?.fund ?? initialFund}>
              {MANUAL_FUNDS.map(id => (
                <option key={id} value={id}>
                  {FUNDS[id]}
                </option>
              ))}
            </select>
          </label>
          <label>
            {kind === 'income' ? 'مصدر الدخل' : 'جهة الصرف'}
            {/* key resets the choice when switching between the income and spending lists */}
            <select
              name="category"
              key={kind}
              defaultValue={entry && entry.kind === kind ? entry.category : categories[0]}
            >
              {categories.map(category => (
                <option key={category}>{category}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="form-grid">
          <label>
            المبلغ ({CURRENCIES[currency]})
            <input
              name="amount"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              max="1000000000"
              required
              dir="ltr"
              autoFocus
              defaultValue={entry?.amount}
            />
          </label>
          <label>
            {kind === 'income' ? 'تاريخ الدخل' : 'تاريخ الصرف'}
            <input name="txDate" type="date" required defaultValue={entry?.txDate ?? today()} max={today()} />
          </label>
        </div>
        <label>
          ملاحظة (اختياري)
          <input
            name="description"
            maxLength={500}
            placeholder="مثال: اشتراك شهر نوفمبر"
            defaultValue={entry?.description}
          />
        </label>
        <label>
          {entry?.hasAttachment ? 'استبدال المرفق (اختياري)' : 'مرفق: إيصال أو مستند (اختياري)'}
          <input name="file" type="file" accept=".pdf,image/*,.doc,.docx,.xls,.xlsx" disabled={removeFile} />
          <small>يراه الرئيس والأمين العام والمسؤول المالي ولجنة الرقابة فقط.</small>
        </label>
        {entry?.hasAttachment && (
          <label className="check-row">
            <input type="checkbox" checked={removeFile} onChange={event => setRemoveFile(event.target.checked)} />
            حذف المرفق الحالي
          </label>
        )}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            إلغاء
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? <LoaderCircle size={17} className="spin" /> : <Check size={17} />}
            حفظ
          </button>
        </div>
      </form>
    </Modal>
  );
}
