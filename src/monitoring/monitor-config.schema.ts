import { z } from 'zod';



const https = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'must be an http(s) URL');

const pattern = z.string().refine((p) => {
  if (p === '') return true;
  try {
    new RegExp(p, 'is');
    return true;
  } catch {
    return false;
  }
}, 'not a valid regular expression');

const text = (max: number) => z.string().trim().min(1).max(max);

export const listingSettingsSchema = z.strictObject({
  listingPage: https.optional(),
  listingLinkPattern: pattern.optional(),
  listingAnchorPattern: pattern.optional(),
  listingTableMode: z.boolean().optional(),
  listingTitleCellMarker: z.string().max(200).optional(),
  titleFromAnchor: z.boolean().optional(),
  dateFromFilename: z.boolean().optional(),
  titleStripSuffixes: z.array(z.string().max(200)).max(50).optional(),
  listingBlockPattern: pattern.optional(),
  listingBlockTitlePattern: pattern.optional(),
  listingBlockDatePattern: pattern.optional(),
  listingBlockDateFormat: z.enum(['dmy', 'mdy']).optional(),
  listingBlockSubjectPattern: pattern.optional(),
});


export const jsonSourceSchema = z.strictObject({
  url: https,
  listKey: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  link: z.string().max(200).optional(),
  date: z.string().max(200).optional(),
  categories: z.string().max(200).optional(),
  excludeCategories: z.array(z.string().max(200)).max(100).optional(),
  linkBase: z.string().max(500).optional(),
  postBody: z.unknown().optional(),
  titleTemplate: z.string().max(500).optional(),
  linkTemplate: z.string().max(500).optional(),
  jsonapi: z.boolean().optional(),
  fileRelationship: z.string().max(200).optional(),
  dateFormat: z.enum(['dmy', 'mdy']).optional(),
});

export const monitorSourceSchema = listingSettingsSchema
  .extend({
    display: z.strictObject({
      country: text(100),
      regulator: text(200),
      shortName: text(40),
    }),
    language: text(40),
    baseUrl: https,
    feeds: z.array(https).max(20).default([]),
    combineFeeds: z.boolean().optional(),
    listingPages: z.array(listingSettingsSchema).max(20).optional(),
    jsonSources: z.array(jsonSourceSchema).max(20).optional(),
    caBundle: z
      .string()
      .regex(/^certs\/[A-Za-z0-9_.-]+\.pem$/, 'must be a .pem file directly under certs/')
      .optional(),
    pdfInScriptPattern: pattern.optional(),
  
    legacy: z
      .strictObject({
        subsidiary: text(200),
        subsidiaryBranding: z.boolean().optional(),
      })
      .optional(),
  })
  .refine(
    (s) => s.feeds.length > 0 || !!s.listingPage || !!s.listingPages?.length || !!s.jsonSources?.length,
    'give at least one feed, listing page or JSON source',
  );
export type MonitorSource = z.infer<typeof monitorSourceSchema>;

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'use #RRGGBB');

const cron = z
  .string()
  .trim()
  .regex(/^(\S+\s+){4}\S+$/, 'use a five-field cron expression, e.g. "0 7 * * *"');

export const monitorSettingsSchema = z.strictObject({
  silentFirstRun: z.boolean().default(true),
  yearLookback: z.number().int().min(0).max(50).nullable().default(null),
  daysLookback: z.number().int().min(1).max(3650).default(90),
  readScanned: z.boolean().default(false),
  noPageFallback: z.boolean().default(false),
  maxPdfChars: z.number().int().min(1000).max(500_000).nullable().default(null),
  scannedMaxPages: z.number().int().min(1).max(50).nullable().default(null),
  bulkThreshold: z.number().int().min(1).max(500).default(5),
  useGlobalKeywords: z.boolean().default(true),
  scheduleCron: cron.nullable().default(null),
  scheduleTimezone: z.string().trim().min(1).max(64).default('UTC'),
  regulatorRole: text(200).nullable().default(null),
  flagColors: z.array(hexColor).max(6).default([]),
  footerNote: text(1000).nullable().default(null),
  legacyStateFile: z
    .string()
    .regex(/^seen_[a-z0-9_-]+\.json$/, 'must look like seen_<key>.json')
    .nullable()
    .default(null),
});
export type MonitorSettings = z.infer<typeof monitorSettingsSchema>;


export const saveMonitorSchema = z.strictObject({
  source: monitorSourceSchema,
  settings: monitorSettingsSchema.default(monitorSettingsSchema.parse({})),
});
export type SaveMonitorInput = z.infer<typeof saveMonitorSchema>;


export const dryRunSchema = z.strictObject({
  useAi: z.boolean().default(false),

  aiLimit: z.number().int().min(1).max(50).default(10),
});
export type DryRunInput = z.infer<typeof dryRunSchema>;
