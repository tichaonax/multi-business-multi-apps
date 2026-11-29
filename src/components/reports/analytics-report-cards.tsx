// MBM-375: the report cards on a section's Inventory → Analytics tab, one per
// report that business type gets. Rendered inside the tab's card grid.
import Link from 'next/link'
import { ANALYTICS_REPORTS, analyticsReportsFor } from '@/lib/inventory-analytics-reports'

export function AnalyticsReportCards({ section }: { section: string }) {
  return (
    <>
      {analyticsReportsFor(section).map(k => {
        const r = ANALYTICS_REPORTS[k]
        return (
          <Link key={k} href={`/${section}/reports/analytics/${k}`} className="card p-4 hover:shadow-lg cursor-pointer transition-shadow text-left">
            <div className="text-2xl mb-2">{r.icon}</div>
            <h4 className="font-semibold mb-2 text-primary break-words">{r.title}</h4>
            <p className="text-sm text-secondary break-words">{r.about}</p>
          </Link>
        )
      })}
    </>
  )
}
