-- TL-checkout-fulfillment: NULL keeps all existing orders as pickup.
SET @add_table_number := (SELECT IF(COUNT(*)=0,
  'ALTER TABLE orders ADD COLUMN table_number VARCHAR(16) NULL',
  'DO 0') FROM information_schema.columns
  WHERE table_schema=DATABASE() AND table_name='orders' AND column_name='table_number');
PREPARE s FROM @add_table_number; EXECUTE s; DEALLOCATE PREPARE s;
