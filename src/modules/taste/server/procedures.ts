import { baseProcedure, createTRPCRouter } from "@/trpc/init";
import { listStyles } from "@/lib/taste/style-library";

/**
 * Read-only, unauthenticated (baseProcedure): the style library is developer-
 * authored reference data, not user data, so there's nothing to protect - the
 * style pickers on the signed-out landing composer need this too.
 */
export const tasteRouter = createTRPCRouter({
  listStyles: baseProcedure.query(() =>
    listStyles().map((s) => ({ key: s.key, label: s.label, summary: s.summary })),
  ),
});
