-- Tax and revenue authorities (first: Nigeria Revenue Service, which replaced
-- the Federal Inland Revenue Service on 1 January 2026). Banks follow their
-- rules on withholding tax, VAT and CRS/FATCA reporting.
ALTER TYPE "RegulatorCategory" ADD VALUE IF NOT EXISTS 'tax_authority';
