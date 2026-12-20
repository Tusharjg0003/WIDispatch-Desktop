function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export const badRequest = (message) => httpError(400, message);
export const unauthorized = (message = "Sign in to continue") => httpError(401, message);
export const forbidden = (message = "You do not have access to this") => httpError(403, message);
export const notFound = (message = "Not found") => httpError(404, message);
export const conflict = (message) => httpError(409, message);
