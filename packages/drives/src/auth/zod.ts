import { z } from 'zod';

export const json = z
  .string()
  .transform((jsonString: string, context): unknown => {
    try {
      return JSON.parse(jsonString);
    } catch (error: any) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Invalid JSON: ${error.message}`,
      });
      return z.NEVER;
    }
  });
