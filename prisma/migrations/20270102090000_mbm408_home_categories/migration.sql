-- MBM-408: Home / Household business type — starting categories for household stock.
-- Shared by every Home business (businessId NULL); a Home business can add its own.
INSERT INTO business_categories (id, name, emoji, "businessType", "domainId", "businessId", "displayOrder", "updatedAt", "createdAt")
VALUES
  ('homecat_medicine',    'Medicine',            '💊', 'home', NULL, NULL, 1, NOW(), NOW()),
  ('homecat_tools',       'Tools & Equipment',   '🧰', 'home', NULL, NULL, 2, NOW(), NOW()),
  ('homecat_electronics', 'Electronics',         '💻', 'home', NULL, NULL, 3, NOW(), NOW()),
  ('homecat_autoparts',   'Auto Parts',          '🚗', 'home', NULL, NULL, 4, NOW(), NOW()),
  ('homecat_household',   'Household Supplies',  '🧴', 'home', NULL, NULL, 5, NOW(), NOW()),
  ('homecat_other',       'Other',               '📦', 'home', NULL, NULL, 6, NOW(), NOW())
ON CONFLICT (id) DO NOTHING;
