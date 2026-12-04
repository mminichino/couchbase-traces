import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';

/**
 * Formats a Zod error into a single concatenated error message
 * @param error - The Zod error to format
 * @returns A single string with all validation errors
 */
function formatZodError(error: ZodError): string {
  return error.issues
    .map(issue => {
      const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    })
    .join('; ');
}

type EnhancedValidationSchemas = {
  body?: z.ZodSchema;
  params?: z.ZodSchema;
  query?: z.ZodSchema;
};

function createEnhancedValidationMiddleware(
  schemas: EnhancedValidationSchemas,
  assignParsed: boolean,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const errors: string[] = [];
    const parts: readonly [keyof EnhancedValidationSchemas, string][] = [
      ['body', 'Body'],
      ['params', 'Params'],
      ['query', 'Query'],
    ];

    for (const [key, label] of parts) {
      const schema = schemas[key];
      if (!schema) continue;
      const result = schema.safeParse(req[key]);
      if (!result.success) {
        errors.push(
          `${label} validation failed: ${formatZodError(result.error)}`,
        );
      } else if (assignParsed) {
        req[key] = result.data;
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        message: errors.join('; '),
      });
    }

    next();
  };
}

/**
 * Custom validation middleware that validates multiple parts of the request
 * and sends concatenated error message
 * @param schemas - Object containing schemas for body, params, and/or query
 * @returns Express middleware function
 */
export function validateRequestWithEnhancedErrors(
  schemas: EnhancedValidationSchemas,
) {
  return createEnhancedValidationMiddleware(schemas, false);
}

/**
 * Custom validation middleware that validates and assigns parsed request data.
 * This preserves Zod transforms/refinements and strips unknown fields while
 * keeping the same concatenated external API error format.
 */
export function processRequestWithEnhancedErrors(
  schemas: EnhancedValidationSchemas,
) {
  return createEnhancedValidationMiddleware(schemas, true);
}
