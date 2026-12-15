/**
 * Tool Registry
 *
 * Registers all tools and dispatches tool calls to handlers.
 */

import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';

// Import tool definitions
import { contactTools, handleSearchContacts, handleGetContact, handleCreateContact, handleUpdateContact } from './contacts.js';
import { invoiceTools, handleSearchInvoices, handleGetInvoice, handleCreateInvoice, handleCancelInvoice, handleRecoverInvoice, handleInvoicePdf, handleRecordInvoicePayment } from './invoices.js';
import { billTools, handleSearchBills, handleGetBill, handleCreateBill, handleRecordBillPayment } from './bills.js';
import { productTools, handleSearchProducts, handleGetProduct, handleCreateProduct, handleUpdateProduct } from './products.js';
import { edocumentTools, handleCheckEInvoiceInbox, handleSendEInvoice, handleSendEArchive, handleSendESmm } from './edocuments.js';
import { financialTools, handleListAccounts, handleSearchTransactions, handleCreateBankFee, handleGetFinancialSummary } from './financial.js';
import { inventoryTools, handleGetStockLevels, handleSearchStockMovements } from './inventory.js';
import { organizationTools, handleListCategories, handleListTags, handleListEmployees, handleCreateSalary, handleCreateTax } from './organization.js';
import * as ledgerModule from './ledger.js';

type ToolHandler = (args: unknown) => Promise<CallToolResult>;

// The ledger module can be swapped at runtime (see reloadLedger), so its tools
// and handlers are always read through this reference.
let ledger: typeof ledgerModule = ledgerModule;

/**
 * Re-imports ledger.js from disk and swaps it in. Used by the optional hot
 * reload (PARASUT_HOT_RELOAD=true) so changed ledger tools load without
 * restarting the MCP client. The query string bypasses Node's module cache;
 * shared modules (client, audit log) stay cached, so the session is kept.
 */
export async function reloadLedger(): Promise<void> {
  const url = new URL(`./ledger.js?v=${Date.now()}`, import.meta.url).href;
  const fresh = (await import(url)) as typeof ledgerModule;
  if (!Array.isArray(fresh.ledgerTools)) throw new Error('ledger.js has no ledgerTools export');
  ledger = fresh;
}

/** Ledger handlers come from the module itself, so a reload can add new tools too. */
function ledgerHandler(name: string): ToolHandler | undefined {
  return ledger.ledgerHandlers[name];
}

/** Tools that only read data. Every other tool changes records in Paraşüt. */
const READ_ONLY_TOOLS = new Set([
  'search_contacts', 'get_contact', 'search_invoices', 'get_invoice', 'invoice_pdf',
  'search_bills', 'get_bill', 'search_products', 'get_product', 'check_einvoice_inbox',
  'list_accounts', 'search_transactions', 'get_financial_summary', 'get_stock_levels',
  'search_stock_movements', 'list_categories', 'list_tags', 'list_employees',
]);

/** E-document tools send documents to GİB and cannot be undone. */
const E_DOCUMENT_TOOLS = new Set(['send_einvoice', 'send_earchive', 'send_esmm']);

function eDocumentsDisabled(): boolean {
  return process.env['PARASUT_DISABLE_EDOCUMENTS'] === 'true';
}

/** Comma-separated tool names to hide entirely, e.g. PARASUT_DISABLED_TOOLS=create_invoice,cancel_invoice */
function disabledTools(): Set<string> {
  return new Set((process.env['PARASUT_DISABLED_TOOLS'] ?? '').split(',').map((t) => t.trim()).filter(Boolean));
}

function isHidden(name: string): boolean {
  return (eDocumentsDisabled() && E_DOCUMENT_TOOLS.has(name)) || disabledTools().has(name);
}

// ============================================================================
// Tool Registry
// ============================================================================

/**
 * Returns all registered tools.
 */
export function getAllTools(): Tool[] {
  return [
    ...contactTools,
    ...invoiceTools,
    ...billTools,
    ...productTools,
    ...edocumentTools,
    ...financialTools,
    ...inventoryTools,
    ...organizationTools,
    ...ledger.ledgerTools,
  ]
    .filter((tool) => !isHidden(tool.name))
    .map((tool) => ({
      ...tool,
      // MCP tool annotations let clients (e.g. Claude Desktop) ask the user
      // before running a tool that changes data.
      annotations: READ_ONLY_TOOLS.has(tool.name)
        ? { readOnlyHint: true }
        : { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    }));
}

// ============================================================================
// Handler Map
// ============================================================================

const handlers: Record<string, ToolHandler> = {
  // Contacts
  search_contacts: handleSearchContacts,
  get_contact: handleGetContact,
  create_contact: handleCreateContact,
  update_contact: handleUpdateContact,

  // Invoices
  search_invoices: handleSearchInvoices,
  get_invoice: handleGetInvoice,
  create_invoice: handleCreateInvoice,
  cancel_invoice: handleCancelInvoice,
  recover_invoice: handleRecoverInvoice,
  invoice_pdf: handleInvoicePdf,
  record_invoice_payment: handleRecordInvoicePayment,

  // Bills
  search_bills: handleSearchBills,
  get_bill: handleGetBill,
  create_bill: handleCreateBill,
  record_bill_payment: handleRecordBillPayment,

  // Products
  search_products: handleSearchProducts,
  get_product: handleGetProduct,
  create_product: handleCreateProduct,
  update_product: handleUpdateProduct,

  // E-Documents
  check_einvoice_inbox: handleCheckEInvoiceInbox,
  send_einvoice: handleSendEInvoice,
  send_earchive: handleSendEArchive,
  send_esmm: handleSendESmm,

  // Financial
  list_accounts: handleListAccounts,
  search_transactions: handleSearchTransactions,
  create_bank_fee: handleCreateBankFee,
  get_financial_summary: handleGetFinancialSummary,

  // Inventory
  get_stock_levels: handleGetStockLevels,
  search_stock_movements: handleSearchStockMovements,

  // Organization
  list_categories: handleListCategories,
  list_tags: handleListTags,
  list_employees: handleListEmployees,
  create_salary: handleCreateSalary,
  create_tax: handleCreateTax,
};

// ============================================================================
// Dispatcher
// ============================================================================

/**
 * Handles a tool call by dispatching to the appropriate handler.
 */
export async function handleToolCall(
  name: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const handler = isHidden(name) ? undefined : (handlers[name] ?? ledgerHandler(name));

  if (!handler) {
    return {
      content: [
        {
          type: 'text',
          text: `Error: Unknown tool "${name}"\n\nAvailable tools:\n${Object.keys(handlers).map(t => `- ${t}`).join('\n')}`,
        },
      ],
      isError: true,
    };
  }

  try {
    return await handler(args);
  } catch (error) {
    // Catch any unhandled errors
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: [
        {
          type: 'text',
          text: `Error executing ${name}: ${message}\n\nThis may be a bug. Please try again or check your parameters.`,
        },
      ],
      isError: true,
    };
  }
}

// ============================================================================
// Tool Count Summary
// ============================================================================

/**
 * Returns a summary of registered tools by category.
 */
export function getToolSummary(): Record<string, number> {
  return {
    contacts: contactTools.length,
    invoices: invoiceTools.length,
    bills: billTools.length,
    products: productTools.length,
    edocuments: edocumentTools.length,
    financial: financialTools.length,
    inventory: inventoryTools.length,
    organization: organizationTools.length,
    total: getAllTools().length,
  };
}
