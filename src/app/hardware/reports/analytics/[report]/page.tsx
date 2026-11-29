'use client'

// MBM-375: hardware Inventory → Analytics reports (/hardware/reports/analytics/<report>).
export const dynamic = 'force-dynamic'

import { InventoryAnalyticsReport } from '@/components/reports/inventory-analytics-report'

export default function HardwareAnalyticsReportPage() {
  return <InventoryAnalyticsReport section="hardware" />
}
