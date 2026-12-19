/**
 * Application error carrying an HTTP status and a stable, machine-readable code.
 * Services throw these; the HTTP error middleware serialises them.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(400, code, message, details);
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(409, code, message, details);
export const paymentFailed = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(402, code, message, details);
