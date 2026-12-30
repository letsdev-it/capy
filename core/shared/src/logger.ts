/** The part of a logger Core uses; the host passes its own. */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}
