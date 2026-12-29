import { inflateRawSync } from 'node:zlib';
import {
  ALLOWED_EXTENSION_TO_MIME,
  FORMAT_TO_MIME,
  MAX_IMAGE_PIXELS,
  MAX_OFFICE_ENTRIES,
  MAX_OFFICE_EXPANSION_RATIO,
  MAX_OFFICE_UNCOMPRESSED,
  MAX_PDF_PAGES,
  MAX_UPLOAD_BYTES,
  type DocumentFormat,
} from './types.js';

export class UnsafeDocumentError extends Error {
  constructor(
    public readonly reason: string,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'UnsafeDocumentError';
  }
}

type ZipEntry = {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
  externalAttributes: number;
};

const bad: (reason: string, message?: string) => never = (reason, message) => {
  throw new UnsafeDocumentError(reason, message);
};

export function sanitizeFileName(name: string): string {
  if (
    typeof name !== 'string' ||
    name.length < 1 ||
    name.length > 180 ||
    /[\u0000-\u001f\u007f/\\]/.test(name) ||
    name === '.' ||
    name === '..'
  ) {
    bad('invalid_name', 'Choose a file with a valid name.');
  }
  return name;
}

export function extensionOfFileName(name: string): DocumentFormat {
  sanitizeFileName(name);
  const dot = name.lastIndexOf('.');
  if (dot < 1 || dot === name.length - 1) bad('unsupported_type', 'Unsupported file extension.');
  const ext = name.slice(dot).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_EXTENSION_TO_MIME, ext)) {
    bad('unsupported_type', 'Unsupported document type.');
  }
  const bare = ext.slice(1);
  return (bare === 'jpeg' ? 'jpg' : bare) as DocumentFormat;
}

/**
 * Detects container/document format from actual file bytes (magic signatures).
 * Returns null when the content does not match any supported format.
 */
export function detectFormatFromBytes(bytes: Buffer): DocumentFormat | null {
  if (bytes.length < 4) return null;
  // PDF: %PDF-
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'png';
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  // ZIP-based OOXML: PK 03 04
  if (bytes.length >= 22 && bytes.readUInt32LE(0) === 0x04034b50) {
    // Peek structure without trusting filename
    try {
      const files = readZipSafe(bytes);
      const contentTypes = files.get('[Content_Types].xml')?.toString('utf8') ?? '';
      if (
        files.has('word/document.xml') &&
        contentTypes.includes('wordprocessingml.document.main+xml')
      )
        return 'docx';
      if (files.has('xl/workbook.xml') && contentTypes.includes('spreadsheetml.sheet.main+xml'))
        return 'xlsx';
      if (
        files.has('ppt/presentation.xml') &&
        contentTypes.includes('presentationml.presentation.main+xml')
      )
        return 'pptx';
    } catch (error) {
      if (error instanceof UnsafeDocumentError) throw error;
      return null;
    }
  }
  return null;
}

