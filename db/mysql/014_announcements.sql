CREATE TABLE IF NOT EXISTS announcements(
 id CHAR(36) PRIMARY KEY,kind VARCHAR(10) NOT NULL CHECK(kind IN ('banner','popup')),
 content JSON NOT NULL,media_id CHAR(36),active TINYINT(1) NOT NULL DEFAULT TRUE,
 dismissible TINYINT(1) NOT NULL DEFAULT TRUE,starts_at DATETIME,ends_at DATETIME,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(media_id) REFERENCES media(id),
 INDEX idx_announcements_active(active,starts_at,ends_at)
);
