import type { ErrorRequestHandler, RequestHandler } from 'express';
import { MfaError } from '../features/super-admin-mfa/types.js';
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export const notFound: RequestHandler = (_req, _res, next) =>
  next(new HttpError(404, 'NOT_FOUND', 'Route not found'));
export const errors: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const code =
    error instanceof HttpError || error instanceof MfaError
      ? error.status
      : error?.type === 'entity.too.large'
        ? 413
        : error?.type === 'entity.parse.failed'
          ? 400
          : 500;
  const body =
    error instanceof HttpError || error instanceof MfaError
      ? { code: error.code, message: error.message }
      : {
          code:
            code === 413 ? 'PAYLOAD_TOO_LARGE' : code === 400 ? 'INVALID_JSON' : 'INTERNAL_ERROR',
          message:
            code === 413
              ? 'Request too large'
              : code === 400
                ? 'Invalid JSON'
                : 'Unexpected server error',
        };
  res.status(code).json({ error: body });
};
