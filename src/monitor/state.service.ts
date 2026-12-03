import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { appConfig } from '../config/app.config';

/**
 * The "seen" list: every item ID already handled, one JSON file per country
 * (seen_ghana.json, ...). Same file format as the Python version (a sorted
 * JSON array, 2-space indent), so existing state carries over unchanged.
 */



@Injectable()
export class StateService {
  private file(stateFile: string): string {
    return path.resolve(appConfig().stateDir, stateFile);
  }

  load(stateFile: string): Set<string> {
    const f = this.file(stateFile);
    if (!fs.existsSync(f)) return new Set();
    return new Set(JSON.parse(fs.readFileSync(f, 'utf-8')) as string[]);
  }

  save(stateFile: string, seen: Set<string>): void {
    const sorted = [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    fs.writeFileSync(this.file(stateFile), JSON.stringify(sorted, null, 2), 'utf-8');
  }
}
