-- F09: trạng thái nhận đơn (tạm ngừng thủ công) + khung giờ nhận đơn theo ngày (Europe/Berlin).
SET @add_accepting := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE restaurant_settings ADD COLUMN accepting TINYINT(1) NOT NULL DEFAULT 1',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='restaurant_settings' AND column_name='accepting');
PREPARE s FROM @add_accepting; EXECUTE s; DEALLOCATE PREPARE s;

SET @add_sched := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE restaurant_settings ADD COLUMN accept_schedule JSON NULL',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='restaurant_settings' AND column_name='accept_schedule');
PREPARE s FROM @add_sched; EXECUTE s; DEALLOCATE PREPARE s;
