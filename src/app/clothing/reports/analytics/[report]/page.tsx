'use client'

// MBM-375: clothing Inventory → Analytics reports (/clothing/reports/analytics/<report>).
export const dynamic = 'force-dynamic'

import { InventoryAnalyticsReport } from '@/components/reports/inventory-analytics-report'

export default function ClothingAnalyticsReportPage() {
  return <InventoryAnalyticsReport section="clothing" />
}
