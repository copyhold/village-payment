-- Migration number: 0014
-- Add is_admin flag to users for managing family spending limits and members

ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;

-- Promote existing family founders (users with a family_number who did not join via invite) to admin
UPDATE users
SET is_admin = 1
WHERE family_number IS NOT NULL
  AND id NOT IN (
    SELECT new_user_id FROM one_time_links WHERE new_user_id IS NOT NULL
  );
