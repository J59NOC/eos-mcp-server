import { z } from "zod";

/** A strict tool input object whose unknown-field error carries guidance; every other error keeps Zod's own message. */
export function strictInputObject<T extends z.core.$ZodLooseShape>(shape: T, unrecognizedFieldMessage: string): z.ZodObject<T, z.core.$strict> {
  return z.strictObject(shape, {
    error: (issue) => (issue.code === "unrecognized_keys" ? unrecognizedFieldMessage : undefined)
  });
}
