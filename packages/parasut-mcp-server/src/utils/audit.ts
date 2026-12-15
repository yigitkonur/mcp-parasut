/**
 * Audit Log
 *
 * Every write operation is appended to a JSON Lines file (one JSON object per line):
 * what was requested, what Paraşüt returned, and when. This gives a full trail of
 * changes made through the MCP server and lets batch runs resume safely.
 *
 * Location: PARASUT_AUDIT_LOG, or ~/.parasut-mcp/audit.jsonl by default.
 */

import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface AuditEntry {
  at: string;
  tool: string;
  ref?: string | undefined;
  request: unknown;
  result?: unknown;
  error?: string | undefined;
}

export function auditLogPath(): string {
  return process.env['PARASUT_AUDIT_LOG'] || join(homedir(), '.parasut-mcp', 'audit.jsonl');
}

export async function writeAudit(entry: Omit<AuditEntry, 'at'>): Promise<void> {
  const path = auditLogPath();
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.appendFile(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
}

/**
 * Returns the refs that already completed successfully, so a batch that stopped
 * halfway (rate limit, network) can be re-run without creating duplicates.
 */
export async function completedRefs(): Promise<Set<string>> {
  const done = new Set<string>();
  try {
    const raw = await fs.readFile(auditLogPath(), 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as AuditEntry;
        if (e.ref && !e.error) done.add(e.ref);
      } catch {
        // ignore a corrupt line
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return done;
}
