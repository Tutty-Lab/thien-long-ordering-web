-- F05/F06: nhóm lựa chọn dùng lại (bắt buộc/tùy chọn, chọn một/nhiều, phụ thu) và liên kết với món.
CREATE TABLE IF NOT EXISTS option_groups(
 id VARCHAR(60) PRIMARY KEY,
 name VARCHAR(120) NOT NULL,
 min_select INT NOT NULL DEFAULT 0,
 max_select INT NOT NULL DEFAULT 1,
 position INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS options(
 id VARCHAR(60) PRIMARY KEY,
 group_id VARCHAR(60) NOT NULL,
 name VARCHAR(120) NOT NULL,
 price_cents INT NOT NULL DEFAULT 0,
 position INT NOT NULL DEFAULT 0,
 KEY options_group_idx (group_id)
);
CREATE TABLE IF NOT EXISTS item_option_groups(
 item_id VARCHAR(60) NOT NULL,
 group_id VARCHAR(60) NOT NULL,
 position INT NOT NULL DEFAULT 0,
 PRIMARY KEY(item_id, group_id),
 KEY iog_group_idx (group_id)
);
