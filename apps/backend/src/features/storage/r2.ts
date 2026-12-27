import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  checkObjectKey,
  validateFile,
  UPLOAD_TTL_SECONDS,
  DOWNLOAD_TTL_SECONDS,
  type FileMetadata,
} from './policy.js';

export type R2Config = {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};
/** Storage is disabled if all variables are absent. Partial configuration fails closed. */
export function readR2Config(env: NodeJS.ProcessEnv = process.env): R2Config | undefined {
  const accountId = env.R2_ACCOUNT_ID ?? '';
  const bucket = env.R2_BUCKET ?? '';
  const accessKeyId = env.R2_ACCESS_KEY_ID ?? '';
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY ?? '';
  if (![accountId, bucket, accessKeyId, secretAccessKey].some(Boolean)) return undefined;
  if (
    !/^[a-f0-9]{32}$/.test(accountId) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    !accessKeyId ||
    !secretAccessKey
  )
    throw new Error('Incomplete or invalid R2 configuration.');
  return { accountId, bucket, accessKeyId, secretAccessKey };
}
export function createR2Storage(config: R2Config, client?: S3Client) {
  const s3 =
    client ??
    new S3Client({
      region: 'auto',
      endpoint: 'https://' + config.accountId + '.r2.cloudflarestorage.com',
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  const object = (key: string) => ({ Bucket: config.bucket, Key: checkObjectKey(key) });
  return {
    /** Authorize the order and persist its byte reservation before invoking. */
    async signUpload(key: string, input: FileMetadata) {
      const { bytes, contentType } = validateFile(input);
      const url = await getSignedUrl(
        s3,
        new PutObjectCommand({
          ...object(key),
          ContentLength: bytes,
          ContentType: contentType,
          IfNoneMatch: '*',
        }),
        {
          expiresIn: UPLOAD_TTL_SECONDS,
          signableHeaders: new Set(['content-length', 'content-type', 'if-none-match']),
        },
      );
      const signed = new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? [];
      if (!['content-length', 'content-type', 'if-none-match'].every((h) => signed.includes(h)))
        throw new Error('Upload constraints were not signed.');
      return {
        url,
        method: 'PUT' as const,
        headers: { 'Content-Type': contentType, 'If-None-Match': '*' },
        bytes,
        expiresIn: UPLOAD_TTL_SECONDS,
      };
    },
    /** Metadata verification is necessary but does not replace document signature/scanning. */
    async verifyUploaded(key: string, input: FileMetadata) {
      const expected = validateFile(input);
      const result = await s3.send(new HeadObjectCommand(object(key)));
      if (
        result.ContentLength !== expected.bytes ||
        result.ContentType !== expected.contentType ||
        !result.ETag
      )
        throw new Error('Stored object metadata does not match reservation.');
      return { bytes: expected.bytes, contentType: expected.contentType, etag: result.ETag };
    },
    /** Only issue to an authenticated agent leased to the order's shop. */
    async signDownload(key: string) {
      return {
        url: await getSignedUrl(s3, new GetObjectCommand(object(key)), {
          expiresIn: DOWNLOAD_TTL_SECONDS,
        }),
        expiresIn: DOWNLOAD_TTL_SECONDS,
      };
    },
    /** Delete only after all upload URLs expired; otherwise a retry could recreate the object. */
    async deleteObject(key: string) {
      await s3.send(new DeleteObjectCommand(object(key)));
    },
    close() {
      s3.destroy();
    },
  };
}
