import { CONTROL_CHAR_PATTERN } from '../config/constants.js';
import { HttpError } from '../utils/httpError.js';

// Everything a user sends is treated as hostile. Before any schema runs, text with invisible
// control characters (e.g. a NUL byte, which PostgreSQL refuses) is rejected everywhere at once.
function hasControlChars(value, depth = 0) {
  if (typeof value === 'string') return CONTROL_CHAR_PATTERN.test(value);
  if (depth > 20 || value === null || typeof value !== 'object' || Buffer.isBuffer(value)) return false;
  return Object.entries(value).some(([key, v]) => CONTROL_CHAR_PATTERN.test(key) || hasControlChars(v, depth + 1));
}

function clean(input, schema) {
  if (hasControlChars(input)) throw new HttpError(400, 'Remove the invisible or special control characters and try again.');
  return schema.parse(input);
}

// Checks req.body against a Zod schema and replaces it with the cleaned values.
// Unknown fields are dropped, so users can't sneak in fields like "role": "admin".
export function validateBody(schema) {
  return (req, res, next) => {
    req.body = clean(req.body ?? {}, schema);
    next();
  };
}

// Checks the URL's ?query=string. Express 5 makes req.query read-only, so the
// cleaned values go on req.validQuery instead. Controllers read only req.validQuery.
export function validateQuery(schema) {
  return (req, res, next) => {
    req.validQuery = clean(req.query ?? {}, schema);
    next();
  };
}

// Checks route parameters such as /vehicles/:id and replaces them with the cleaned values.
export function validateParams(schema) {
  return (req, res, next) => {
    req.params = clean(req.params ?? {}, schema);
    next();
  };
}
