CREATE TABLE IF NOT EXISTS pages(
 id CHAR(36) PRIMARY KEY, slug VARCHAR(80) UNIQUE NOT NULL, title JSONB NOT NULL,
 seo_title JSONB, seo_description JSONB, status VARCHAR(16) NOT NULL DEFAULT 'draft',
 published JSONB, updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS page_blocks(
 id CHAR(36) PRIMARY KEY, page_id CHAR(36) NOT NULL, type VARCHAR(24) NOT NULL,
 sort INT NOT NULL, data JSONB NOT NULL, visible BOOLEAN DEFAULT TRUE,
 FOREIGN KEY(page_id) REFERENCES pages(id)
);
CREATE INDEX IF NOT EXISTS idx_page_blocks_page_id ON page_blocks(page_id,sort);
