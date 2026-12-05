-- Migration number: 0013
-- Support linking additional passkey devices to an existing user account

ALTER TABLE one_time_links ADD COLUMN purpose TEXT NOT NULL DEFAULT 'family_invite';
ALTER TABLE authenticators ADD COLUMN device_name TEXT;
ALTER TABLE authenticators ADD COLUMN created_at DATETIME;
