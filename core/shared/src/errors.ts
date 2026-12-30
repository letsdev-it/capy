/**
 * Errors the API of Core throws. Their `name` equals the name of the error
 * classes of the Backstage errors package, which its error handler maps to
 * 400, 409 and 404 by name, without Core importing that package. Any
 * other host that maps errors by name gets the same result.
 */
export class InputError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'InputError';
  }
}

export class ConflictError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class NotFoundError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}
