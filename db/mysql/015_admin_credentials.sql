CREATE TABLE IF NOT EXISTS admin_credentials (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  salt VARCHAR(64) NOT NULL,
  password_hash VARCHAR(128) NOT NULL
);
