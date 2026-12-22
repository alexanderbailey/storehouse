CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);
-- One alert per entry and date. Changing the date allows another.
CREATE TABLE alerted (batch_id TEXT NOT NULL, expiry TEXT NOT NULL, PRIMARY KEY (batch_id, expiry));

-- Lets other apps read the stock list.
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- The server's own values, such as its push signing key.
CREATE TABLE internal (key TEXT PRIMARY KEY, value TEXT NOT NULL);
