// Named errors are portable across HTTP hosts and the MCP adapter.
export class InputError extends Error {
  override name = 'InputError';
}
export class ConflictError extends Error {
  override name = 'ConflictError';
}
export class NotFoundError extends Error {
  override name = 'NotFoundError';
}
export class NotAllowedError extends Error {
  override name = 'NotAllowedError';
}
