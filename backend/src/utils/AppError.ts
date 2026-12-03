export class AppError extends Error {
  // No default status: every caller states it, so there's no guessing what a bare AppError means.
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = 'AppError';
  }
}
