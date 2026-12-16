-- F02 (ẩn cả danh mục) + F03 (lịch hiển thị danh mục theo khung giờ Europe/Berlin).
-- Idempotent: thêm cột chỉ khi chưa tồn tại (MySQL 8 không hỗ trợ ADD COLUMN IF NOT EXISTS).
SET @add_hidden := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE menu_categories ADD COLUMN hidden TINYINT(1) NOT NULL DEFAULT 0',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='menu_categories' AND column_name='hidden');
PREPARE s FROM @add_hidden; EXECUTE s; DEALLOCATE PREPARE s;

SET @add_sched := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE menu_categories ADD COLUMN schedule_enabled TINYINT(1) NOT NULL DEFAULT 0',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='menu_categories' AND column_name='schedule_enabled');
PREPARE s FROM @add_sched; EXECUTE s; DEALLOCATE PREPARE s;

SET @add_days := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE menu_categories ADD COLUMN days JSON NULL',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='menu_categories' AND column_name='days');
PREPARE s FROM @add_days; EXECUTE s; DEALLOCATE PREPARE s;

SET @add_from := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE menu_categories ADD COLUMN from_time VARCHAR(5) NOT NULL DEFAULT ''00:00''',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='menu_categories' AND column_name='from_time');
PREPARE s FROM @add_from; EXECUTE s; DEALLOCATE PREPARE s;

SET @add_to := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE menu_categories ADD COLUMN to_time VARCHAR(5) NOT NULL DEFAULT ''23:59''',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='menu_categories' AND column_name='to_time');
PREPARE s FROM @add_to; EXECUTE s; DEALLOCATE PREPARE s;
