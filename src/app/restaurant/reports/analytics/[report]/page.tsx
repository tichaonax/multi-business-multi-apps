'use client'

// MBM-375: restaurant Inventory → Analytics reports (/restaurant/reports/analytics/<report>).
export const dynamic = 'force-dynamic'

import { InventoryAnalyticsReport } from '@/components/reports/inventory-analytics-report'

export default function RestaurantAnalyticsReportPage() {
  return <InventoryAnalyticsReport section="restaurant" />
}
