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
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { getClient } from '../client.js';
import { formatSuccess } from '../utils/response.js';
import { handleError } from '../utils/errors.js';
import { writeAudit, completedRefs, auditLogPath } from '../utils/audit.js';
// ============================================================================
// Operation schemas (shared by single tools and apply_batch)
// ============================================================================
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-MM-DD olmalı');
const amount = z.number().positive();
const AccountMovementOp = z.object({
    op: z.literal('account_movement'),
    account_id: z.string(),
    direction: z.enum(['in', 'out']),
    amount,
    date,
    description: z.string().optional(),
    ref: z.string().optional(),
});
const TransferOp = z.object({
    op: z.literal('transfer'),
    from_account_id: z.string(),
    to_account_id: z.string(),
    amount,
    /** Amount arriving in the target account, when currencies differ */
    to_amount: amount.optional(),
    date,
    description: z.string().optional(),
    ref: z.string().optional(),
});
const ContactPaymentOp = z.object({
    op: z.literal('contact_payment'),
    contact_id: z.string(),
    account_id: z.string(),
    direction: z.enum(['collect', 'pay']),
    amount,
    date,
    description: z.string().optional(),
    // Needed when the account is in another currency than TRL (Paraşüt asks for it)
    exchange_rate: z.number().positive().optional(),
    ref: z.string().optional(),
});
const PaySalaryOp = z.object({
    op: z.literal('pay_salary'),
    employee_id: z.string(),
    account_id: z.string(),
    category_id: z.string().optional(),
    amount,
    date,
    description: z.string().optional(),
    ref: z.string().optional(),
});
const DeleteTransactionOp = z.object({
    op: z.literal('delete_transaction'),
    transaction_id: z.string(),
    ref: z.string().optional(),
});
const DeleteSalaryOp = z.object({
    op: z.literal('delete_salary'),
    salary_id: z.string(),
    ref: z.string().optional(),
});
// Paraşüt keeps no hire/leave dates for employees; "archived" is how a leaver is shown.
const CreateEmployeeOp = z.object({
    op: z.literal('create_employee'),
    name: z.string().min(1),
    iban: z.string().optional(),
    email: z.string().optional(),
    category_id: z.string().optional(),
    archived: z.boolean().optional(),
    ref: z.string().optional(),
});
const DeleteEmployeeOp = z.object({
    op: z.literal('delete_employee'),
    employee_id: z.string(),
    ref: z.string().optional(),
});
const ArchiveEmployeeOp = z.object({
    op: z.literal('archive_employee'),
    employee_id: z.string(),
    ref: z.string().optional(),
});
const UnarchiveEmployeeOp = z.object({
    op: z.literal('unarchive_employee'),
    employee_id: z.string(),
    ref: z.string().optional(),
});
const CreateAccountOp = z.object({
    op: z.literal('create_account'),
    name: z.string().min(1),
    currency: z.enum(['TRL', 'USD', 'EUR', 'GBP']).default('TRL'),
    account_type: z.enum(['cash', 'bank']).default('bank'),
    iban: z.string().optional(),
    bank_name: z.string().optional(),
    ref: z.string().optional(),
});
const RenameAccountOp = z.object({
    op: z.literal('rename_account'),
    account_id: z.string(),
    name: z.string().min(1),
    ref: z.string().optional(),
});
const CreateCategoryOp = z.object({
    op: z.literal('create_category'),
    name: z.string().min(1),
    category_type: z.enum(['Contact', 'Employee', 'Salary', 'PurchaseBill', 'SalesInvoice', 'Product', 'BankFee', 'Tax']),
    ref: z.string().optional(),
});
const CreateContactOp = z.object({
    op: z.literal('create_contact_cari'),
    name: z.string().min(1),
    account_type: z.enum(['customer', 'supplier']).default('supplier'),
    category_id: z.string().optional(),
    tax_number: z.string().optional(),
    ref: z.string().optional(),
});
// Read-only: lets a batch look records up and save them to the results file.
const LookupEmployeesOp = z.object({
    op: z.literal('lookup_employees'),
    name_contains: z.string().min(1),
    ref: z.string().optional(),
});
// Read-only exports, written to the results file for checking against bank statements
const ExportTransactionsOp = z.object({ op: z.literal('export_transactions'), account_id: z.string(), ref: z.string().optional() });
const ExportBillsOp = z.object({ op: z.literal('export_bills'), created_since: z.string().optional(), ref: z.string().optional() });
// Read-only: bills of a date range with their lines and payments
const ExportBillDetailsOp = z.object({ op: z.literal('export_bill_details'), date_from: date, date_to: date, ref: z.string().optional() });
const ExportContactsOp = z.object({ op: z.literal('export_contacts'), ref: z.string().optional() });
const ExportSalariesOp = z.object({ op: z.literal('export_salaries'), created_since: z.string().optional(), ref: z.string().optional() });
// Expense records paid from an account: tax/SGK (vergi) and bank fees (banka gideri)
// Salary owed but not paid yet (shows as the employee's open balance)
const CreateSalaryOp = z.object({
    op: z.literal('create_salary_unpaid'),
    employee_id: z.string(),
    amount,
    date,
    description: z.string().optional(),
    ref: z.string().optional(),
});
const ExportBankFeesOp = z.object({ op: z.literal('export_bank_fees'), created_since: z.string(), ref: z.string().optional() });
const ProbeBankFeesOp = z.object({ op: z.literal('probe_bank_fees'), from_id: z.number(), to_id: z.number(), ref: z.string().optional() });
const DeleteBankFeeOp = z.object({ op: z.literal('delete_bank_fee'), bank_fee_id: z.string(), ref: z.string().optional() });
const PayTaxOp = z.object({
    op: z.literal('pay_tax'),
    account_id: z.string(),
    amount,
    date,
    description: z.string(),
    category_id: z.string().optional(),
    ref: z.string().optional(),
});
const PayBankFeeOp = z.object({
    op: z.literal('pay_bank_fee'),
    account_id: z.string(),
    amount,
    date,
    description: z.string(),
    currency: z.enum(['TRL', 'USD', 'EUR', 'GBP']).default('TRL'),
    exchange_rate: z.number().positive().optional(),
    ref: z.string().optional(),
});
const PayDocumentOp = z.object({
    op: z.literal('pay_document'),
    kind: z.enum(['sales_invoice', 'purchase_bill', 'salary', 'tax']),
    id: z.string(),
    account_id: z.string(),
    amount,
    date,
    description: z.string().optional(),
    ref: z.string().optional(),
});
// Purchase bill without line items (Paraşüt "basic" form), e.g. an instalment of a contract
const billFields = {
    /** VAT included */
    net_total: amount,
    total_vat: z.number().min(0),
    issue_date: date,
    due_date: date,
    description: z.string(),
    ref: z.string().optional(),
};
const CreateBillBasicOp = z.object({ op: z.literal('create_bill_basic'), supplier_id: z.string(), category_id: z.string().optional(), invoice_no: z.string().optional(), ...billFields });
const UpdateBillBasicOp = z.object({ op: z.literal('update_bill_basic'), id: z.string(), ...billFields });
const InspectDocOp = z.object({ op: z.literal('inspect_document'), kind: z.enum(['sales_invoice', 'purchase_bill']), id: z.string(), ref: z.string().optional() });
const InspectTransactionOp = z.object({ op: z.literal('inspect_transaction'), transaction_id: z.string(), ref: z.string().optional() });
// Salary payments booked on the wrong account / duplicated
const MoveSalaryPaymentOp = z.object({
    op: z.literal('move_salary_payment'),
    transaction_id: z.string(),
    to_account_id: z.string(),
    date: z.string().optional(),
    ref: z.string().optional(),
});
const DeleteSalaryWithPaymentOp = z.object({
    op: z.literal('delete_salary_with_payment'),
    transaction_id: z.string(),
    ref: z.string().optional(),
});
const Operation = z.discriminatedUnion('op', [
    AccountMovementOp,
    TransferOp,
    ContactPaymentOp,
    PaySalaryOp,
    DeleteTransactionOp,
    DeleteSalaryOp,
    CreateEmployeeOp,
    DeleteEmployeeOp,
    ArchiveEmployeeOp,
    UnarchiveEmployeeOp,
    CreateAccountOp,
    RenameAccountOp,
    CreateCategoryOp,
    CreateContactOp,
    LookupEmployeesOp,
    ExportTransactionsOp,
    ExportSalariesOp,
    ExportBillsOp,
    ExportContactsOp,
    ExportBillDetailsOp,
    InspectTransactionOp,
    InspectDocOp,
    PayDocumentOp,
    CreateBillBasicOp,
    UpdateBillBasicOp,
    PayTaxOp,
    PayBankFeeOp,
    CreateSalaryOp,
    ExportBankFeesOp,
    DeleteBankFeeOp,
    ProbeBankFeesOp,
    MoveSalaryPaymentOp,
    DeleteSalaryWithPaymentOp,
]);
const confirm = z.boolean().optional();
// ============================================================================
// Execution
// ============================================================================
function txAttrs(op) {
    return {
        data: {
            type: 'transactions',
            attributes: {
                date: op.date,
                amount: op.amount,
                ...(op.description !== undefined && { description: op.description }),
            },
        },
    };
}
/** Executes one operation against Paraşüt and returns the created/affected ids. */
async function execute(op) {
    const client = getClient();
    switch (op.op) {
        case 'account_movement': {
            const res = op.direction === 'in'
                ? await client.accounts.debit(op.account_id, txAttrs(op))
                : await client.accounts.credit(op.account_id, txAttrs(op));
            return { transaction_id: res.data.id };
        }
        case 'transfer': {
            // The public API has no single "virman" endpoint, so a transfer is two linked
            // movements with the same description: out of one account, into the other.
            // Paraşüt books from the account's side: debit_transactions = money in, credit_transactions = money out.
            const desc = op.description ?? 'Virman';
            // Each leg is retried on its own: retrying the whole transfer after the first
            // leg succeeded would book that leg twice.
            const out = await retryCall(() => client.accounts.credit(op.from_account_id, txAttrs({ ...op, description: desc })));
            const inn = await retryCall(() => client.accounts.debit(op.to_account_id, txAttrs({ amount: op.to_amount ?? op.amount, date: op.date, description: desc })));
            return { out_transaction_id: out.data.id, in_transaction_id: inn.data.id };
        }
        case 'contact_payment': {
            const attrs = {
                date: op.date,
                amount: op.amount,
                account_id: Number(op.account_id),
                ...(op.description !== undefined && { description: op.description }),
                ...(op.exchange_rate !== undefined && { exchange_rate: op.exchange_rate }),
            };
            const res = op.direction === 'collect'
                ? await client.contacts.collect(op.contact_id, attrs)
                : await client.contacts.pay(op.contact_id, attrs);
            return { transaction_id: res.data.id };
        }
        case 'pay_salary': {
            const salary = await retryCall(() => client.salaries.create({
                data: {
                    type: 'salaries',
                    attributes: {
                        issue_date: op.date,
                        due_date: op.date,
                        currency: 'TRL',
                        description: op.description ?? 'Maaş',
                        net_total: op.amount,
                    },
                    relationships: {
                        employee: { data: { id: op.employee_id, type: 'employees' } },
                        ...(op.category_id && { category: { data: { id: op.category_id, type: 'item_categories' } } }),
                    },
                },
            }));
            const payment = await retryCall(() => client.salaries.pay(salary.data.id, {
                data: {
                    type: 'payments',
                    attributes: {
                        date: op.date,
                        amount: op.amount,
                        account_id: Number(op.account_id),
                        ...(op.description !== undefined && { description: op.description }),
                    },
                },
            }));
            return { salary_id: salary.data.id, payment_id: payment.data.id };
        }
        case 'delete_transaction': {
            // Keep a copy of what is deleted in the audit log, so it can be re-entered by hand.
            const before = await client.transactions.get(op.transaction_id).then((r) => r.data).catch(() => null);
            // Deleting is safe to repeat: on a network error retry, and "not found" after
            // a lost response means the first attempt already deleted it.
            for (let attempt = 0;; attempt++) {
                try {
                    await retryCall(() => client.transactions.delete(op.transaction_id));
                    break;
                }
                catch (error) {
                    const msg = error instanceof Error ? error.message : String(error);
                    if (/not found|404/i.test(msg) && (before === null || attempt > 0))
                        return { deleted: op.transaction_id, before, already_gone: true };
                    if (!/fetch failed|network|ECONNRESET|ETIMEDOUT/i.test(msg) || attempt >= 4)
                        throw error;
                    await sleep(5_000 * (attempt + 1));
                }
            }
            return { deleted: op.transaction_id, before };
        }
        case 'delete_salary': {
            await client.salaries.delete(op.salary_id);
            return { deleted_salary: op.salary_id };
        }
        case 'create_employee': {
            const res = await client.employees.create({
                data: {
                    type: 'employees',
                    attributes: {
                        name: op.name,
                        ...(op.iban !== undefined && { iban: op.iban }),
                        ...(op.email !== undefined && { email: op.email }),
                    },
                    ...(op.category_id && {
                        relationships: { category: { data: { id: op.category_id, type: 'item_categories' } } },
                    }),
                },
            });
            const id = res.data.id;
            // Archiving is a separate call; a leaver is created first, then archived.
            // Never throw after the employee exists: a retry would create a duplicate.
            if (!op.archived)
                return { employee_id: id, archived: false };
            for (let attempt = 0; attempt < 6; attempt++) {
                try {
                    await client.employees.archive(id);
                    return { employee_id: id, archived: true };
                }
                catch (error) {
                    if (attempt === 5)
                        return { employee_id: id, archived: false, archive_error: String(error) };
                    await sleep(10_000 * (attempt + 1));
                }
            }
            return { employee_id: id, archived: false };
        }
        case 'delete_employee': {
            await client.employees.delete(op.employee_id);
            return { deleted_employee: op.employee_id };
        }
        case 'archive_employee': {
            await client.employees.archive(op.employee_id);
            return { archived_employee: op.employee_id };
        }
        case 'create_account': {
            const res = await client.accounts.create({
                data: {
                    type: 'accounts',
                    attributes: {
                        name: op.name,
                        currency: op.currency,
                        account_type: op.account_type,
                        ...(op.iban !== undefined && { iban: op.iban }),
                        ...(op.bank_name !== undefined && { bank_name: op.bank_name }),
                    },
                },
            });
            return { account_id: res.data.id };
        }
        case 'rename_account': {
            await client.accounts.update(op.account_id, {
                data: { id: op.account_id, type: 'accounts', attributes: { name: op.name } },
            });
            return { renamed_account: op.account_id, name: op.name };
        }
        case 'create_category': {
            const res = await client.itemCategories.create({
                data: { type: 'item_categories', attributes: { name: op.name, category_type: op.category_type } },
            });
            return { category_id: res.data.id };
        }
        case 'create_contact_cari': {
            const res = await client.contacts.create({
                data: {
                    type: 'contacts',
                    attributes: {
                        name: op.name,
                        account_type: op.account_type,
                        ...(op.tax_number !== undefined && { tax_number: op.tax_number }),
                    },
                    ...(op.category_id && {
                        relationships: { category: { data: { id: op.category_id, type: 'item_categories' } } },
                    }),
                },
            });
            return { contact_id: res.data.id };
        }
        case 'move_salary_payment':
        case 'delete_salary_with_payment': {
            // Find the salary this payment belongs to before deleting the payment.
            const tx = await retryCall(() => client.transactions.get(op.transaction_id, { include: ['payments.payable'] }));
            const inc = (tx.included) ?? [];
            const payment = inc.find((i) => i.type === 'payments');
            const salaryRef = payment?.relationships?.['payable']?.data;
            if (!payment || !salaryRef)
                throw new Error('Bu hareket bir ödeme değil');
            const isBill = salaryRef.type === 'purchase_bills';
            const isInvoice = salaryRef.type === 'sales_invoices';
            if (!isBill && !isInvoice && salaryRef.type !== 'salaries')
                throw new Error('Bu hareket maaş, gider ya da satış faturası ödemesi değil');
            if (isBill && op.op === 'delete_salary_with_payment')
                throw new Error('Gider faturası silinmez, sadece ödemesi taşınabilir');
            const amount = Number(payment.attributes['amount']);
            const date = (op.op === 'move_salary_payment' && op.date) || String(payment.attributes['date']);
            await retryCall(() => client.transactions.delete(op.transaction_id));
            if (op.op === 'delete_salary_with_payment') {
                await retryCall(() => client.salaries.delete(salaryRef.id));
                return { deleted_transaction: op.transaction_id, deleted_salary: salaryRef.id, amount, date };
            }
            const body = { data: { type: 'payments', attributes: { date, amount, account_id: Number(op.to_account_id) } } };
            const paid = await retryCall(() => isInvoice ? client.salesInvoices.pay(salaryRef.id, body) : isBill ? client.purchaseBills.pay(salaryRef.id, body) : client.salaries.pay(salaryRef.id, body));
            return { salary_id: salaryRef.id, deleted_transaction: op.transaction_id, payment_id: paid.data.id, amount, date };
        }
        case 'export_bank_fees': {
            const rows = [];
            for (let page = 1; page < 100; page++) {
                const res = await retryCall(() => client.bankFees.list({ page: { number: page, size: 25 }, sort: '-id' }));
                let older = false;
                for (const t of res.data) {
                    const a = t.attributes;
                    if (String(a['created_at']) < op.created_since) {
                        older = true;
                        continue;
                    }
                    rows.push({ id: t.id, issue_date: a['issue_date'], net_total: a['net_total'], remaining: a['remaining'], currency: a['currency'], description: a['description'] });
                }
                if (older || res.data.length < 25)
                    break;
                await sleep(300);
            }
            return { count: rows.length, bank_fees: rows };
        }
        case 'probe_bank_fees': {
            const found = [];
            for (let id = op.from_id; id <= op.to_id; id++) {
                try {
                    const r = await retryCall(() => client.bankFees.get(id));
                    const a = r.data.attributes;
                    found.push({ id: String(id), net_total: a['net_total'], remaining: a['remaining'], currency: a['currency'], issue_date: a['issue_date'], description: a['description'] });
                }
                catch { /* not a bank fee */ }
                await sleep(150);
            }
            return { found };
        }
        case 'delete_bank_fee': {
            await retryCall(() => client.bankFees.delete(op.bank_fee_id));
            return { deleted_bank_fee: op.bank_fee_id };
        }
        case 'create_salary_unpaid': {
            const salary = await retryCall(() => client.salaries.create({
                data: {
                    type: 'salaries',
                    attributes: { issue_date: op.date, due_date: op.date, currency: 'TRL', description: op.description ?? 'Maaş', net_total: op.amount },
                    relationships: { employee: { data: { id: op.employee_id, type: 'employees' } } },
                },
            }));
            return { salary_id: salary.data.id };
        }
        case 'pay_tax': {
            const tax = await retryCall(() => client.taxes.create({
                data: {
                    type: 'taxes',
                    attributes: { description: op.description, issue_date: op.date, due_date: op.date, net_total: op.amount, currency: 'TRL' },
                    ...(op.category_id && { relationships: { category: { data: { id: op.category_id, type: 'item_categories' } } } }),
                },
            }));
            const pay = await retryCall(() => client.taxes.pay(tax.data.id, {
                data: { type: 'payments', attributes: { date: op.date, amount: op.amount, account_id: Number(op.account_id) } },
            }));
            return { tax_id: tax.data.id, payment_id: pay.data.id };
        }
        case 'pay_bank_fee': {
            const fee = await retryCall(() => client.bankFees.create({
                data: {
                    type: 'bank_fees',
                    attributes: {
                        description: op.description, issue_date: op.date, due_date: op.date, net_total: op.amount, currency: op.currency,
                        ...(op.exchange_rate !== undefined && { exchange_rate: op.exchange_rate }),
                    },
                },
            }));
            let pay;
            try {
                pay = await retryCall(() => client.bankFees.pay(fee.data.id, {
                    data: { type: 'payments', attributes: { date: op.date, amount: op.amount, account_id: Number(op.account_id), ...(op.exchange_rate !== undefined && { exchange_rate: op.exchange_rate }) } },
                }));
            }
            catch (error) {
                // Do not leave an unpaid fee behind: remove it and report the payment error.
                await retryCall(() => client.bankFees.delete(fee.data.id)).catch(() => undefined);
                throw new Error(`Banka gideri ödemesi başarısız (kayıt geri alındı): ${error instanceof Error ? error.message : String(error)}`);
            }
            return { bank_fee_id: fee.data.id, payment_id: pay.data.id };
        }
        case 'pay_document': {
            const body = { data: { type: 'payments', attributes: { date: op.date, amount: op.amount, account_id: Number(op.account_id), ...(op.description && { notes: op.description }) } } };
            const res = await retryCall(() => (op.kind === 'sales_invoice' ? client.salesInvoices.pay(op.id, body) : op.kind === 'salary' ? client.salaries.pay(op.id, body) : op.kind === 'tax' ? client.taxes.pay(op.id, body) : client.purchaseBills.pay(op.id, body)));
            const inc = res.included ?? [];
            return { payment_id: res.data.id, transaction_id: inc.find((i) => i.type === 'transactions')?.id ?? null };
        }
        case 'create_bill_basic': {
            const bill = await client.purchaseBills.create({
                data: {
                    type: 'purchase_bills',
                    attributes: { item_type: 'purchase_bill', description: op.description, issue_date: op.issue_date, due_date: op.due_date, currency: 'TRL', net_total: op.net_total, total_vat: op.total_vat, ...(op.invoice_no && { invoice_no: op.invoice_no }) },
                    relationships: {
                        supplier: { data: { id: op.supplier_id, type: 'contacts' } },
                        ...(op.category_id && { category: { data: { id: op.category_id, type: 'item_categories' } } }),
                    },
                },
            });
            return { bill_id: bill.data.id, net_total: bill.data.attributes.net_total };
        }
        case 'update_bill_basic': {
            const before = await retryCall(() => client.purchaseBills.get(op.id));
            const old = before.data.attributes;
            // A paid bill must keep its total, otherwise the payment no longer matches.
            if (Number(old.total_paid ?? 0) > 0)
                throw new Error('Ödemesi olan fatura değiştirilmez');
            const bill = await retryCall(() => client.purchaseBills.update(op.id, {
                data: {
                    id: op.id,
                    type: 'purchase_bills',
                    attributes: { item_type: 'purchase_bill', description: op.description, issue_date: op.issue_date, due_date: op.due_date, currency: 'TRL', net_total: op.net_total, total_vat: op.total_vat },
                },
            }));
            return {
                bill_id: op.id,
                net_total: bill.data.attributes.net_total,
                before: { net_total: old.net_total, total_vat: old.total_vat, issue_date: old.issue_date, due_date: old.due_date, description: old.description },
            };
        }
        case 'inspect_document': {
            const r = (op.kind === 'sales_invoice' ? client.salesInvoices : client.purchaseBills);
            const res = await retryCall(() => r.get(op.id, { include: ['payments', 'payments.transaction', 'category'] }));
            return { data: res.data, included: res.included ?? null };
        }
        case 'inspect_transaction': {
            const res = await retryCall(() => client.transactions.get(op.transaction_id, { include: ['payments.payable', 'debit_account', 'credit_account'] }));
            return { data: res.data, included: res.included ?? null };
        }
        case 'export_transactions': {
            const rows = [];
            for (let page = 1; page < 400; page++) {
                const res = await retryCall(() => client.transactions.listForAccount(op.account_id, { page: { number: page, size: 25 } }));
                for (const t of res.data) {
                    const a = t.attributes;
                    rows.push({ id: t.id, date: a['date'], type: a['transaction_type'], debit: a['debit_amount'], credit: a['credit_amount'], description: a['description'], created_at: a['created_at'] });
                }
                if (res.data.length < 25)
                    break;
                await sleep(300);
            }
            return { count: rows.length, transactions: rows };
        }
        case 'export_bills': {
            const rows = [];
            for (let page = 1; page < 400; page++) {
                const res = await retryCall(() => client.purchaseBills.list({ page: { number: page, size: 25 }, sort: '-id', include: ['supplier', 'category'] }));
                let older = false;
                for (const t of res.data) {
                    const a = t.attributes;
                    if (op.created_since && String(a['created_at']) < op.created_since) {
                        older = true;
                        continue;
                    }
                    const rel = t.relationships;
                    rows.push({ id: t.id, supplier_id: rel?.['supplier']?.data?.id, category_id: rel?.['category']?.data?.id, invoice_no: a['invoice_no'], issue_date: a['issue_date'], due_date: a['due_date'], net_total: a['net_total'], currency: a['currency'], remaining: a['remaining'], description: a['description'], created_at: a['created_at'] });
                }
                if (older || res.data.length < 25)
                    break;
                await sleep(300);
            }
            return { count: rows.length, bills: rows };
        }
        case 'export_bill_details': {
            const rows = [];
            let seen = 0;
            for (let page = 1; page < 400; page++) {
                const res = (await retryCall(() => client.purchaseBills.list({ page: { number: page, size: 25 }, sort: 'id', include: ['supplier', 'category', 'details', 'details.product', 'payments', 'payments.transaction', 'active_e_document'] })));
                const inc = new Map((res.included ?? []).map((i) => [`${i.type}:${i.id}`, i]));
                const rel = (r, name) => {
                    const d = r.relationships?.[name]?.data;
                    return (Array.isArray(d) ? d : d ? [d] : []).map((x) => inc.get(`${x.type}:${x.id}`) ?? ({ ...x, attributes: { missing: true } }));
                };
                seen += res.data.length;
                for (const t of res.data) {
                    const day = String(t.attributes['issue_date']);
                    if (day < op.date_from || day > op.date_to)
                        continue;
                    rows.push({
                        id: t.id, attributes: t.attributes,
                        supplier: rel(t, 'supplier').map((x) => ({ id: x.id, name: x.attributes['name'] })),
                        category: rel(t, 'category').map((x) => x.attributes['name']),
                        details: rel(t, 'details').map((x) => ({ ...x.attributes, product: rel(x, 'product').map((y) => y.attributes['name']) })),
                        payments: rel(t, 'payments').map((x) => ({ id: x.id, ...x.attributes })),
                        e_document: rel(t, 'active_e_document').map((x) => ({ id: x.id, type: x.type })),
                    });
                }
                if (res.data.length < 25)
                    break;
                await sleep(1_000);
            }
            return { scanned: seen, count: rows.length, bills: rows };
        }
        case 'export_contacts': {
            const rows = [];
            for (let page = 1; page < 400; page++) {
                const res = await retryCall(() => client.contacts.list({ page: { number: page, size: 25 }, sort: 'id' }));
                for (const t of res.data) {
                    const a = t.attributes;
                    rows.push({ id: t.id, name: a['name'], tax_number: a['tax_number'], account_type: a['account_type'], trl_balance: a['trl_balance'], archived: a['archived'] });
                }
                if (res.data.length < 25)
                    break;
                await sleep(300);
            }
            return { count: rows.length, contacts: rows };
        }
        case 'export_salaries': {
            const rows = [];
            for (let page = 1; page < 400; page++) {
                const res = await retryCall(() => client.salaries.list({ page: { number: page, size: 25 }, sort: '-id' }));
                let older = false;
                for (const t of res.data) {
                    const a = t.attributes;
                    if (op.created_since && String(a['created_at']) < op.created_since) {
                        older = true;
                        continue;
                    }
                    rows.push({ id: t.id, issue_date: a['issue_date'], net_total: a['net_total'], remaining: a['remaining'], description: a['description'], created_at: a['created_at'] });
                }
                if (older || res.data.length < 25)
                    break;
                await sleep(300);
            }
            return { count: rows.length, salaries: rows };
        }
        case 'lookup_employees': {
            const norm = (t) => t.toLocaleLowerCase('tr-TR');
            const want = norm(op.name_contains);
            const found = [];
            for (const archived of [false, true]) {
                for (let page = 1; page < 50; page++) {
                    const res = await client.employees.list({ filter: { archived }, page: { number: page, size: 25 } });
                    for (const e of res.data) {
                        const a = e.attributes;
                        if (norm(a.name).includes(want))
                            found.push({ id: String(e.id), name: a.name, archived: a.archived === true });
                    }
                    if (res.data.length < 25)
                        break;
                }
            }
            return { found: [...new Map(found.map((e) => [e.id, e])).values()] };
        }
        case 'unarchive_employee': {
            await client.employees.unarchive(op.employee_id);
            return { unarchived_employee: op.employee_id };
        }
    }
}
/** Runs an operation with audit logging. Errors are logged and re-thrown. */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Runs an operation, waiting and retrying when Paraşüt answers "rate limit".
 * Paraşüt allows only a few requests per second, so long batches hit it.
 */
