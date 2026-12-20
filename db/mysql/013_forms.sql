CREATE TABLE IF NOT EXISTS form_submissions(
 INDEX idx_form_submissions_status(status,created_at),
 id CHAR(36) PRIMARY KEY, form VARCHAR(40) NOT NULL DEFAULT 'kontakt',
 name VARCHAR(120) NOT NULL,email VARCHAR(160),phone VARCHAR(30),message TEXT NOT NULL,meta JSON,
 status VARCHAR(16) NOT NULL DEFAULT 'new' CHECK(status IN ('new','read','archived')),
 created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
