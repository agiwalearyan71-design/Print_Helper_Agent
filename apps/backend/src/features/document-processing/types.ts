export const MiB = 1024 * 1024;
export const MAX_UPLOAD_BYTES = 25 * MiB;
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_PDF_PAGES = 100;
export const MAX_OFFICE_ENTRIES = 2_000;
export const MAX_OFFICE_UNCOMPRESSED = 100 * MiB;
export const MAX_OFFICE_EXPANSION_RATIO = 100;
export const MAX_PREVIEW_BYTES = 20 * MiB;
export const MAX_NORMALIZED_BYTES = 100 * MiB;

export const UPLOAD_SESSION_TTL_MS = 3 * 60 * 1000;
export const PRINT_AUTH_TTL_MS = 3 * 60 * 1000;
export const DEFAULT_MAX_FILES_PER_ORDER = 1;
export const DEFAULT_MAX_ACTIVE_UPLOADS_PER_SHOP = 3;
export const DEFAULT_SHOP_STORAGE_QUOTA_BYTES = 500 * MiB;
export const DEFAULT_GLOBAL_STORAGE_STOP_BYTES = 8_000_000_000;

export const SHOP_CODE_PATTERN = /^CAFE-[A-F0-9]{16}$/;
export const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
export const UPLOAD_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export type DocumentFormat = 'pdf' | 'jpg' | 'png' | 'docx' | 'xlsx' | 'pptx';
export type StorageTier = 'quarantine' | 'normalized' | 'preview';
export type FileSecurityStatus = 'pending' | 'scanning' | 'passed' | 'failed' | 'error';
export type UploadSessionStatus =
  | 'issued'
  | 'receiving'
  | 'completed'
  | 'failed'
  | 'expired'
  | 'cancelled';

export const ALLOWED_EXTENSION_TO_MIME: Readonly<Record<string, string>> = Object.freeze({
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
});

export const FORMAT_TO_MIME: Readonly<Record<DocumentFormat, string>> = Object.freeze({
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
});

export const PRINTABLE_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

export type PrintOptions = {
  paperSize: 'A4' | 'A3';
  colourMode: 'bw' | 'colour';
  duplex: boolean;
  copies: number;
};

export class PipelineError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PipelineError';
  }
}

export type SecurityEvidence = {
  sourceSha256: string;
  sourceBytes: number;
  detectedFormat: DocumentFormat;
  detectedContentType: string;
  structuralValidationPassed: true;
  malwareScan: {
    status: 'clean';
    scanner: string;
    mode: 'real' | 'mock';
    checkedAt: string;
    definitionsUpdatedAt?: string;
  };
  normalizedScan: {
    status: 'clean';
    scanner: string;
    mode: 'real' | 'mock';
    checkedAt: string;
    definitionsUpdatedAt?: string;
  };
  converter: {
    name: string;
    mode: 'real' | 'mock';
  };
  normalizedKey: string;
  normalizedContentType: 'application/pdf';
  normalizedSha256: string;
  normalizedBytes: number;
  previewKey: string;
  previewContentType: 'image/png';
  previewSha256: string;
  previewBytes: number;
  pageCount: number;
  pageCountMethod: 'structural_regex' | 'poppler_pdfinfo';
  securityCheckedAt: string;
};

/** Strips any client-supplied security fields so untrusted input can never claim passed state. */
export function stripUntrustedSecurityFields<T extends Record<string, unknown>>(
  input: T,
): Omit<
  T,
  | 'securityStatus'
  | 'securityCheckedAt'
  | 'detectedContentType'
  | 'sha256'
  | 'normalizedKey'
  | 'normalizedSha256'
  | 'previewKey'
  | 'pageCount'
  | 'failureCode'
  | 'status'
  | 'shopId'
  | 'amountPaise'
> {
  const forbidden = new Set([
    'securityStatus',
    'securityCheckedAt',
    'detectedContentType',
    'sha256',
    'normalizedKey',
    'normalizedSha256',
    'previewKey',
    'pageCount',
    'failureCode',
    'status',
    'shopId',
    'amountPaise',
  ]);
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!forbidden.has(key)) copy[key] = value;
  }
  return copy as ReturnType<typeof stripUntrustedSecurityFields<T>>;
}