const isRateLimit = (error) => /rate limit|429|too many/i.test(error instanceof Error ? error.message : String(error));
/** Retries one API call when Paraşüt answers "rate limit". */
async function retryCall(fn) {
    for (let attempt = 0;; attempt++) {
        try {
            return await fn();
        }
        catch (error) {
            if (!isRateLimit(error) || attempt >= 5)
                throw error;
            await sleep(10_000 * (attempt + 1));
        }
    }
}
/** Operations made of several API calls retry each call themselves (see retryCall). */
const MULTI_STEP = new Set(['transfer', 'pay_salary', 'create_employee', 'move_salary_payment', 'delete_salary_with_payment', 'pay_tax', 'pay_bank_fee', 'update_bill_basic']);
async function executeWithRetry(op) {
    if (MULTI_STEP.has(op.op))
        return execute(op);
    for (let attempt = 0;; attempt++) {
        try {
            return await execute(op);
        }
        catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            if (!/rate limit|429|too many/i.test(msg) || attempt >= 5)
                throw error;
            await sleep(10_000 * (attempt + 1));
        }
    }
}
async function executeAudited(op, tool) {
    try {
        const result = await executeWithRetry(op);
        await writeAudit({ tool, ref: op.ref, request: op, result });
        return result;
    }
    catch (error) {
        await writeAudit({ tool, ref: op.ref, request: op, error: error instanceof Error ? error.message : String(error) });
        throw error;
    }
}
function preview(op) {
    return formatSuccess({ preview: true, operation: op }, {
        summary: 'Önizleme: işlem henüz yapılmadı',
        notes: ['Uygulamak için aynı çağrıyı confirm=true ile tekrarlayın.'],
    });
}
// ============================================================================
// Single-operation handlers
// ============================================================================
function singleHandler(schema, opName, label) {
    return async (args) => {
        try {
            const parsed = schema.and(z.object({ confirm })).parse({ ...args, op: opName });
            const { confirm: ok, ...rest } = parsed;
            const op = Operation.parse({ ...rest, op: opName });
            if (!ok)
                return preview(op);
            const result = await executeAudited(op, opName);
            return formatSuccess({ operation: op, result }, { summary: `${label} kaydedildi` });
        }
        catch (error) {
            return handleError(error, { operation: label });
        }
    };
}
export const handleAccountMovement = singleHandler(AccountMovementOp.omit({ op: true }), 'account_movement', 'Kasa/banka hareketi');
export const handleTransfer = singleHandler(TransferOp.omit({ op: true }), 'transfer', 'Virman');
export const handleContactPayment = singleHandler(ContactPaymentOp.omit({ op: true }), 'contact_payment', 'Cari tahsilat/ödeme');
export const handlePaySalary = singleHandler(PaySalaryOp.omit({ op: true }), 'pay_salary', 'Maaş ödemesi');
export const handleDeleteTransaction = singleHandler(DeleteTransactionOp.omit({ op: true }), 'delete_transaction', 'Hareket silme');
export const handleDeleteSalary = singleHandler(DeleteSalaryOp.omit({ op: true }), 'delete_salary', 'Maaş kaydı silme');
export const handleCreateEmployee = singleHandler(CreateEmployeeOp.omit({ op: true }), 'create_employee', 'Çalışan ekleme');
export const handleDeleteEmployee = singleHandler(DeleteEmployeeOp.omit({ op: true }), 'delete_employee', 'Çalışan silme');
export const handleArchiveEmployee = singleHandler(ArchiveEmployeeOp.omit({ op: true }), 'archive_employee', 'Çalışan arşivleme');
// ============================================================================
// Batch
// ============================================================================
const ApplyBatchSchema = z.object({
    file: z.string().describe('JSON dosyası: işlem dizisi'),
    confirm,
});
/**
 * Writes "<file>.sonuc.json": ref -> what Paraşüt returned (new record ids).
 * Later batches need these ids (e.g. a salary for an employee created earlier).
 */
