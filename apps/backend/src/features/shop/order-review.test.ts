import { describe, expect, it } from 'vitest';
import { reviewBlockReason, type ReviewOrderFacts } from './order-review.js';

const valid: ReviewOrderFacts = {
  status: 'pending', reviewStatus: 'pending', expiresAt: null,
  files: [{
    status: 'uploaded', securityStatus: 'passed', securityCheckedAt: new Date(),
    detectedContentType: 'application/pdf', sha256: 'a'.repeat(64), normalizedKey: 'quarantine/verified/file.pdf',
    pageCount: 2, failureCode: null,
  }],
};

describe('shop order review acceptance gate', () => {
  it('accepts only complete, trusted per-file evidence', () => {
    expect(reviewBlockReason(valid)).toBeUndefined();
  });
  it.each([
    ['no files', { ...valid, files: [] }, 'DOCUMENT_NOT_READY'],
    ['incomplete upload', { ...valid, files: [{ ...valid.files[0]!, status: 'uploading' }] }, 'DOCUMENT_NOT_READY'],
    ['unscanned file', { ...valid, files: [{ ...valid.files[0]!, securityStatus: 'pending' }] }, 'SECURITY_NOT_PASSED'],
    ['infected file', { ...valid, files: [{ ...valid.files[0]!, securityStatus: 'infected' }] }, 'SECURITY_NOT_PASSED'],
    ['missing scan time', { ...valid, files: [{ ...valid.files[0]!, securityCheckedAt: null }] }, 'SECURITY_EVIDENCE_INCOMPLETE'],
    ['unrecognized format', { ...valid, files: [{ ...valid.files[0]!, detectedContentType: 'text/plain' }] }, 'SECURITY_EVIDENCE_INCOMPLETE'],
    ['bad hash', { ...valid, files: [{ ...valid.files[0]!, sha256: 'bad' }] }, 'SECURITY_EVIDENCE_INCOMPLETE'],
    ['missing quarantine key', { ...valid, files: [{ ...valid.files[0]!, normalizedKey: null }] }, 'SECURITY_EVIDENCE_INCOMPLETE'],
    ['reported validation failure', { ...valid, files: [{ ...valid.files[0]!, failureCode: 'MALFORMED' }] }, 'SECURITY_EVIDENCE_INCOMPLETE'],
    ['unvalidated pages', { ...valid, files: [{ ...valid.files[0]!, pageCount: null }] }, 'DOCUMENT_VALIDATION_INCOMPLETE'],
    ['expired order', { ...valid, expiresAt: new Date(0) }, 'ORDER_EXPIRED'],
    ['wrong lifecycle', { ...valid, status: 'cancelled' }, 'ORDER_NOT_PENDING'],
    ['already reviewed', { ...valid, reviewStatus: 'rejected' }, 'ORDER_ALREADY_REVIEWED'],
  ] as [string, ReviewOrderFacts, string][])('blocks %s', (_label, order, reason) => {
    expect(reviewBlockReason(order, new Date())).toBe(reason);
  });
});
