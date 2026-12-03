import { z } from 'zod';
import { MonitoringStatus, RegulatorCategory } from '../../generated/prisma/client';

export const CATEGORIES = Object.values(RegulatorCategory) as [RegulatorCategory, ...RegulatorCategory[]];
export const MONITORING_STATUSES = Object.values(MonitoringStatus) as [MonitoringStatus, ...MonitoringStatus[]];

/** Human labels, also searched ('insurance regulators' finds insurance_regulator). */
export const CATEGORY_LABEL: Record<RegulatorCategory, string> = {
  central_bank: 'Central bank',
  banking_supervisor: 'Banking supervisor',
  prudential_authority: 'Prudential authority',
  securities_regulator: 'Securities regulator',
  insurance_regulator: 'Insurance regulator',
  pension_regulator: 'Pension regulator',
  financial_intelligence_unit: 'Financial intelligence unit',
  aml_supervisor: 'AML/CFT supervisor',
  payments_regulator: 'Payments regulator',
  deposit_insurer: 'Deposit insurer',
  microfinance_supervisor: 'Microfinance supervisor',
  other_financial_supervisor: 'Financial supervisor',
  tax_authority: 'Tax authority',
};

export const searchQuerySchema = z.object({
  /** Free text: name, short name, country, category words. */
  q: z.string().trim().max(120).optional(),
  /** ISO alpha-2, alpha-3 or country name. */
  country: z.string().trim().max(80).optional(),
  category: z.enum(CATEGORIES).optional(),
  monitoringStatus: z.enum(MONITORING_STATUSES).optional(),
  /** true = only regulators a tenant can subscribe to now. */
  subscribable: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

/** What a tenant user sees. No monitoring configuration, notes or audit fields. */
export interface DirectoryEntry {
  key: string;
  name: string;
  nameEnglish: string | null;
  shortName: string | null;
  country: { iso2: string; name: string } | null;
  subJurisdiction: string | null;
  jurisdictionType: 'national' | 'regional' | 'international';
  /** Countries covered (one for a national regulator). */
  jurisdictions: Array<{ iso2: string; name: string }>;
  category: RegulatorCategory;
  categoryLabel: string;
  functions: RegulatorCategory[];
  website: string | null;
  monitoringStatus: MonitoringStatus;
  /** Active in the directory and monitoring ready: a tenant can subscribe. */
  subscribable: boolean;
}

export interface SearchResult {
  items: DirectoryEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CountrySummary {
  iso2: string;
  iso3: string;
  name: string;
  regulatorCount: number;
}
