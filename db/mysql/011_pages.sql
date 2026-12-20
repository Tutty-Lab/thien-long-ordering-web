CREATE TABLE IF NOT EXISTS pages(
 id CHAR(36) PRIMARY KEY, slug VARCHAR(80) UNIQUE NOT NULL, title JSON NOT NULL,
 seo_title JSON, seo_description JSON, status VARCHAR(16) NOT NULL DEFAULT 'draft',
 published JSON, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS page_blocks(
 INDEX idx_page_blocks_page_id(page_id,sort),
 id CHAR(36) PRIMARY KEY, page_id CHAR(36) NOT NULL, type VARCHAR(24) NOT NULL,
 sort INT NOT NULL, data JSON NOT NULL, visible TINYINT(1) DEFAULT TRUE,
 FOREIGN KEY(page_id) REFERENCES pages(id)
);
