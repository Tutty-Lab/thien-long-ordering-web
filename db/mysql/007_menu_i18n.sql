-- F17: lưu bản dịch tên/mô tả món theo ngôn ngữ ({name:{de,en,vi},description:{de,en,vi}}).
SET @add_i18n := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE menu_items ADD COLUMN i18n JSON NULL',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='menu_items' AND column_name='i18n');
PREPARE s FROM @add_i18n; EXECUTE s; DEALLOCATE PREPARE s;
