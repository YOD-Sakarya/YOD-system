import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../http/context.js';
import { fail } from '../http/errors.js';
import { isDeveloper } from '../security.js';
import { createUploadTicket, FILE_TOO_LARGE, MAX_UPLOAD_BYTES } from '../services/storage.js';

const ticketSchema = z.object({ filename: z.string().min(1).max(500), size: z.number().int().positive() });

/**
 * Permits for sending a file from the browser straight to Cloudinary. Vercel refuses request bodies above about
 * 4.5 MB before they reach this app, so larger files cannot pass through it.
 */
export function uploadRoutes({ query }: AppContext) {
  const router = Router();
  router.post('/', async (req, res) => {
    const { filename, size } = ticketSchema.parse(req.body);
    // Only roles that may add some document type can store files (the observer, for example, cannot).
    if (!isDeveloper(req.actor)) {
      const allowed = await query('SELECT 1 FROM "RoleDocPerms" WHERE "RoleId"=$1 LIMIT 1', [req.actor.roleId]);
      if (!allowed.length) fail(403, 'دورك الحالي لا يملك صلاحية رفع الملفات.');
    }
    if (size > MAX_UPLOAD_BYTES) fail(400, FILE_TOO_LARGE);
    res.set('Cache-Control', 'no-store').json(createUploadTicket(filename, req.actor.userId));
  });
  return router;
}
