// MBM-375 (from MBM-370): the Inventory → Analytics reports, and which business
// types get which. Shared by the API and the report page (no server code here).

export const ANALYTICS_REPORTS = {
  category: {
    icon: '🗂️', title: 'Category Performance', group: 'Category',
    about: 'Sales and stock by department / category: what turns over and what sits.',
    notSetHelp: "Category comes from the product's or inventory item's category.",
  },
  size: {
    icon: '📐', title: 'Size Distribution', group: 'Size',
    about: 'Which sizes sell and which sizes you hold in stock.',
    notSetHelp: "Size comes from the size picked at the till, the item's size detail, or a size in the variant name (e.g. \"M / Black\").",
  },
  color: {
    icon: '🌈', title: 'Colour Performance', group: 'Colour',
    about: 'Best and worst selling colours.',
    notSetHelp: "Colour comes from the item's colour detail (e.g. on its variant).",
  },
  season: {
    icon: '🌟', title: 'Seasonal Analysis', group: 'Season',
    about: 'How seasonal stock performs, and items on promotion in the period.',
    notSetHelp: "Season comes from the item's season detail; items whose promotion dates cover the period show as \"On promotion\".",
  },
  brand: {
    icon: '🏷️', title: 'Brand Performance', group: 'Brand',
    about: 'Sales and stock by brand.',
    notSetHelp: 'Brand comes from the brand chosen on the product.',
  },
  markdown: {
    icon: '💰', title: 'Markdown Analysis', group: 'Markdown',
    about: 'What sold below its regular price, by how much, and what the discounts cost.',
    notSetHelp: '',
  },
  shrinkage: {
    icon: '🗑️', title: 'Shrinkage & Waste', group: 'Reason',
    about: 'Stock lost to damage, theft, expiry and stock counts that came up short.',
    notSetHelp: '',
  },
  sustainability: {
    icon: '♻️', title: 'Sustainability Report', group: 'Kind',
    about: 'Second-hand (reused) clothing — bales and used items — against new stock.',
    notSetHelp: 'Inventory items have no New / Used condition, so they show as Not set.',
  },
} as const

export type AnalyticsReport = keyof typeof ANALYTICS_REPORTS
export const ALL_ANALYTICS_REPORTS = Object.keys(ANALYTICS_REPORTS) as AnalyticsReport[]

/** The reports a business type gets, in the order they're shown */
export function analyticsReportsFor(businessType: string | null | undefined): AnalyticsReport[] {
  return businessType === 'clothing'
    ? ['category', 'size', 'color', 'season', 'brand', 'markdown', 'shrinkage', 'sustainability']
    : ['category', 'season', 'brand', 'markdown', 'shrinkage']
}

/** Entries for a section's Reports page list (same shape as its reportOptions) */
export function analyticsReportOptions(section: string) {
  return analyticsReportsFor(section).map(k => {
    const r = ANALYTICS_REPORTS[k]
    return { title: `${r.icon} ${r.title}`, description: r.about, href: `/${section}/reports/analytics/${k}`, icon: r.icon, color: 'bg-indigo-600 hover:bg-indigo-700' }
  })
}
