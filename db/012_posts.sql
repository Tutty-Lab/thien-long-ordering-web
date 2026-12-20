CREATE TABLE IF NOT EXISTS posts(
 id CHAR(36) PRIMARY KEY, slug VARCHAR(120) UNIQUE NOT NULL, title JSONB NOT NULL, excerpt JSONB NOT NULL, body JSONB NOT NULL,
 cover_media_id CHAR(36),status VARCHAR(16) NOT NULL DEFAULT 'draft',seo_title JSONB NOT NULL,seo_description JSONB NOT NULL,
 published_at TIMESTAMPTZ,updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(cover_media_id) REFERENCES media(id)
);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status,published_at);
