-- Lexisora Infotech: 2027 holiday list (holidays on a Saturday left out).
-- Applies to every location (empty locationIds), so every employee sees them.
-- Dates that already have a holiday are kept as they are, and databases without the
-- "lexisora" workspace get nothing.
WITH t AS (SELECT id FROM "Tenant" WHERE slug = 'lexisora'),
h(d, name) AS (VALUES
  ('2027-01-01', 'New Year''s Day'),
  ('2027-01-15', 'Pongal'),
  ('2027-01-26', 'Republic Day'),
  ('2027-03-10', 'Ramzan / Eid-ul-Fitr'),
  ('2027-04-14', 'Tamil New Year'),
  ('2027-10-08', 'Ayudha Poojai'),
  ('2027-10-28', 'Diwali'),
  ('2027-11-01', 'Puducherry Liberation Day'))
INSERT INTO "Holiday" (id, "tenantId", date, name, type, calendar, "locationIds")
SELECT 'hol2027' || substr(md5(t.id || h.d), 1, 18), t.id, h.d::date, h.name, 'MANDATORY', 'Puducherry 2027', '{}'
FROM t CROSS JOIN h
WHERE NOT EXISTS (SELECT 1 FROM "Holiday" x WHERE x."tenantId" = t.id AND x.date = h.d::date)
ON CONFLICT DO NOTHING;
