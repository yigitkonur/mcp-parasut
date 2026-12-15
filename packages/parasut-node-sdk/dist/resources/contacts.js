/**
 * Contacts Resource (Müşteri / Tedarikçi)
 *
 * Manage customers and suppliers.
 */
import { BaseResource } from './BaseResource.js';
// ============================================================================
// Resource
// ============================================================================
export class ContactsResource extends BaseResource {
    constructor(config) {
        super({
            ...config,
            basePath: '/contacts',
            resourceType: 'contacts',
        });
    }
    /**
     * Finds contacts by name (partial match).
     */
    async findByName(name) {
        return this.list({ filter: { name } });
    }
    /**
     * Finds a contact by tax number.
     */
    async findByTaxNumber(taxNumber) {
        return this.first({ filter: { tax_number: taxNumber } });
    }
    /**
     * Lists all customers.
     */
    async listCustomers() {
        return this.list({ filter: { account_type: 'customer' } });
    }
    /**
     * Lists all suppliers.
     */
    async listSuppliers() {
        return this.list({ filter: { account_type: 'supplier' } });
    }
    /**
     * Records a collection from the contact into a cash/bank account (Tahsilat).
     * Verified against the live API: contact_credit_transactions = Tahsilat, contact_debit_transactions = Ödeme.
     * Increases the account balance and reduces what the contact owes.
     */
    async collect(id, attributes) {
        return this.transport.post(this.buildPath(id, '/contact_credit_transactions'), { data: { type: 'transactions', attributes } });
    }
    /**
     * Records a payment to the contact from a cash/bank account (Ödeme).
     * Decreases the account balance and reduces what the company owes the contact.
     */
    async pay(id, attributes) {
        return this.transport.post(this.buildPath(id, '/contact_debit_transactions'), { data: { type: 'transactions', attributes } });
    }
}
//# sourceMappingURL=contacts.js.map