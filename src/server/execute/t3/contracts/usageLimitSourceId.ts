// Vendored from T3 Code (MIT, see LICENSE here), packages/contracts/src/usageLimitSourceId.ts at 7d32075e37. Don't edit: npm run t3:vendor.
import * as Schema from "effect/Schema";

// Separate module avoids an import cycle between settings and usage-limit contracts.
export const UsageLimitSourceId = Schema.String.pipe(Schema.brand("UsageLimitSourceId"));
export type UsageLimitSourceId = typeof UsageLimitSourceId.Type;
