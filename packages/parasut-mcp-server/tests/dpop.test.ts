import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveDpopKey } from '../src/dpop.js';

describe('resolveDpopKey', () => {
  it('uses the TPM on Windows and a key file elsewhere for public clients', () => {
    assert.equal(resolveDpopKey({}, 'win32')?.kind, 'tpm');
    assert.equal(resolveDpopKey({}, 'linux')?.kind, 'file');
  });

  it('is off for confidential clients unless asked for', () => {
    assert.equal(resolveDpopKey({ PARASUT_CLIENT_SECRET: 's' }, 'win32'), undefined);
    assert.equal(resolveDpopKey({ PARASUT_CLIENT_SECRET: 's', PARASUT_DPOP: 'file' }, 'win32')?.kind, 'file');
  });

  it('follows PARASUT_DPOP and rejects unknown values', () => {
    assert.equal(resolveDpopKey({ PARASUT_DPOP: 'off' }, 'win32'), undefined);
    assert.equal(resolveDpopKey({ PARASUT_DPOP: 'FILE' }, 'win32')?.kind, 'file');
    assert.throws(() => resolveDpopKey({ PARASUT_DPOP: 'hsm' }, 'linux'), /tpm, file or off/);
  });
});
