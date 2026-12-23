-- How many days this keeps once it's opened. 0 means go by the printed date; NULL means nobody has said yet.
ALTER TABLE products ADD COLUMN use_within INTEGER;
-- Opening, freezing or defrosting something gives it a new date. This is the one it had before, as JSON.
ALTER TABLE batches ADD COLUMN printed TEXT;
ALTER TABLE batches ADD COLUMN frozen_on TEXT;
ALTER TABLE batches ADD COLUMN thawed_on TEXT;
