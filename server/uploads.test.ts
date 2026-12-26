import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import { v2 as cloudinary } from 'cloudinary';
import { createApp } from './app.js';
import { config } from './config.js';
import type { query } from './db.js';
import { sessionVersion, type Actor } from './security.js';
import { claimUpload, createUploadTicket, MAX_UPLOAD_BYTES } from './services/storage.js';

// Throwaway account: nothing here reaches Cloudinary.
Object.assign(config.cloud, { cloud_name: 'test-cloud', api_key: '123', api_secret: 'test-secret' });
const storedHash = 'stored-password-hash';
const member: Actor = { userId: 7, fullName: 'Member', roleId: 7, roleName: 'أنشطة' };

async function requestTicket(body: unknown, allowed: boolean) {
  const database = (async (sql: string) => {
    if (sql.includes('WHERE u."UserId"=$1')) return [{ ...member, passwordHash: storedHash }];
    if (sql.includes('"RoleDocPerms"')) return allowed ? [{}] : [];
    return [];
  }) as unknown as typeof query;
  const server = createApp({ authProvider: 'legacy', query: database }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const token = jwt.sign({ sub: '7', ver: sessionVersion(storedHash) }, config.jwtSecret, {
    issuer: 'yod-express',
    audience: 'yod-react',
    expiresIn: '1m',
  });
  try {
    const response = await fetch(base + '/api/uploads', {
      method: 'POST',
      headers: { Cookie: `yod_session=${token}`, Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('a permit is signed for one new file and never exposes the storage secret', async () => {
  const { status, body } = await requestTicket({ filename: 'تقرير.pdf', size: 6_000_000 }, true);
  assert.equal(status, 200);
  assert.equal(body.url, 'https://api.cloudinary.com/v1_1/test-cloud/raw/upload');
  assert.match(body.fields.public_id, /^yod_uploads\/[0-9a-f-]{36}\.pdf$/);
  assert.equal(body.fields.overwrite, 'false');
  const { api_key, signature, ...signed } = body.fields;
  assert.equal(api_key, '123');
  assert.equal(signature, cloudinary.utils.api_sign_request(signed, 'test-secret'));
  assert.equal(JSON.stringify(body).includes('test-secret'), false);
});

test('permits are refused for roles that cannot add documents and for files above the storage limit', async () => {
  assert.equal((await requestTicket({ filename: 'a.pdf', size: 5_000_000 }, false)).status, 403);
  assert.equal((await requestTicket({ filename: 'a.pdf', size: MAX_UPLOAD_BYTES + 1 }, true)).status, 400);
});

test('only the member who asked for the permit can use it, and only for that file', async () => {
  const { ticket, fields } = createUploadTicket('a.pdf', 7);
  const asked: string[] = [];
  const find = async (publicId: string) => {
    asked.push(publicId);
    return { secure_url: 'https://res.cloudinary.com/test-cloud/raw/upload/v1/x.pdf', bytes: 10 };
  };
  assert.equal(await claimUpload(ticket, 7, find), 'https://res.cloudinary.com/test-cloud/raw/upload/v1/x.pdf');
  assert.deepEqual(asked, [fields.public_id]);
  await assert.rejects(claimUpload(ticket, 8, find), { status: 400 });
  await assert.rejects(claimUpload('forged', 7, find), { status: 400 });
  assert.equal(asked.length, 1, 'refused permits never reach the storage');
  await assert.rejects(
    claimUpload(ticket, 7, async () => {
      throw new Error('not found');
    }),
    { status: 502 },
  );
});
