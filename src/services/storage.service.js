// STORAGE SERVICE: saves, reads and deletes uploaded application documents.
//
// Two drivers (STORAGE_DRIVER in .env):
//   local    - a folder on this computer (UPLOAD_DIR, default ./uploads, ignored by git).
//              For development and the automated tests only.
//   supabase - a PRIVATE Supabase Storage bucket (free plan: 1 GB). Used when deployed: Vercel
//              servers have no lasting disk. The service_role key never leaves the backend.
//
// Keys are always made by the API (`<application id>/<random uuid>`), never from a user's file
// name, so nobody can choose where a file goes (no "../" path tricks) or guess another file's name.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { STORAGE_DRIVER, STORAGE_TIMEOUT_MS } from '../config/constants.js';

// Only keys the API itself makes: hex, hyphens and one slash (schema.sql checks the same).
const KEY_PATTERN = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

function checkKey(key) {
  if (!KEY_PATTERN.test(key)) throw new Error('Invalid storage key.');
  return key;
}

// --- local folder -------------------------------------------------------------
const root = () => path.resolve(env.storage.localDir);

function localPath(key) {
  const file = path.resolve(root(), checkKey(key));
  // Defence in depth: the key pattern already rules this out.
  if (!file.startsWith(root() + path.sep)) throw new Error('Invalid storage key.');
  return file;
}

const local = {
  async put(key, buffer) {
    const file = localPath(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buffer, { flag: 'wx' }); // never overwrite: keys are unique
  },
  async get(key) {
    return readFile(localPath(key));
  },
  async remove(key) {
    await rm(localPath(key), { force: true });
  },
};

// --- Supabase Storage (REST API) ------------------------------------------------
// Docs: https://supabase.com/docs/reference/api (storage/v1/object). Every call has a timeout so a
// slow storage service can't hold a request open until Vercel kills it.
function supabaseRequest(method, urlPath, { body, headers } = {}) {
  const { supabaseUrl, supabaseServiceRoleKey } = env.storage;
  return fetch(`${supabaseUrl}/storage/v1/${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${supabaseServiceRoleKey}`,
      apikey: supabaseServiceRoleKey,
      ...headers,
    },
    body,
    signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
  });
}

const objectPath = (key) => `object/${encodeURIComponent(env.storage.bucket)}/${checkKey(key)}`;

async function failed(res, action) {
  // The storage service's reply is logged for the developer, never shown to users.
  const detail = (await res.text().catch(() => '')).slice(0, 200);
  return new Error(`Storage ${action} failed (${res.status}): ${detail}`);
}

const supabase = {
  async put(key, buffer, mimeType) {
    const res = await supabaseRequest('POST', objectPath(key), {
      body: buffer,
      headers: { 'Content-Type': mimeType, 'x-upsert': 'false', 'Cache-Control': 'no-store' },
    });
    if (!res.ok) throw await failed(res, 'upload');
  },
  async get(key) {
    const res = await supabaseRequest('GET', objectPath(key));
    if (!res.ok) throw await failed(res, 'download');
    return Buffer.from(await res.arrayBuffer());
  },
  async remove(key) {
    const res = await supabaseRequest('DELETE', `object/${encodeURIComponent(env.storage.bucket)}`, {
      body: JSON.stringify({ prefixes: [checkKey(key)] }),
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw await failed(res, 'delete');
  },
};

const driver = () => (env.storage.driver === STORAGE_DRIVER.SUPABASE ? supabase : local);

export const putFile = (key, buffer, mimeType) => driver().put(key, buffer, mimeType);
export const getFile = (key) => driver().get(key);
export const removeFile = (key) => driver().remove(key);
