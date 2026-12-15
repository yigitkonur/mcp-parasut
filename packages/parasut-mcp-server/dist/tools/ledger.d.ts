/**
 * Ledger Tools (Kasa/Banka hareketleri, cari tahsilat/ödeme, maaş, toplu işlem)
 *
 * Low-level write tools used for bank reconciliation:
 * - account_movement:   money in/out of a cash or bank account (no counterparty)
 * - transfer:           move money between two of the company's own accounts
 * - contact_payment:    collect from / pay to a contact (cari tahsilat / ödeme)
 * - pay_salary:         create a salary record for an employee and pay it
 * - delete_transaction: remove a wrong cash/bank movement
 * - delete_salary: remove a salary record (delete its payments first)
 * - create_employee: add an employee, optionally archived (= left the company)
 * - delete_employee: remove an employee created by mistake
 * - archive_employee: mark an existing employee as left
 * - unarchive_employee: undo archive_employee
 * - apply_batch:        run many of the above from a reviewed JSON file
 * - undo_batch:         reverse a batch using what the audit log recorded
 * - create_account / rename_account: cash or bank accounts (setup)
 * - create_category:    item category (e.g. a contact group)
 * - create_contact_cari: contact with an optional category (setup)
 * - list_all_employees: read-only, includes archived employees
 *
 * Every write needs confirm=true (otherwise it only previews) and is written
 * to the audit log (see utils/audit.ts).
 */
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { type ToolResponse } from '../utils/response.js';
export declare const handleAccountMovement: (args: unknown) => Promise<ToolResponse>;
export declare const handleTransfer: (args: unknown) => Promise<ToolResponse>;
export declare const handleContactPayment: (args: unknown) => Promise<ToolResponse>;
export declare const handlePaySalary: (args: unknown) => Promise<ToolResponse>;
export declare const handleDeleteTransaction: (args: unknown) => Promise<ToolResponse>;
export declare const handleDeleteSalary: (args: unknown) => Promise<ToolResponse>;
export declare const handleCreateEmployee: (args: unknown) => Promise<ToolResponse>;
export declare const handleDeleteEmployee: (args: unknown) => Promise<ToolResponse>;
export declare const handleArchiveEmployee: (args: unknown) => Promise<ToolResponse>;
export declare function handleApplyBatch(args: unknown): Promise<ToolResponse>;
export declare const ledgerTools: Tool[];
export declare function handleUndoBatch(args: unknown): Promise<ToolResponse>;
/** Lists every employee, archived ones included (list_employees shows only active). */
export declare function handleListAllEmployees(): Promise<ToolResponse>;
/**
 * Tool name -> handler for every ledger tool. Kept in this module (not in the
 * registry) so the optional hot reload picks up new tools without a restart.
 */
export declare const ledgerHandlers: Record<string, (args: unknown) => Promise<ToolResponse>>;
//# sourceMappingURL=ledger.d.ts.map