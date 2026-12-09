import 'dotenv/config';
import jwt from 'jsonwebtoken';

// The Vercel–Supabase link may provide the service key as SUPABASE_SERVICE_ROLE_KEY.
// The Supabase server client reads SUPABASE_SECRET_KEY, so accept either name.
if (!process.env.SUPABASE_SECRET_KEY && process.env.SUPABASE_SERVICE_ROLE_KEY) {
  process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
}

const configuredOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const clientOrigins = [...new Set([
  ...configuredOrigins,
  'http://localhost:5173',
  'http://localhost:5181',
  'https://wow-store-front.vercel.app',
])];

export const config = {
  port: Number(process.env.PORT || 4000),
  clientOrigin: clientOrigins,
  adminPassword: process.env.ADMIN_PASSWORD || '',
  jwtSecret: process.env.JWT_SECRET || '',
  freeShippingFrom: 199,
  shippingPrice: 24.9,
};

if (!config.adminPassword || !config.jwtSecret) {
  console.warn('[config] ADMIN_PASSWORD or JWT_SECRET is missing. Copy .env.example to .env and set them.');
}

// If the value pasted as SUPABASE_SECRET_KEY is the project's legacy JWT Secret (not an sb_secret_ key
// or a JWT), sign a service_role key with it, the same way Supabase creates its legacy service key.
// SUPABASE_JWT_SECRET can also be set on its own for the same effect.
{
  const raw = (process.env.SUPABASE_SECRET_KEY || '').trim();
  const looksLikeJwtSecret = raw && !raw.startsWith('sb_') && !raw.startsWith('eyJ');
  const jwtSecret = process.env.SUPABASE_JWT_SECRET || (looksLikeJwtSecret ? raw : '');
  if (jwtSecret && (!raw || looksLikeJwtSecret)) {
    const ref = (process.env.SUPABASE_URL || '').match(/https:\/\/([a-z0-9]+)\./)?.[1];
    process.env.SUPABASE_SECRET_KEY = jwt.sign({ iss: 'supabase', ref, role: 'service_role' }, jwtSecret, { algorithm: 'HS256', expiresIn: '3650d' });
  }
}

// Logs only the kind and length of the secret key (never its value), to diagnose a wrong paste.
{
  const k = (process.env.SUPABASE_SECRET_KEY || '').trim();
  const kind = /[•●*]/.test(k) ? 'masked dots (the hidden value was copied, not the key)' : k.startsWith('sb_secret_') ? 'sb_secret' : k.startsWith('sb_publishable_') ? 'sb_publishable (wrong key)' : k.startsWith('eyJ') ? 'legacy JWT' : k ? 'unknown format' : 'missing';
  console.log(JSON.stringify({ supabaseKey: kind, length: k.length, hasWhitespace: k !== (process.env.SUPABASE_SECRET_KEY || ''), url: process.env.SUPABASE_URL }));
}

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
  console.error('[config] SUPABASE_URL and SUPABASE_SECRET_KEY are required in .env.');
}
