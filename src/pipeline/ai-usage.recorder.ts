import { Inject, Injectable, Logger } from '@nestjs/common';
import { DB, Db } from '../db/database';
import { UsageListener } from '../monitor/ai.service';

/** Writes one ai_usage row per model call (Phase 6). Never throws into a run. */
@Injectable()
export class AiUsageRecorder {
  private readonly log = new Logger('AiUsage');

  constructor(@Inject(DB) private readonly db: Db | null) {}

  /** A listener for AiService calls, tagged with who the work was for. */
  for(tags: { tenantId?: string | null; regulatorKey?: string | null; publicationId?: string | null }): UsageListener {
    return (u) => {
      if (!this.db) return;
      this.db.aiUsage
        .create({
          data: {
            tenantId: tags.tenantId ?? null,
            regulatorKey: tags.regulatorKey ?? null,
            publicationId: tags.publicationId ?? null,
            purpose: u.purpose,
            model: u.model,
            inputTokens: u.inputTokens,
            outputTokens: u.outputTokens,
          },
        })
        .catch((e: unknown) => this.log.error(`Could not record AI usage: ${(e as Error).message}`));
    };
  }
}
