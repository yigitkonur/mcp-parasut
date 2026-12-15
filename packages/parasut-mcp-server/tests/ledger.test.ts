import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleApplyBatch, handleUndoBatch, handleAccountMovement, handleContactPayment, handleDeleteSalary, handleCreateEmployee } from '../src/tools/ledger.js';
import { getAllTools, reloadLedger, handleToolCall } from '../src/tools/index.js';
import { writeAudit } from '../src/utils/audit.js';

describe('apply_batch preview', () => {
  let dir: string;
  const original = process.env['PARASUT_AUDIT_LOG'];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ledger-'));
    process.env['PARASUT_AUDIT_LOG'] = join(dir, 'audit.jsonl');
  });

  afterEach(async () => {
    if (original === undefined) delete process.env['PARASUT_AUDIT_LOG'];
    else process.env['PARASUT_AUDIT_LOG'] = original;
    await rm(dir, { recursive: true, force: true });
  });

  it('summarises pending rows and skips refs already in the audit log', async () => {
    const file = join(dir, 'batch.json');
    await writeFile(file, JSON.stringify([
      { op: 'transfer', ref: 'r1', from_account_id: '1', to_account_id: '2', amount: 100, date: '2026-10-01' },
      { op: 'contact_payment', ref: 'r2', contact_id: '9', account_id: '1', direction: 'collect', amount: 50.5, date: '2026-10-02' },
      { op: 'contact_payment', ref: 'r3', contact_id: '9', account_id: '1', direction: 'collect', amount: 25, date: '2026-10-03' },
    ]));
    await writeAudit({ tool: 'apply_batch', ref: 'r1', request: {}, result: {} });

    const res = await handleApplyBatch({ file });
    const text = res.content[0]!.text;
    assert.equal(res.isError, undefined);
    const data = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    assert.equal(data.already_done, 1);
    assert.equal(data.to_run, 2);
    assert.deepEqual(data.summary['contact_payment:collect'], { count: 2, total: 75.5 });
  });

  it('rejects duplicate refs', async () => {
    const file = join(dir, 'batch.json');
    await writeFile(file, JSON.stringify([
      { op: 'delete_transaction', ref: 'x', transaction_id: '1' },
      { op: 'delete_transaction', ref: 'x', transaction_id: '2' },
    ]));
    const res = await handleApplyBatch({ file });
    assert.match(res.content[0]!.text, /Tekrarlanan ref/);
  });
});

describe('tool annotations', () => {
  it('marks read tools read-only and write tools destructive', () => {
    const tools = Object.fromEntries(getAllTools().map((t) => [t.name, t]));
    assert.equal(tools['list_accounts']!.annotations?.readOnlyHint, true);
    assert.equal(tools['apply_batch']!.annotations?.destructiveHint, true);
    assert.equal(tools['create_invoice']!.annotations?.destructiveHint, true);
  });

  it('hides e-document tools when PARASUT_DISABLE_EDOCUMENTS=true', () => {
    process.env['PARASUT_DISABLE_EDOCUMENTS'] = 'true';
    try {
      const names = getAllTools().map((t) => t.name);
      assert.ok(!names.includes('send_einvoice'));
    } finally {
      delete process.env['PARASUT_DISABLE_EDOCUMENTS'];
    }
  });
});

describe('single ledger tools', () => {
  // Regression: tools are called without an `op` field, the handler must add it.
  it('account_movement previews without confirm', async () => {
    const res = await handleAccountMovement({ account_id: '1', direction: 'in', amount: 1, date: '2026-12-08' });
    assert.equal(res.isError, undefined, res.content[0]!.text);
    assert.match(res.content[0]!.text, /account_movement/);
  });

  it('contact_payment previews without confirm', async () => {
    const res = await handleContactPayment({ contact_id: '9', account_id: '1', direction: 'pay', amount: 5, date: '2026-12-08' });
    assert.equal(res.isError, undefined, res.content[0]!.text);
  });

  it('delete_salary previews without confirm', async () => {
    const res = await handleDeleteSalary({ salary_id: '42' });
    assert.equal(res.isError, undefined, res.content[0]!.text);
    assert.match(res.content[0]!.text, /delete_salary/);
  });

  it('create_employee previews without confirm', async () => {
    const res = await handleCreateEmployee({ name: 'Test Kişi', archived: true });
    assert.equal(res.isError, undefined, res.content[0]!.text);
    assert.match(res.content[0]!.text, /create_employee/);
  });
});

describe('hot reload', () => {
  it('reloads ledger tools and keeps them callable', async () => {
    await reloadLedger();
    assert.ok(getAllTools().some((t) => t.name === 'create_employee'));
    const res = await handleToolCall('delete_salary', { salary_id: '1' });
    assert.equal(res.isError, undefined, res.content[0]!.text);
  });
});

describe('undo_batch', () => {
  it('plans the reverse of applied rows and lists what cannot be undone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'undo-'));
    process.env['PARASUT_AUDIT_LOG'] = join(dir, 'audit.jsonl');
    const file = join(dir, 'b.json');
    await writeFile(file, JSON.stringify([
      { op: 'create_employee', ref: 'e1', name: 'A' },
      { op: 'transfer', ref: 't1', from_account_id: '1', to_account_id: '2', amount: 5, date: '2026-01-01' },
      { op: 'delete_transaction', ref: 'd1', transaction_id: '9' },
      { op: 'create_employee', ref: 'e2', name: 'B' },
    ]));
    await writeAudit({ tool: 'apply_batch', ref: 'e1', request: {}, result: { employee_id: '11' } });
    await writeAudit({ tool: 'apply_batch', ref: 't1', request: {}, result: { out_transaction_id: '21', in_transaction_id: '22' } });
    await writeAudit({ tool: 'apply_batch', ref: 'd1', request: {}, result: { deleted: '9' } });
    const res = await handleUndoBatch({ file });
    const text = res.content[0]!.text;
    const data = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    assert.equal(data.to_undo, 3);
    assert.deepEqual(data.summary, { delete_transaction: 2, delete_employee: 1 });
    assert.equal(data.not_applied, 1);
    assert.equal(data.irreversible.length, 1);
    delete process.env['PARASUT_AUDIT_LOG'];
    await rm(dir, { recursive: true, force: true });
  });
});
