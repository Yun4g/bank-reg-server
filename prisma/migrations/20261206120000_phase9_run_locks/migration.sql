-- Phase 9: one run per regulator at a time, across processes and instances.
CREATE TABLE "run_locks" (
    "regulator_key" TEXT NOT NULL,
    "holder" TEXT NOT NULL,
    "locked_until" TIMESTAMPTZ(6) NOT NULL,
    "acquired_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "run_locks_pkey" PRIMARY KEY ("regulator_key")
);
