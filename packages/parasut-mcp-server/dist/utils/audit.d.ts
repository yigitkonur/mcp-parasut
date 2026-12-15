/**
 * Audit Log
 *
 * Every write operation is appended to a JSON Lines file (one JSON object per line):
 * what was requested, what Paraşüt returned, and when. This gives a full trail of
 * changes made through the MCP server and lets batch runs resume safely.
 *
 * Location: PARASUT_AUDIT_LOG, or ~/.parasut-mcp/audit.jsonl by default.
 */
export interface AuditEntry {
    at: string;
    tool: string;
    ref?: string | undefined;
    request: unknown;
    result?: unknown;
    error?: string | undefined;
}
export declare function auditLogPath(): string;
export declare function writeAudit(entry: Omit<AuditEntry, 'at'>): Promise<void>;
/**
 * Returns the refs that already completed successfully, so a batch that stopped
 * halfway (rate limit, network) can be re-run without creating duplicates.
 */
export declare function completedRefs(): Promise<Set<string>>;
//# sourceMappingURL=audit.d.ts.map