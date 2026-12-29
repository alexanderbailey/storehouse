-- Phones keep the history too, so they need to know which of it is new to them.
ALTER TABLE stock_events ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
CREATE INDEX stock_events_rev ON stock_events (rev);
