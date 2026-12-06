-- Phase 5: tenant-aware monitoring pipeline.
-- D4: subscriptions can name 'review' recipients for bulk batches.
ALTER TYPE "RecipientType" ADD VALUE 'review';

-- Per-regulator cut-over switch: legacy -> shadow -> database (one regulator at a time).
CREATE TYPE "PipelineMode" AS ENUM ('legacy', 'shadow', 'database');
ALTER TABLE "regulator_monitors" ADD COLUMN "pipeline_mode" "PipelineMode" NOT NULL DEFAULT 'legacy';