async function writeResultsFile(file, ops) {
    const results = await auditResults();
    const out = {};
    for (const op of ops)
        if (op.ref && results.has(op.ref))
            out[op.ref] = results.get(op.ref);
    const path = file.replace(/\.json$/i, '') + '.sonuc.json';
    await fs.writeFile(path, JSON.stringify(out, null, 1), 'utf8');
    return path;
}
export async function handleApplyBatch(args) {
    try {
        const { file, confirm: ok } = ApplyBatchSchema.parse(args);
        const raw = JSON.parse(await fs.readFile(file, 'utf8'));
        const ops = z.array(Operation).parse(raw);
        // Every batch row must carry a unique ref so the run can resume safely.
        const refs = new Set();
        for (const op of ops) {
            if (!op.ref)
                throw new Error('Toplu işlemde her satırın "ref" alanı olmalı');
            if (refs.has(op.ref))
                throw new Error(`Tekrarlanan ref: ${op.ref}`);
            refs.add(op.ref);
        }
        const done = await completedRefs();
        const pending = ops.filter((op) => !done.has(op.ref));
        // Summary per operation type, so the batch can be reviewed before running
        const summary = {};
        for (const op of pending) {
            const key = op.op + ('direction' in op ? `:${op.direction}` : '');
            const s = (summary[key] ??= { count: 0, total: 0 });
            s.count += 1;
            s.total += 'amount' in op ? op.amount : 0;
        }
        for (const s of Object.values(summary))
            s.total = Math.round(s.total * 100) / 100;
        if (!ok) {
            return formatSuccess({ preview: true, file, total_rows: ops.length, already_done: ops.length - pending.length, to_run: pending.length, summary }, { summary: 'Toplu işlem önizlemesi', notes: ['Uygulamak için confirm=true ile tekrar çağırın.'] });
        }
        let applied = 0;
        for (const op of pending) {
            try {
                if (applied > 0)
                    await sleep(1_000);
                await executeAudited(op, 'apply_batch');
                applied += 1;
            }
            catch (error) {
                await writeResultsFile(file, ops);
                return formatSuccess({
                    stopped_at: op.ref,
                    error: error instanceof Error ? error.message : String(error),
                    applied_this_run: applied,
                    remaining: pending.length - applied,
                }, { summary: 'Toplu işlem durdu', notes: [`Hata düzeltilip aynı dosya tekrar çalıştırılabilir; tamamlanan satırlar atlanır. Kayıt: ${auditLogPath()}`] });
            }
        }
        const resultsFile = await writeResultsFile(file, ops);
        return formatSuccess({ applied, skipped_already_done: ops.length - pending.length, results_file: resultsFile }, { summary: 'Toplu işlem tamamlandı' });
    }
    catch (error) {
        return handleError(error, { operation: 'Toplu işlem' });
    }
}
// ============================================================================
// Tool definitions
// ============================================================================
const common = {
    date: { type: 'string', description: 'İşlem tarihi (YYYY-MM-DD)' },
    amount: { type: 'number', description: 'Tutar (pozitif)' },
    description: { type: 'string', description: 'Açıklama' },
    ref: { type: 'string', description: 'İsteğe bağlı referans (ör. banka ekstresi satırı)' },
    confirm: { type: 'boolean', description: 'true olmadan sadece önizleme yapar' },
};
export const ledgerTools = [
    {
        name: 'account_movement',
        description: 'Kasa/banka hesabına karşı tarafsız para girişi (in) veya çıkışı (out) kaydeder. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: { account_id: { type: 'string' }, direction: { type: 'string', enum: ['in', 'out'] }, ...common },
            required: ['account_id', 'direction', 'amount', 'date'],
        },
    },
    {
        name: 'transfer',
        description: 'Şirketin iki kasa/banka hesabı arasında virman kaydeder (çıkan ve giren iki hareket). Döviz farklıysa to_amount verin. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: {
                from_account_id: { type: 'string' },
                to_account_id: { type: 'string' },
                to_amount: { type: 'number', description: 'Hedef hesaba giren tutar (döviz farklıysa)' },
                ...common,
            },
            required: ['from_account_id', 'to_account_id', 'amount', 'date'],
        },
    },
    {
        name: 'contact_payment',
        description: 'Cariden tahsilat (collect: hesaba para girer) veya cariye ödeme (pay: hesaptan para çıkar) kaydeder. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: {
                contact_id: { type: 'string' },
                account_id: { type: 'string' },
                direction: { type: 'string', enum: ['collect', 'pay'] },
                exchange_rate: { type: 'number', description: 'Döviz hesabında zorunlu: 1 birim dövizin TL karşılığı' },
                ...common,
            },
            required: ['contact_id', 'account_id', 'direction', 'amount', 'date'],
        },
    },
    {
        name: 'pay_salary',
        description: 'Çalışana maaş kaydı açar ve aynı tutarı belirtilen hesaptan öder. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: {
                employee_id: { type: 'string' },
                account_id: { type: 'string' },
                category_id: { type: 'string', description: 'Gider kategorisi (ör. Personel Maaş)' },
                ...common,
            },
            required: ['employee_id', 'account_id', 'amount', 'date'],
        },
    },
    {
        name: 'delete_transaction',
        description: 'Yanlış bir kasa/banka hareketini siler. Geri alınamaz. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: { transaction_id: { type: 'string' }, ref: common.ref, confirm: common.confirm },
            required: ['transaction_id'],
        },
    },
    {
        name: 'delete_salary',
        description: 'Yanlış bir maaş kaydını siler. Önce ödemesini delete_transaction ile silin. Geri alınamaz. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: { salary_id: { type: 'string' }, ref: common.ref, confirm: common.confirm },
            required: ['salary_id'],
        },
    },
    {
        name: 'create_employee',
        description: 'Yeni çalışan kaydı açar. Ayrılmış çalışan için archived=true verin (Paraşüt giriş/çıkış tarihi tutmaz, arşiv = ayrıldı). confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string', description: 'Ad soyad' },
                iban: { type: 'string' },
                email: { type: 'string' },
                category_id: { type: 'string', description: 'Çalışan kategorisi (ör. şube veya şirket adı)' },
                archived: { type: 'boolean', description: 'true = ayrılmış çalışan olarak arşivle' },
                ref: common.ref,
                confirm: common.confirm,
            },
            required: ['name'],
        },
    },
    {
        name: 'delete_employee',
        description: 'Yanlışlıkla açılmış bir çalışan kaydını siler. Hareketi olan çalışan silinemez. Geri alınamaz. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: { employee_id: { type: 'string' }, ref: common.ref, confirm: common.confirm },
            required: ['employee_id'],
        },
    },
    {
        name: 'archive_employee',
        description: 'Mevcut bir çalışanı arşivler (ayrıldı olarak işaretler). Geçmiş kayıtları silinmez. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: { employee_id: { type: 'string' }, ref: common.ref, confirm: common.confirm },
            required: ['employee_id'],
        },
    },
    {
        name: 'apply_batch',
        description: 'Onaylanmış bir JSON dosyasındaki işlemleri sırayla uygular (account_movement, transfer, contact_payment, pay_salary, delete_transaction, delete_salary, create_employee, delete_employee, archive_employee). Her satırda benzersiz "ref" zorunlu; daha önce tamamlanan ref\'ler atlanır, böylece yarıda kalan iş tekrar çalıştırılabilir. confirm=true olmadan özet gösterir.',
        inputSchema: {
            type: 'object',
            properties: { file: { type: 'string', description: 'JSON dosyasının tam yolu' }, confirm: common.confirm },
            required: ['file'],
        },
    },
    {
        name: 'list_all_employees',
        description: 'Tüm çalışanları arşivdekiler dahil listeler (sadece okur).',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'create_account',
        description: 'Yeni kasa veya banka hesabı açar. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                currency: { type: 'string', enum: ['TRL', 'USD', 'EUR', 'GBP'] },
                account_type: { type: 'string', enum: ['cash', 'bank'] },
                iban: { type: 'string' },
                bank_name: { type: 'string' },
                ref: common.ref,
                confirm: common.confirm,
            },
            required: ['name'],
        },
    },
    {
        name: 'rename_account',
        description: 'Kasa/banka hesabının adını değiştirir. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: { account_id: { type: 'string' }, name: { type: 'string' }, ref: common.ref, confirm: common.confirm },
            required: ['account_id', 'name'],
        },
    },
    {
        name: 'create_category',
        description: 'Kategori açar (ör. carileri gruplamak için). confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                category_type: { type: 'string', enum: ['Contact', 'Employee', 'Salary', 'PurchaseBill', 'SalesInvoice', 'Product', 'BankFee', 'Tax'] },
                ref: common.ref,
                confirm: common.confirm,
            },
            required: ['name', 'category_type'],
        },
    },
    {
        name: 'create_contact_cari',
        description: 'Kategorisiyle birlikte cari kart açar. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                account_type: { type: 'string', enum: ['customer', 'supplier'] },
                category_id: { type: 'string' },
                tax_number: { type: 'string' },
                ref: common.ref,
                confirm: common.confirm,
            },
            required: ['name'],
        },
    },
    {
        name: 'undo_batch',
        description: 'apply_batch ile uygulanmış bir dosyayı geri alır: açılan kayıtları siler, arşivlenenleri geri açar. Silme işlemleri geri alınamaz, listede ayrıca gösterilir. Sondan başa doğru çalışır. confirm=true olmadan önizleme yapar.',
        inputSchema: {
            type: 'object',
            properties: { file: { type: 'string', description: 'Geri alınacak toplu işlem dosyasının tam yolu' }, confirm: common.confirm },
            required: ['file'],
        },
    },
];
// ============================================================================
// Undo
// ============================================================================
/** Latest successful audit result per ref. */
async function auditResults() {
    const out = new Map();
    let raw = '';
    try {
        raw = await fs.readFile(auditLogPath(), 'utf8');
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    for (const line of raw.split('\n')) {
        if (!line.trim())
            continue;
        try {
            const e = JSON.parse(line);
            if (e.ref && !e.error && e.result)
                out.set(e.ref, e.result);
        }
        catch {
            // ignore a corrupt line
        }
    }
    return out;
}
/** The operations that reverse one applied operation, or a reason it cannot be reversed. */
function reverseOf(op, result) {
    const ref = `undo:${op.ref}`;
    const id = (k) => String(result[k]);
    switch (op.op) {
        case 'account_movement':
        case 'contact_payment':
            return [{ op: 'delete_transaction', transaction_id: id('transaction_id'), ref }];
        case 'transfer':
            return [
                { op: 'delete_transaction', transaction_id: id('in_transaction_id'), ref: `${ref}:in` },
                { op: 'delete_transaction', transaction_id: id('out_transaction_id'), ref: `${ref}:out` },
            ];
        case 'pay_salary':
            // The payment must go first; its transaction id is not returned by Paraşüt,
            // so the salary is deleted directly and Paraşüt decides if that is allowed.
            return [{ op: 'delete_salary', salary_id: id('salary_id'), ref }];
        case 'create_employee':
            return [{ op: 'delete_employee', employee_id: id('employee_id'), ref }];
        case 'rename_account':
        case 'create_account':
        case 'create_category':
        case 'create_contact_cari':
            return 'Kurulum kaydı; gerekirse Paraşüt ekranından silinir';
        case 'lookup_employees':
        case 'export_transactions':
        case 'export_salaries':
        case 'export_bills':
        case 'export_contacts':
        case 'export_bill_details':
        case 'inspect_transaction':
        case 'inspect_document':
            return [];
        case 'create_bill_basic':
        case 'update_bill_basic':
        case 'pay_document':
        case 'pay_tax':
        case 'pay_bank_fee':
            return 'Kayıt Paraşüt ekranından silinir';
        case 'create_salary_unpaid':
            return [{ op: 'delete_salary', salary_id: id('salary_id'), ref }];
        case 'export_bank_fees':
        case 'delete_bank_fee':
        case 'probe_bank_fees':
            return [];
        case 'move_salary_payment':
            return 'Ödeme taşındı; geri almak için ödeme eski hesaba yeniden taşınmalı';
        case 'archive_employee':
            return [{ op: 'unarchive_employee', employee_id: op.employee_id, ref }];
        case 'unarchive_employee':
            return [{ op: 'archive_employee', employee_id: op.employee_id, ref }];
        default:
            return 'Silme işlemi geri alınamaz; silinen kaydın kopyası audit log\'da (before alanı)';
    }
}
export async function handleUndoBatch(args) {
    try {
        const { file, confirm: ok } = ApplyBatchSchema.parse(args);
        const ops = z.array(Operation).parse(JSON.parse(await fs.readFile(file, 'utf8')));
        const results = await auditResults();
        const done = await completedRefs();
        const plan = [];
        const notApplied = [];
        const irreversible = [];
        // Newest first: later rows may depend on earlier ones (e.g. a salary on a new employee).
        for (const op of [...ops].reverse()) {
            const result = op.ref ? results.get(op.ref) : undefined;
            if (!result) {
                notApplied.push(op.ref ?? '?');
                continue;
            }
            const rev = reverseOf(op, result);
            if (typeof rev === 'string') {
                irreversible.push({ ref: op.ref, reason: rev });
                continue;
            }
            plan.push(...rev.filter((r) => !done.has(r.ref)));
        }
        const summary = {};
        for (const r of plan)
            summary[r.op] = (summary[r.op] ?? 0) + 1;
        if (!ok) {
            return formatSuccess({ preview: true, file, to_undo: plan.length, summary, not_applied: notApplied.length, irreversible }, { summary: 'Geri alma önizlemesi', notes: ['Uygulamak için confirm=true ile tekrar çağırın.'] });
        }
        let undone = 0;
        for (const r of plan) {
            try {
                await executeAudited(r, 'undo_batch');
                undone += 1;
            }
            catch (error) {
                return formatSuccess({ stopped_at: r.ref, error: error instanceof Error ? error.message : String(error), undone_this_run: undone, remaining: plan.length - undone }, { summary: 'Geri alma durdu', notes: ['Tekrar çalıştırılabilir; geri alınanlar atlanır.'] });
            }
        }
        return formatSuccess({ undone, irreversible }, { summary: 'Geri alma tamamlandı' });
    }
    catch (error) {
        return handleError(error, { operation: 'Geri alma' });
    }
}
/** Lists every employee, archived ones included (list_employees shows only active). */
export async function handleListAllEmployees() {
    try {
        const client = getClient();
        const out = [];
        for (const archived of [false, true]) {
            for (let page = 1; page < 50; page++) {
                const res = await client.employees.list({ filter: { archived }, page: { number: page, size: 25 } });
                for (const e of res.data) {
                    const a = e.attributes;
                    out.push({ id: String(e.id), name: a.name, archived: a.archived === true });
                }
                if (res.data.length < 25)
                    break;
            }
        }
        const unique = [...new Map(out.map((e) => [e.id, e])).values()];
        return formatSuccess({ count: unique.length, employees: unique }, { summary: 'Tüm çalışanlar (arşiv dahil)' });
    }
    catch (error) {
        return handleError(error, { operation: 'Çalışan listesi' });
    }
}
/**
 * Tool name -> handler for every ledger tool. Kept in this module (not in the
 * registry) so the optional hot reload picks up new tools without a restart.
 */
export const ledgerHandlers = {
    account_movement: handleAccountMovement,
    transfer: handleTransfer,
    contact_payment: handleContactPayment,
    pay_salary: handlePaySalary,
    delete_transaction: handleDeleteTransaction,
    delete_salary: handleDeleteSalary,
    create_employee: handleCreateEmployee,
    delete_employee: handleDeleteEmployee,
    archive_employee: handleArchiveEmployee,
    unarchive_employee: singleHandler(UnarchiveEmployeeOp.omit({ op: true }), 'unarchive_employee', 'Çalışanı arşivden çıkarma'),
    apply_batch: handleApplyBatch,
    undo_batch: handleUndoBatch,
    list_all_employees: handleListAllEmployees,
    create_account: singleHandler(CreateAccountOp.omit({ op: true }), 'create_account', 'Hesap açma'),
    rename_account: singleHandler(RenameAccountOp.omit({ op: true }), 'rename_account', 'Hesap adı değiştirme'),
    create_category: singleHandler(CreateCategoryOp.omit({ op: true }), 'create_category', 'Kategori açma'),
    create_contact_cari: singleHandler(CreateContactOp.omit({ op: true }), 'create_contact_cari', 'Cari açma'),
};
//# sourceMappingURL=ledger.js.map