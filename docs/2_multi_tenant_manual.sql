-- ===========================================================================
-- Hand-written additions for the 2_multi_tenant migration.
--
-- Prisma cannot express these, so they are pasted into the migration that
-- `npm run migrate:dev -- --name multi_tenant --create-only` generates,
-- BEFORE it is applied. See docs/multi_tenant_implementation_guide.pdf, step 3.
--
-- PART A goes BEFORE the line:
--   ALTER TABLE "tenant_regulators" ADD CONSTRAINT "tenant_regulators_regulator_key_fkey" ...
-- PART B goes at the END of the file.
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- PART A: catalogue rows for every regulator key that already exists, so the
-- new foreign key from tenant_regulators to regulators can be created.
-- Technical fields (source, keywords, schedule) are filled in afterwards by
-- `npm run seed:regulators`, which reads src/config/regulators.config.ts.
-- ---------------------------------------------------------------------------

INSERT INTO "regulators"
  ("key", "name", "short_name", "country_code", "country_name", "publication_language",
   "website_url", "status", "legacy_state_file", "updated_at")
VALUES
  ('ghana',       'Bank of Ghana',                                     'BoG',     'GH', 'Ghana',                        'en', 'https://www.bog.gov.gh',          'active', 'seen_ghana.json',       now()),
  ('kenya',       'Central Bank of Kenya',                             'CBK',     'KE', 'Kenya',                        'en', 'https://www.centralbank.go.ke',   'active', 'seen_kenya.json',       now()),
  ('botswana',    'Bank of Botswana',                                  'BoB',     'BW', 'Botswana',                     'en', 'https://www.bankofbotswana.bw',   'active', 'seen_botswana.json',    now()),
  ('tanzania',    'Bank of Tanzania',                                  'BoT',     'TZ', 'Tanzania',                     'en', 'https://www.bot.go.tz',           'active', 'seen_tanzania.json',    now()),
  ('uk',          'PRA and FCA',                                       'PRA/FCA', 'GB', 'United Kingdom',               'en', 'https://www.bankofengland.co.uk', 'active', 'seen_uk.json',          now()),
  ('mozambique',  'Banco de Moçambique',                               'BM',      'MZ', 'Mozambique',                   'pt', 'https://www.bancomoc.mz',         'active', 'seen_mozambique.json',  now()),
  ('drc',         'Banque Centrale du Congo',                          'BCC',     'CD', 'Democratic Republic of Congo', 'fr', 'https://www.bcc.cd',              'active', 'seen_drc.json',         now()),
  ('guinea',      'Banque Centrale de la République de Guinée',        'BCRG',    'GN', 'Guinea',                       'fr', 'https://www.bcrg-guinee.org',     'active', 'seen_guinea.json',      now()),
  ('southafrica', 'South African Reserve Bank (Prudential Authority)', 'PA',      'ZA', 'South Africa',                 'en', 'https://www.resbank.co.za',       'active', 'seen_southafrica.json', now()),
  ('rwanda',      'National Bank of Rwanda',                           'BNR',     'RW', 'Rwanda',                       'en', 'https://www.bnr.rw',              'active', 'seen_rwanda.json',      now()),
  ('zambia',      'Bank of Zambia',                                    'BoZ',     'ZM', 'Zambia',                       'en', 'https://www.boz.zm',              'active', 'seen_zambia.json',      now()),
  ('sierraleone', 'Bank of Sierra Leone',                              'BSL',     'SL', 'Sierra Leone',                 'en', 'https://bsl.gov.sl',              'active', 'seen_sierraleone.json', now()),
  ('gambia',      'Central Bank of The Gambia',                        'CBG',     'GM', 'The Gambia',                   'en', 'https://www.cbg.gm',              'active', 'seen_gambia.json',      now()),
  ('cameroon',    'Commission Bancaire de l''Afrique Centrale (COBAC)', 'COBAC',  'CM', 'Cameroon',                     'fr', 'https://www.beac.int',            'active', 'seen_cameroon.json',    now()),
  ('angola',      'Banco Nacional de Angola',                          'BNA',     'AO', 'Angola',                       'pt', 'https://www.bna.ao',              'active', 'seen_angola.json',      now()),
  ('namibia',     'Bank of Namibia',                                   'BoN',     'NA', 'Namibia',                      'en', 'https://www.bon.com.na',          'active', 'seen_namibia.json',     now()),
  -- New: a draft until its website has been studied and `source` filled in.
  ('cbn',         'Central Bank of Nigeria',                           'CBN',     'NG', 'Nigeria',                      'en', 'https://www.cbn.gov.ng',          'draft',  NULL,                    now())
ON CONFLICT ("key") DO NOTHING;

-- Safety net: any other key already used by a tenant becomes a disabled
-- placeholder instead of making the foreign key fail.
INSERT INTO "regulators" ("key", "name", "short_name", "country_code", "country_name", "website_url", "status", "updated_at")
SELECT DISTINCT tr."regulator_key", tr."regulator_key", upper(tr."regulator_key"), 'ZZ', 'Unknown', '', 'disabled', now()
FROM "tenant_regulators" tr
WHERE NOT EXISTS (SELECT 1 FROM "regulators" r WHERE r."key" = tr."regulator_key");


-- ---------------------------------------------------------------------------
-- PART B: constraints Prisma cannot express, and the global keyword defaults.
-- ---------------------------------------------------------------------------

