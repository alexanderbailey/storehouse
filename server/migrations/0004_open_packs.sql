-- An open pack is an entry of its own. How much is left is a rough guess: most, half or little. NULL is sealed.
ALTER TABLE batches ADD COLUMN open TEXT;
-- The day it was opened, or NULL if it was already open when it was added.
ALTER TABLE batches ADD COLUMN opened_on TEXT;
