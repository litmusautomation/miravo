import { z } from "zod";

/** A number that may also be `.inf` or `-.inf`, the way a model writes an unbounded limit. Plain `z.number()` rejects both. */
export const BoundNumberSchema = z.union([z.number(), z.literal([Infinity, -Infinity])]);
