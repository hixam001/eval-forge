export type MongoRepositoryErrorCode =
  | 'INVALID_INPUT'
  | 'CONNECTION_ERROR'
  | 'QUERY_ERROR'
  | 'DRIVER_UNAVAILABLE';

export class MongoRepositoryError extends Error {
  public readonly code: MongoRepositoryErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: MongoRepositoryErrorCode,
    message: string,
    statusCode = 500,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'MongoRepositoryError';
    this.code = code;
    this.statusCode = statusCode;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export function assertPositiveInt(value: number, fieldName: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new MongoRepositoryError(
      'INVALID_INPUT',
      `${fieldName} must be a positive integer`,
      400,
      { field: fieldName, value },
    );
  }
}

export function assertNonNegativeInt(value: number, fieldName: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new MongoRepositoryError(
      'INVALID_INPUT',
      `${fieldName} must be a non-negative integer`,
      400,
      { field: fieldName, value },
    );
  }
}

export function assertNonEmptyString(value: string, fieldName: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new MongoRepositoryError(
      'INVALID_INPUT',
      `${fieldName} must be a non-empty string`,
      400,
      { field: fieldName },
    );
  }
}