-- Regulators
ALTER TABLE "regulators"
  ADD CONSTRAINT "regulators_key_format"      CHECK ("key" ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  ADD CONSTRAINT "regulators_country_upper"   CHECK ("country_code" = upper("country_code")),
  ADD CONSTRAINT "regulators_days_lookback"   CHECK ("days_lookback" > 0),
  ADD CONSTRAINT "regulators_bulk_threshold"  CHECK ("bulk_threshold" > 0);

-- Tenants
ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_hq_country_upper" CHECK ("hq_country_code" IS NULL OR "hq_country_code" = upper("hq_country_code"));

ALTER TABLE "tenant_branding"
  ADD CONSTRAINT "tenant_branding_primary_hex"   CHECK ("primary_color"   IS NULL OR "primary_color"   ~ '^#[0-9A-Fa-f]{6}$'),
  ADD CONSTRAINT "tenant_branding_secondary_hex" CHECK ("secondary_color" IS NULL OR "secondary_color" ~ '^#[0-9A-Fa-f]{6}$'),
  ADD CONSTRAINT "tenant_branding_logo_https"    CHECK ("logo_url"        IS NULL OR "logo_url" LIKE 'https://%');

-- Recipients: stored lower case, like tenant_users.email.
ALTER TABLE "subscription_recipients"
  ADD CONSTRAINT "subscription_recipients_email_lower" CHECK ("email" = lower("email"));

-- Keyword rules: the scope decides which of regulator_key / tenant_id is set.
ALTER TABLE "keyword_rules"
  ADD CONSTRAINT "keyword_rules_scope_columns" CHECK (
       ("scope" = 'global'    AND "regulator_key" IS NULL     AND "tenant_id" IS NULL)
    OR ("scope" = 'regulator' AND "regulator_key" IS NOT NULL AND "tenant_id" IS NULL)
    OR ("scope" = 'tenant'    AND "tenant_id"     IS NOT NULL)
  ),
  ADD CONSTRAINT "keyword_rules_keyword_clean" CHECK ("keyword" = lower(btrim("keyword")) AND length("keyword") > 0);

-- NULLs count as equal, so the same global keyword cannot be added twice.
-- Needs PostgreSQL 15+. (On older versions, use two partial unique indexes.)
DROP INDEX "keyword_rules_unique";
CREATE UNIQUE INDEX "keyword_rules_unique"
  ON "keyword_rules" ("scope", "regulator_key", "tenant_id", "kind", "keyword", "effect")
  NULLS NOT DISTINCT;

-- Global default keywords. Regulator-specific lists are imported by
-- `npm run seed:regulators`; banks add their own through the API.
INSERT INTO "keyword_rules" ("scope", "kind", "keyword", "match", "created_by", "note") VALUES
  -- hard_exclude: reject immediately
  ('global', 'hard_exclude', 'scholarship',        'contains', 'migration', 'Not a banking instrument'),
  ('global', 'hard_exclude', 'memorial lecture',   'contains', 'migration', NULL),
  ('global', 'hard_exclude', 'vacancy',            'contains', 'migration', NULL),
  ('global', 'hard_exclude', 'aptitude test',      'contains', 'migration', NULL),
  ('global', 'hard_exclude', 'internship',         'contains', 'migration', NULL),
  ('global', 'hard_exclude', 'commemorative coin', 'contains', 'migration', NULL),
  -- noise: routine publications
  ('global', 'noise', 'monetary policy committee', 'contains', 'migration', 'Banks may suppress this if they want MPC decisions'),
  ('global', 'noise', 'exchange rate',             'contains', 'migration', NULL),
  ('global', 'noise', 'treasury bill',             'contains', 'migration', NULL),
  ('global', 'noise', 'treasury bond',             'contains', 'migration', NULL),
  ('global', 'noise', 'recruitment',               'contains', 'migration', NULL),
  ('global', 'noise', 'tender',                    'contains', 'migration', NULL),
  ('global', 'noise', 'procurement',               'contains', 'migration', NULL),
  -- instrument: positive indicators, kept without an AI call
  ('global', 'instrument', 'circular',   'contains', 'migration', NULL),
  ('global', 'instrument', 'directive',  'contains', 'migration', NULL),
  ('global', 'instrument', 'guideline',  'contains', 'migration', NULL),
  ('global', 'instrument', 'regulation', 'contains', 'migration', NULL),
  ('global', 'instrument', 'notice',     'contains', 'migration', 'Broad: vacancies are caught earlier by hard_exclude'),
  ('global', 'instrument', 'framework',  'contains', 'migration', NULL),
  ('global', 'instrument', 'licence',    'contains', 'migration', NULL),
  ('global', 'instrument', 'prudential', 'contains', 'migration', NULL),
  ('global', 'instrument', 'aml',        'word',     'migration', 'Whole word only'),
  ('global', 'instrument', 'cft',        'word',     'migration', 'Whole word only'),
  ('global', 'instrument', 'supervis',   'contains', 'migration', 'Stem: supervision, supervisory'),
  ('global', 'instrument', 'capital',    'contains', 'migration', NULL),
  ('global', 'instrument', 'basel',      'contains', 'migration', NULL),
  ('global', 'instrument', 'compliance', 'contains', 'migration', NULL);

-- 'mnada' (Swahili for auction) is Tanzania-specific: it belongs to the
-- regulator layer for 'tanzania', which the seed script imports.
