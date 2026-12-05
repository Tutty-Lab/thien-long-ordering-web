CREATE TABLE IF NOT EXISTS menu_categories(
 name VARCHAR(80) PRIMARY KEY
);
INSERT IGNORE INTO menu_categories(name) SELECT DISTINCT category FROM menu_items;
CREATE TABLE IF NOT EXISTS restaurant_settings(
 id INT PRIMARY KEY,
 name VARCHAR(200) NOT NULL,
 address VARCHAR(400) NOT NULL,
 phone VARCHAR(40) NOT NULL DEFAULT '',
 preparation_minutes INT NOT NULL,
 CONSTRAINT restaurant_settings_id_chk CHECK(id=1),
 CONSTRAINT restaurant_settings_prep_chk CHECK(preparation_minutes BETWEEN 5 AND 180)
);
INSERT IGNORE INTO restaurant_settings(id,name,address,preparation_minutes) VALUES(1,'Thiên Long','Olgastraße 5, 89518 Heidenheim',20);
