CREATE TABLE IF NOT EXISTS form_submissions(
 id CHAR(36) PRIMARY KEY, form VARCHAR(40) NOT NULL DEFAULT 'kontakt',
 name VARCHAR(120) NOT NULL,email VARCHAR(160),phone VARCHAR(30),message TEXT NOT NULL,meta JSONB,
 status VARCHAR(16) NOT NULL DEFAULT 'new' CHECK(status IN ('new','read','archived')),
 created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_form_submissions_status ON form_submissions(status,created_at);
