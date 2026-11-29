// MBM-370: Clothing Analytics. Since MBM-375 the same engine serves every
// business (src/lib/inventory-analytics.ts, /api/inventory/[businessId]/analytics);
// this address is kept so anything still calling it works.
import { inventoryAnalyticsGET } from '@/lib/inventory-analytics'

export const GET = inventoryAnalyticsGET
