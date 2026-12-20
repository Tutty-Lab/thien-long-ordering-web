CREATE TABLE IF NOT EXISTS announcements(
 id CHAR(36) PRIMARY KEY,kind VARCHAR(10) NOT NULL CHECK(kind IN ('banner','popup')),
 content JSONB NOT NULL,media_id CHAR(36),active BOOLEAN NOT NULL DEFAULT TRUE,
 dismissible BOOLEAN NOT NULL DEFAULT TRUE,starts_at TIMESTAMPTZ,ends_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(media_id) REFERENCES media(id)
);
CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active,starts_at,ends_at);
