import { ConsoleLogger } from '@nestjs/common';
import * as fs from 'fs';

/**
 * Console logger that also appends every line to a log file, matching the
 * Python monitor's two handlers (group_monitor.log + stdout) and its
 * "%(asctime)s [%(levelname)s] %(message)s" format in the file.
 */
export class FileLogger extends ConsoleLogger {
  constructor(private readonly file: string) {
    super();
  }

  log(message: unknown, context?: string) {
    super.log(message, ...(context ? [context] : []));
    this.write('INFO', message);
  }

  warn(message: unknown, context?: string) {
    super.warn(message, ...(context ? [context] : []));
    this.write('WARNING', message);
  }

  error(message: unknown, stackOrContext?: string, context?: string) {
    super.error(message, ...[stackOrContext, context].filter((x): x is string => !!x));
    this.write('ERROR', message);
  }

  private write(level: string, message: unknown) {
    const ts = new Date().toISOString().replace('T', ' ').replace('Z', '');
    try {
      fs.appendFileSync(this.file, `${ts} [${level}] ${String(message)}\n`, 'utf-8');
    } catch {
      /* logging must never break a run */
    }
  }
}
