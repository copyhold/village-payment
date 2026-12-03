-- Migration number: 0012
-- Add per-family ntfy topics table to replace Web Push subscriptions

CREATE TABLE IF NOT EXISTS family_ntfy_topics (
    family_number TEXT PRIMARY KEY,
    topic TEXT NOT NULL UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_family_ntfy_topics_topic ON family_ntfy_topics(topic);
