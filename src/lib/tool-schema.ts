import { z } from "zod";

/**
 * Parameter schemas for agent tools.
 *
 * OpenAI enables strict function calling whenever a tool declares parameters,
 * and strict mode requires every property to appear in `required`. Zod's
 * `.optional()` produces the opposite - the key is dropped from `required`
 * entirely, and for a tool whose only parameter is optional there is no
 * `required` array at all. OpenAI rejects the whole request:
 *
 *   Invalid schema for function 'listFiles': In context=(), 'required' is
 *   required to be supplied and to be an array including every key in
 *   properties. Missing 'path'.
 *
 * That is a run-ending error, thrown before any work happens, and it is not
 * obvious from the tool definition that anything is wrong. So an optional
 * parameter is refused here, at the point it is written, rather than by a
 * provider halfway through someone's build.
 *
 * Express "may be omitted" as `.nullable()` instead: the key stays in
 * `required`, the type becomes `["string", "null"]`, and the handler receives
 * null. That is OpenAI's own documented pattern for strict mode and is plain
 * JSON Schema everywhere else.
 */
export function toolParams<T extends z.ZodRawShape>(shape: T) {
  for (const [key, field] of Object.entries(shape)) {
    if (field instanceof z.ZodType && field.safeParse(undefined).success) {
      throw new Error(
        `Tool parameter "${key}" is optional. OpenAI's strict function ` +
          `calling requires every property in "required", and an optional ` +
          `field is omitted from it. Use .nullable() instead and handle null.`,
      );
    }
  }
  return z.object(shape);
}