function readZipSafe(bytes: Buffer): Map<string, Buffer> {
  const min = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= min; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0 || eocd + 22 > bytes.length) bad('malformed_office_package');
  const disk = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const count = bytes.readUInt16LE(eocd + 10);
  const centralBytes = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  if (
    disk ||
    centralDisk ||
    count === 0xffff ||
    centralOffset === 0xffffffff ||
    count > MAX_OFFICE_ENTRIES ||
    centralOffset + centralBytes > eocd
  ) {
    bad('malformed_office_package');
  }

  const entries: ZipEntry[] = [];
  let cursor = centralOffset;
  let totalUncompressed = 0;

  for (let n = 0; n < count; n++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) {
      bad('malformed_office_package');
    }
    const flags = bytes.readUInt16LE(cursor + 8);
    // Reject encrypted/password-protected ZIP entries (bit 0)
    if (flags & 0x0001) bad('password_protected_document');
    const method = bytes.readUInt16LE(cursor + 10);
    const crc = bytes.readUInt32LE(cursor + 16);
    const compressed = bytes.readUInt32LE(cursor + 20);
    const size = bytes.readUInt32LE(cursor + 24);
    const nameLen = bytes.readUInt16LE(cursor + 28);
    const extraLen = bytes.readUInt16LE(cursor + 30);
    const commentLen = bytes.readUInt16LE(cursor + 32);
    const startDisk = bytes.readUInt16LE(cursor + 34);
    const externalAttributes = bytes.readUInt32LE(cursor + 38);
    const offset = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLen + extraLen + commentLen;
    if (
      end > bytes.length ||
      startDisk !== 0 ||
      flags & ~0x080e ||
      (method !== 0 && method !== 8) ||
      size === 0xffffffff ||
      compressed === 0xffffffff
    ) {
      bad('unsupported_office_package');
    }
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    if (
      !name ||
      name.startsWith('/') ||
      /^[A-Za-z]:/.test(name) ||
      name.includes('\\') ||
      name.includes('\0') ||
      /%2e%2e/i.test(name) ||
      name.split('/').some((part) => part === '..' || part === '.')
    ) {
      bad('unsafe_office_path');
    }
    if (entries.some((entry) => entry.name === name)) bad('duplicate_office_entry');
    totalUncompressed += size;
    if (
      totalUncompressed > MAX_OFFICE_UNCOMPRESSED ||
      (size > 0 && size / Math.max(compressed, 1) > MAX_OFFICE_EXPANSION_RATIO)
    ) {
      bad('office_expansion_limit');
    }
    entries.push({ name, method, flags, crc, compressed, size, offset, externalAttributes });
    cursor = end;
  }

  if (cursor !== centralOffset + centralBytes) bad('malformed_office_package');

  const result = new Map<string, Buffer>();
  let actualTotal = 0;

  for (const entry of entries) {
    // Reject Unix symlinks
    if (((entry.externalAttributes >>> 16) & 0xf000) === 0xa000) bad('unsafe_office_entry');
    if (entry.offset + 30 > centralOffset || bytes.readUInt32LE(entry.offset) !== 0x04034b50) {
      bad('malformed_office_package');
    }
    const localFlags = bytes.readUInt16LE(entry.offset + 6);
    const localMethod = bytes.readUInt16LE(entry.offset + 8);
    const localCrc = bytes.readUInt32LE(entry.offset + 14);
    const localCompressed = bytes.readUInt32LE(entry.offset + 18);
    const localSize = bytes.readUInt32LE(entry.offset + 22);
    const nameLen = bytes.readUInt16LE(entry.offset + 26);
    const extraLen = bytes.readUInt16LE(entry.offset + 28);
    const localName = bytes
      .subarray(entry.offset + 30, entry.offset + 30 + nameLen)
      .toString('utf8');
    if (
      localFlags !== entry.flags ||
      localMethod !== entry.method ||
      localName !== entry.name ||
      (!(entry.flags & 8) &&
        (localCrc !== entry.crc ||
          localCompressed !== entry.compressed ||
          localSize !== entry.size))
    ) {
      bad('malformed_office_package');
    }
    const start = entry.offset + 30 + nameLen + extraLen;
    const end = start + entry.compressed;
    if (end > centralOffset) bad('malformed_office_package');

    const remaining = MAX_OFFICE_UNCOMPRESSED - actualTotal;
    if (remaining < 0) bad('office_expansion_limit');

    let data: Buffer;
    try {
      data =
        entry.method === 0
          ? bytes.subarray(start, end)
          : inflateRawSync(bytes.subarray(start, end), { maxOutputLength: Math.max(1, remaining) });
    } catch (error) {
      if (error instanceof UnsafeDocumentError) throw error;
      if ((error as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') {
        bad('office_expansion_limit');
      }
      bad('malformed_office_package');
    }

    if (data.length !== entry.size) bad('malformed_office_package');
    actualTotal += data.length;
    if (actualTotal > MAX_OFFICE_UNCOMPRESSED) bad('office_expansion_limit');

    const lower = entry.name.toLowerCase();
    if (
      /\.(?:zip|7z|rar|tar|gz|exe|dll|msi|bat|cmd|ps1|vbs|js|scr|hta)$/.test(lower) ||
      data.subarray(0, 2).toString('ascii') === 'MZ' ||
      data.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) ||
      data.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ||
      data.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) ||
      data.subarray(0, 4).toString('ascii') === 'Rar!'
    ) {
      bad('embedded_active_content');
    }
    result.set(entry.name, data);
  }
  return result;
}

