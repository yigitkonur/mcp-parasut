import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initializeClient, resetClient } from '../src/client.js';
import { handleSearchBills } from '../src/tools/bills.js';
import { handleSearchInvoices } from '../src/tools/invoices.js';
import { handleSearchTransactions } from '../src/tools/financial.js';
import { handleSearchStockMovements } from '../src/tools/inventory.js';

/** Behaves like the API: date filters match one exact day, pages hold 25 rows, sort is optional. */
function fakeList(dates: string[], field: string, calls: any[]) {
  return async (options: any) => {
    calls.push(options);
    const day = options.filter?.[field];
    if (day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`'${field}' is not a date`);
    let rows = dates.map((date, i) => ({ id: `r${i}`, attributes: { [field]: date } }));
    if (day) rows = rows.filter((r) => r.attributes[field] === day);
    if (options.sort === `-${field}`) rows.sort((a, b) => b.attributes[field]!.localeCompare(a.attributes[field]!));
    const { number, size } = options.page;
    return {
      data: rows.slice((number - 1) * size, number * size),
      meta: { total_count: rows.length, current_page: number, total_pages: Math.ceil(rows.length / size) },
    };
  };
}

/** One row per day from 1 January 2026, in an order that is not chronological. */
const days = Array.from({ length: 300 }, (_, i) =>
  new Date(Date.UTC(2026, 0, 1 + ((i * 7) % 300))).toISOString().slice(0, 10)
);
const text = (res: any): string => res.content[0].text;

describe('date ranges', () => {
  let calls: any[];

  beforeEach(() => {
    resetClient();
    calls = [];
    const client = initializeClient({ companyId: 1, accessToken: 'dummy' });
    client.purchaseBills.list = fakeList(days, 'issue_date', calls) as any;
    client.salesInvoices.list = fakeList(days, 'issue_date', calls) as any;
    client.stockMovements.list = fakeList(days, 'date', calls) as any;
    const transactions = fakeList(days, 'date', calls);
    client.accounts.listTransactions = ((_id: string, options: any) => transactions(options)) as any;
  });

  const tools: [string, (args: any) => Promise<any>, string, string][] = [
    ['search_bills', handleSearchBills, 'issue_date_start', 'issue_date_end'],
    ['search_invoices', handleSearchInvoices, 'issue_date_start', 'issue_date_end'],
    ['search_stock_movements', handleSearchStockMovements, 'date_start', 'date_end'],
    ['search_transactions', (args) => handleSearchTransactions({ account_id: '1', ...args }), 'date_start', 'date_end'],
  ];

  for (const [name, run, start, end] of tools) {
    it(`${name}: both ends are included`, async () => {
      const res = await run({ [start]: '2026-03-01', [end]: '2026-03-31' });
      assert.match(text(res), /Found 31 item/);
      assert.match(text(res), /2026-03-31/);
      const last = await run({ [start]: '2026-03-01', [end]: '2026-03-31', page: 2 });
      assert.match(text(last), /2026-03-01/);
      assert.doesNotMatch(text(last), /2026-02-28|2026-04-01/);
    });

    it(`${name}: start only, end only and a single day`, async () => {
      assert.match(text(await run({ [start]: '2026-10-20' })), /Found 8 item/); // the last row is on 27 October
      assert.match(text(await run({ [end]: '2026-01-10' })), /Found 10 item/);
      calls.length = 0;
      assert.match(text(await run({ [start]: '2026-05-05', [end]: '2026-05-05' })), /Found 1 item/);
      assert.equal(calls.length, 1);
    });

    it(`${name}: rejects bad dates and reversed ranges`, async () => {
      assert.equal((await run({ [start]: '2026-02-30' })).isError, true);
      assert.equal((await run({ [start]: '2026-05-02', [end]: '2026-05-01' })).isError, true);
    });
  }

  it('stops reading a sorted list at the first older row', async () => {
    await handleSearchBills({ issue_date_start: '2026-10-20' });
    assert.equal(calls.length, 1);
  });

  it('asks transactions day by day when the range is short', async () => {
    await handleSearchTransactions({ account_id: '1', date_start: '2026-05-01', date_end: '2026-05-03' });
    assert.equal(calls.length, 4); // page count check + 3 days
  });
});
