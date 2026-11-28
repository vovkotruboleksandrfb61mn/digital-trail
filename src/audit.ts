/** Append-only JSONL audit log of every tool call and gate decision in a scan. */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export class AuditLog {
  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  append(entry: Record<string, unknown>): void {
    appendFileSync(this.path, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
  }
}
