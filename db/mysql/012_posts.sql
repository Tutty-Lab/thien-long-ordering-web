CREATE TABLE IF NOT EXISTS posts(
 INDEX idx_posts_status(status,published_at),
 id CHAR(36) PRIMARY KEY, slug VARCHAR(120) UNIQUE NOT NULL, title JSON NOT NULL, excerpt JSON NOT NULL, body JSON NOT NULL,
 cover_media_id CHAR(36),status VARCHAR(16) NOT NULL DEFAULT 'draft',seo_title JSON NOT NULL,seo_description JSON NOT NULL,
 published_at DATETIME,updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(cover_media_id) REFERENCES media(id)
);