function validateOfficeStructure(bytes: Buffer, type: 'docx' | 'xlsx' | 'pptx'): void {
  const files = readZipSafe(bytes);
  const required =
    type === 'docx'
      ? 'word/document.xml'
      : type === 'xlsx'
        ? 'xl/workbook.xml'
        : 'ppt/presentation.xml';
  const mainType =
    type === 'docx'
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
      : type === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
        : 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';
  const contentTypePart = files.get('[Content_Types].xml');
  const rootRelsPart = files.get('_rels/.rels');
  if (!contentTypePart || !rootRelsPart || !files.has(required)) {
    bad('invalid_office_structure');
  }
  const contentTypes = contentTypePart.toString('utf8');
  const rootRels = rootRelsPart.toString('utf8');
  if (!contentTypes.includes(mainType)) bad('invalid_office_structure');
  if (/macroEnabled|vbaProject|oleObject/i.test(contentTypes)) bad('active_office_content');
  const rootOfficeRelationship = rootRels.match(
    /<Relationship\b(?=[^>]*\bType=["'][^"']*\/officeDocument["'])(?=[^>]*\bTarget=["']([^"']+)["'])[^>]*>/i,
  );
  if (!rootOfficeRelationship || rootOfficeRelationship[1] !== required) {
    bad('invalid_office_structure');
  }
  for (const [name, data] of files) {
    const lower = name.toLowerCase();
    if (
      /vbaProject|embeddings\/|activex\/|oleobjects?\/|customui\/|externalLinks\//i.test(name) ||
      lower.endsWith('.bin')
    ) {
      bad('active_office_content');
    }
    if (lower.endsWith('.rels')) {
      const xml = data.toString('utf8');
      if (/<Relationship\b[^>]*\bTargetMode\s*=\s*["']External["']/i.test(xml)) {
        bad('external_office_reference');
      }
    }
  }
}

export function countPdfPagesFromStructure(input: Buffer | string): number {
  const text = typeof input === 'string' ? input : input.toString('latin1');
  const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}

function decodePdfHexNames(text: string): string {
  return text.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

function validatePdfStructure(bytes: Buffer): { pageCount: number } {
  const text = bytes.toString('latin1');
  if (!text.startsWith('%PDF-') || !text.includes('%%EOF') || !/\/Type\s*\/Page\b(?!s)/.test(text)) {
    bad('malformed_pdf');
  }
  // Reject trailing polyglot payloads appended after final %%EOF
  const lastEof = text.lastIndexOf('%%EOF');
  const trailing = text.slice(lastEof + 5).trim();
  if (trailing.length > 0) {
    bad('malformed_pdf', 'Unexpected trailing data after PDF EOF marker.');
  }
  // Decode PDF name hex escapes (e.g. /#4a#53 -> /JS) before active-content checks
  const normalizedNames = decodePdfHexNames(text);
  if (/\/Encrypt\b/.test(normalizedNames)) {
    bad('password_protected_document');
  }
  if (/\/ObjStm\b/i.test(normalizedNames)) {
    bad('unsupported_pdf_object_stream');
  }
  if (
    /\/(?:JavaScript|JS|OpenAction|AA|Launch|EmbeddedFiles|FileAttachment|RichMedia|GoToR|SubmitForm|ImportData|URI|AcroForm|XFA)\b/i.test(
      normalizedNames,
    )
  ) {
    bad('active_pdf_content');
  }
  const pageCount = countPdfPagesFromStructure(normalizedNames);
  if (pageCount < 1) bad('malformed_pdf');
  if (pageCount > MAX_PDF_PAGES) bad('page_limit');
  return { pageCount };
}

function validatePngStructure(bytes: Buffer): void {
  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    bad('malformed_image');
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > MAX_IMAGE_PIXELS) {
    bad('image_dimensions_limit');
  }
  // Walk all PNG chunks strictly to reject truncated images or trailing polyglot bytes
  let cursor = 8;
  let sawIhdr = false;
  let sawIend = false;
  while (cursor + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(cursor);
    const type = bytes.toString('ascii', cursor + 4, cursor + 8);
    const next = cursor + 12 + length;
    if (next > bytes.length) bad('malformed_image');
    if (!sawIhdr) {
      if (type !== 'IHDR' || length !== 13) bad('malformed_image');
      sawIhdr = true;
    }
    if (type === 'IEND') {
      if (length !== 0 || next !== bytes.length) bad('malformed_image');
      sawIend = true;
      break;
    }
    cursor = next;
  }
  if (!sawIhdr || !sawIend) bad('malformed_image');
}

function validateJpegStructure(bytes: Buffer): void {
  if (
    bytes.length < 4 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[bytes.length - 2] !== 0xff ||
    bytes[bytes.length - 1] !== 0xd9
  ) {
    bad('malformed_image');
  }
  let cursor = 2;
  let hasDimensions = false;
  while (cursor + 4 < bytes.length) {
    if (bytes[cursor] !== 0xff) bad('malformed_image');
    while (bytes[cursor] === 0xff) cursor++;
    const marker = bytes[cursor++]!;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (cursor + 2 > bytes.length) bad('malformed_image');
    const length = bytes.readUInt16BE(cursor);
    if (length < 2 || cursor + length > bytes.length) bad('malformed_image');
    if (
      [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
        marker,
      )
    ) {
      if (length < 7) bad('malformed_image');
      const height = bytes.readUInt16BE(cursor + 3);
      const width = bytes.readUInt16BE(cursor + 5);
      if (!width || !height || width * height > MAX_IMAGE_PIXELS) {
        bad('image_dimensions_limit');
      }
      hasDimensions = true;
    }
    cursor += length;
  }
  if (!hasDimensions) bad('malformed_image');
}

export type DocumentValidationResult = {
  detectedFormat: DocumentFormat;
  detectedContentType: string;
  pageCountHint?: number;
};

/**
 * Fail-closed document validation:
 * 1. Size bounds (1..maxBytes, default 25 MiB)
 * 2. Filename sanitization & allowed extension check
 * 3. Actual magic-byte / structure format detection
 * 4. Rejects extension vs actual content mismatch
 * 5. Rejects declared MIME vs detected MIME mismatch (if supplied and not generic octet-stream)
 * 6. Deep structural validation per format
 */
export function validateDocumentBytes(
  fileName: string,
  bytes: Buffer,
  options: { declaredContentType?: string; maxBytes?: number } = {},
): DocumentValidationResult {
  const maxBytes = options.maxBytes ?? MAX_UPLOAD_BYTES;
  if (!bytes.length || bytes.length > maxBytes) bad('file_size_limit');

  const expectedFromExtension = extensionOfFileName(fileName);
  const detectedFormat = detectFormatFromBytes(bytes);
  if (!detectedFormat) bad('unsupported_or_malformed_content');
  if (detectedFormat !== expectedFromExtension) bad('extension_content_mismatch');

  const detectedContentType = FORMAT_TO_MIME[detectedFormat];
  if (
    options.declaredContentType &&
    options.declaredContentType !== 'application/octet-stream' &&
    options.declaredContentType !== detectedContentType
  ) {
    bad('mime_content_mismatch');
  }

  let pageCountHint: number | undefined;
  if (detectedFormat === 'pdf') {
    pageCountHint = validatePdfStructure(bytes).pageCount;
  } else if (detectedFormat === 'png') {
    validatePngStructure(bytes);
    pageCountHint = 1;
  } else if (detectedFormat === 'jpg') {
    validateJpegStructure(bytes);
    pageCountHint = 1;
  } else {
    validateOfficeStructure(bytes, detectedFormat);
  }

  return { detectedFormat, detectedContentType, pageCountHint };
}
