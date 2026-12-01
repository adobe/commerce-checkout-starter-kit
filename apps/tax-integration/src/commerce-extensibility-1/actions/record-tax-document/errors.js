const NON_RETRYABLE = Symbol("non-retryable tax reporting error");

/**
 * Creates an error that delivering the same event again cannot fix, so the
 * action returns a 4xx status that I/O Events does not retry.
 */
export function nonRetryableError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    [NON_RETRYABLE]: true,
    statusCode,
  });
}

export function isNonRetryableError(error) {
  return error?.[NON_RETRYABLE] === true;
}
