export function printCounts(pages: number, copies: number, duplex: boolean) {
  if (
    !Number.isInteger(pages) ||
    pages < 1 ||
    pages > 500 ||
    !Number.isInteger(copies) ||
    copies < 1 ||
    copies > 100
  )
    throw new Error('Invalid page or copy count');
  return { printedPages: pages * copies, sheets: (duplex ? Math.ceil(pages / 2) : pages) * copies };
}
export async function countPDF(file: File) {
  if (file.size < 5 || file.size > 10 * 1024 * 1024) throw new Error('Choose a PDF under 10 MB.');
  const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (new TextDecoder().decode(header) !== '%PDF-') throw new Error('Choose a valid PDF document.');
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  const pages = pdf.getPageCount();
  if (pages < 1 || pages > 500) throw new Error('Choose a PDF with 1–500 pages.');
  return pages;
}
