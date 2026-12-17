import { useState, type FormEvent } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { api, json } from '../../lib/api';
import { CURRENCIES, CURRENCY_NAMES, FUNDS, money, type Currency, type Fund } from '../../lib/budget';

type Props = {
  fund: Fund;
  currency?: Currency;
  current: number;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
};

/** The financial officer sets what a budget held when the current year began (it changes the remaining balance). */
export function OpeningForm({ fund, currency = 'TRY', current, onClose, onSaved }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const amount = Number(new FormData(event.currentTarget).get('amount'));
    try {
      await api('/budget/opening', { method: 'PUT', body: json({ fund, currency, amount }) });
      await onSaved(`تم تعديل الرصيد الافتتاحي بال${CURRENCY_NAMES[currency]} لـ${FUNDS[fund]}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر حفظ الرصيد الافتتاحي.');
      setBusy(false);
    }
  }

  return (
    <Modal title={`الرصيد الافتتاحي بال${CURRENCY_NAMES[currency]}: ${FUNDS[fund]}`} onClose={onClose} busy={busy}>
      <form className="form-stack modal-body" onSubmit={submit}>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <p className="form-notice">
          ما كان في هذه الميزانية عند بداية العام الحالي. القيمة الحالية: {money(current, currency)}. تغييرها يغيّر
          الرصيد المتبقي بالفرق نفسه.
        </p>
        <label>
          الرصيد الافتتاحي ({CURRENCIES[currency]})
          <input
            name="amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="-1000000000"
            max="1000000000"
            required
            dir="ltr"
            autoFocus
            defaultValue={current}
          />
        </label>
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
