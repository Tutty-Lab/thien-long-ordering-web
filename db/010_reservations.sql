CREATE TABLE IF NOT EXISTS reservation_settings (
 id INT PRIMARY KEY, reservations_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 slot_minutes SMALLINT NOT NULL DEFAULT 30, max_party SMALLINT NOT NULL DEFAULT 10,
 lead_minutes INT NOT NULL DEFAULT 60, window_days SMALLINT NOT NULL DEFAULT 30,
 capacity_per_slot SMALLINT NULL, schedule JSONB NOT NULL
);
INSERT INTO reservation_settings(id,schedule) SELECT 1,'[[],[],[],[],[],[],[]]' WHERE NOT EXISTS (SELECT 1 FROM reservation_settings WHERE id=1);
CREATE TABLE IF NOT EXISTS reservations (
 id CHAR(36) PRIMARY KEY, idempotency_key CHAR(36) UNIQUE NOT NULL, request_hash CHAR(64) NOT NULL,
 name VARCHAR(120) NOT NULL, phone VARCHAR(30) NOT NULL, email VARCHAR(160), party_size SMALLINT NOT NULL CHECK(party_size BETWEEN 1 AND 30),
 reserved_at TIMESTAMPTZ NOT NULL, note VARCHAR(500), status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','seated','cancelled','no_show')),
 source VARCHAR(20) NOT NULL DEFAULT 'web', created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS reservations_at ON reservations(reserved_at);
CREATE INDEX IF NOT EXISTS reservations_status ON reservations(status);
