/**
 * Contacts Resource (Müşteri / Tedarikçi)
 *
 * Manage customers and suppliers.
 */
import { BaseResource, type ResourceConfig } from './BaseResource.js';
import type { JsonApiResource, JsonApiResponse } from '../generated/types.js';
export interface ContactAttributes {
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly contact_type?: 'person' | 'company';
    readonly balance?: number;
    readonly trl_balance?: number;
    readonly usd_balance?: number;
    readonly eur_balance?: number;
    readonly gbp_balance?: number;
    readonly short_name?: string;
    name: string;
    email?: string;
    account_type: 'customer' | 'supplier';
    tax_office?: string;
    tax_number?: string;
    district?: string;
    city?: string;
    address?: string;
    phone?: string;
    fax?: string;
    is_abroad?: boolean;
    archived?: boolean;
    iban?: string;
}
export interface Contact extends JsonApiResource<ContactAttributes> {
    type: 'contacts';
}
export interface ContactFilters {
    name?: string;
    email?: string;
    tax_number?: string;
    tax_office?: string;
    city?: string;
    account_type?: 'customer' | 'supplier';
}
export declare class ContactsResource extends BaseResource<Contact, ContactAttributes, ContactFilters> {
    constructor(config: Omit<ResourceConfig, 'basePath' | 'resourceType'>);
    /**
     * Finds contacts by name (partial match).
     */
    findByName(name: string): Promise<import("./BaseResource.js").PaginatedResponse<Contact>>;
    /**
     * Finds a contact by tax number.
     */
    findByTaxNumber(taxNumber: string): Promise<Contact | null>;
    /**
     * Lists all customers.
     */
    listCustomers(): Promise<import("./BaseResource.js").PaginatedResponse<Contact>>;
    /**
     * Lists all suppliers.
     */
    listSuppliers(): Promise<import("./BaseResource.js").PaginatedResponse<Contact>>;
    /**
     * Records a collection from the contact into a cash/bank account (Tahsilat).
     * Verified against the live API: contact_credit_transactions = Tahsilat, contact_debit_transactions = Ödeme.
     * Increases the account balance and reduces what the contact owes.
     */
    collect(id: string | number, attributes: ContactTransactionAttributes): Promise<JsonApiResponse<JsonApiResource<object, object>>>;
    /**
     * Records a payment to the contact from a cash/bank account (Ödeme).
     * Decreases the account balance and reduces what the company owes the contact.
     */
    pay(id: string | number, attributes: ContactTransactionAttributes): Promise<JsonApiResponse<JsonApiResource<object, object>>>;
}
export interface ContactTransactionAttributes {
    date: string;
    amount: number;
    account_id: number;
    description?: string;
    exchange_rate?: number;
}
//# sourceMappingURL=contacts.d.ts.map