import { expect, it } from 'vitest';
import { printCounts, countPDF } from './printOptions';
import { PDFDocument } from 'pdf-lib';
it('calculates single and double sided sheets separately per copy', () => {
  expect(printCounts(3, 2, true)).toEqual({ printedPages: 6, sheets: 4 });
  expect(printCounts(3, 2, false)).toEqual({ printedPages: 6, sheets: 6 });
  expect(() => printCounts(1, 0, true)).toThrow();
});
it('reads a locally generated PDF without uploading', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.addPage();
  const buffer = await doc.save();
  expect(
    await countPDF(new File([new Uint8Array(buffer)], 'test.pdf', { type: 'application/pdf' })),
  ).toBe(2);
});
it('rejects a non-PDF selection', async () => {
  await expect(countPDF(new File(['notpdf'], 'fake.pdf'))).rejects.toThrow();
});
