import { api, ApiError, json } from './api';
import { timeoutSignal } from './timeout';

/** Largest file the storage plan accepts (Cloudinary Free: 10 MB per document). Same value as server/services/storage.ts. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Vercel refuses request bodies above about 4.5 MB, so anything bigger than this skips our server. */
export const DIRECT_UPLOAD_BYTES = 4 * 1024 * 1024;
export const FILE_TOO_LARGE = 'حجم الملف أكبر من الحد الأقصى (١٠ ميجابايت). اضغط الملف أو قسّمه ثم حاول مجددًا.';

const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;

type Ticket = { url: string; fields: Record<string, string>; ticket: string };

/**
 * Prepares the `file` field of a form for our API. Small files stay in the form. Larger ones are sent straight to
 * Cloudinary and replaced by an `uploadTicket`, which the server exchanges for the stored file.
 */
export async function prepareUpload(form: FormData): Promise<void> {
  const file = form.get('file');
  if (!(file instanceof File)) return;
  // An empty file input still sends an empty part; leave it out.
  if (!file.size) return form.delete('file');
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(FILE_TOO_LARGE, 413);
  if (file.size <= DIRECT_UPLOAD_BYTES) return;

  const { url, fields, ticket } = await api<Ticket>('/uploads', {
    method: 'POST',
    body: json({ filename: file.name, size: file.size }),
  });
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  body.set('file', file);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      body,
      credentials: 'omit',
      signal: timeoutSignal(UPLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new ApiError('انقطع رفع الملف. تحقق من اتصال الإنترنت وحاول مجددًا.', 0);
  }
  if (!response.ok) throw new ApiError('تعذر رفع الملف. حاول مرة أخرى.', response.status);
  form.delete('file');
  form.set('uploadTicket', ticket);
}
