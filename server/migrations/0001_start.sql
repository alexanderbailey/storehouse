CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  created_at INTEGER NOT NULL
);
CREATE TABLE login_codes (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX login_codes_email ON login_codes (email, created_at);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  last_seen INTEGER NOT NULL
);
CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  invited_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- `rev` is the sync position at which a row last changed.
CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL);
INSERT INTO meta VALUES (1, 0);

-- `times` holds when each field was last edited, so the latest edit wins.
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  barcode TEXT,
  name TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  photo_id TEXT,
  -- 'waiting' while the details still have to be looked up or read from the photo
  label_state TEXT NOT NULL DEFAULT 'set',
  times TEXT NOT NULL DEFAULT '{}',
  rev INTEGER NOT NULL
);
CREATE INDEX products_barcode ON products (barcode);
CREATE INDEX products_rev ON products (rev);

CREATE TABLE batches (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products (id),
  location TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty >= 0),
  expiry TEXT,
  expiry_type TEXT NOT NULL DEFAULT 'best_before',
  -- set | none | waiting (photo not read yet) | check (read, needs confirming)
  date_state TEXT NOT NULL DEFAULT 'none',
  date_photo_id TEXT,
  date_reading TEXT,
  sticker TEXT,
  created_at INTEGER NOT NULL,
  last_reason TEXT NOT NULL,
  last_by TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  times TEXT NOT NULL DEFAULT '{}',
  rev INTEGER NOT NULL
);
CREATE INDEX batches_rev ON batches (rev);

CREATE TABLE stock_events (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches (id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  at INTEGER NOT NULL,
  rev INTEGER NOT NULL
);

-- Every change a phone has sent, so a resend is never applied twice.
CREATE TABLE changes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, at INTEGER NOT NULL, error TEXT);

CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  next_try INTEGER NOT NULL DEFAULT 0
);
