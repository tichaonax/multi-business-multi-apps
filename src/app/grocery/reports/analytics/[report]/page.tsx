'use client'

// MBM-375: grocery Inventory → Analytics reports (/grocery/reports/analytics/<report>).
export const dynamic = 'force-dynamic'

import { InventoryAnalyticsReport } from '@/components/reports/inventory-analytics-report'

export default function GroceryAnalyticsReportPage() {
  return <InventoryAnalyticsReport section="grocery" />
}
