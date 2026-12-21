/**
 * Minimal logger port used by the startup bootstrap. Production uses the
 * console; tests pass a recording logger to assert what is (and is not) logged.
 */
export interface BootstrapLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const consoleLogger: BootstrapLogger = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

const URI_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi;

/**
 * Removes anything that looks like a connection URI from a message so that
 * driver errors can be logged without leaking credentials.
 */
export function redactSecrets(message: string): string {
  return message.replace(URI_PATTERN, '<redacted-uri>');
}

export function describeError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${redactSecrets(err.message)}`;
  }
  return 'unknown error';
}
