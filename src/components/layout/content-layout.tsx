'use client'


interface ContentLayoutProps {
  children: React.ReactNode
  title?: string
  subtitle?: string
  // Alias for `subtitle` — a large number of call sites across the app pass
  // `description` instead (the more natural name at the call site), which
  // this component silently ignored since it only ever destructured
  // `subtitle`: every one of those pages' intended subheading text never
  // rendered. Accepting both here fixes all of them at once rather than
  // renaming every call site.
  description?: string
  breadcrumb?: Array<{
    label: string
    href?: string
    isActive?: boolean
  }>
  headerActions?: React.ReactNode
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '4xl' | '6xl' | '7xl' | 'full'
  // MBM-407: kept so existing pages still compile; the Back button now lives
  // in the global header (components/layout/back-button.tsx) on every page.
  showBackButton?: boolean
}

export function ContentLayout({
  children,
  title,
  subtitle,
  description,
  breadcrumb,
  headerActions,
  maxWidth = 'full',
}: ContentLayoutProps) {
  const resolvedSubtitle = subtitle ?? description

  const maxWidthClasses = {
    'sm': 'max-w-sm',
    'md': 'max-w-md',
    'lg': 'max-w-lg',
    'xl': 'max-w-xl',
    '2xl': 'max-w-2xl',
    '4xl': 'max-w-4xl',
    '6xl': 'max-w-6xl',
    '7xl': 'max-w-7xl',
    'full': 'max-w-full'
  }

  return (
    <div className={`${maxWidthClasses[maxWidth]} mx-auto px-2 sm:px-0 py-1 min-w-0 w-full`}>
      {/* Breadcrumb Navigation */}
      {breadcrumb && breadcrumb.length > 0 && (
        <div className="mb-2 overflow-x-auto">
          <nav className="flex whitespace-nowrap min-w-0" aria-label="Breadcrumb">
            <ol className="flex items-center space-x-2 text-sm">
              {breadcrumb.map((item, index) => (
                <li key={index} className="flex items-center">
                  {index > 0 && (
                    <span className="text-gray-300 dark:text-gray-600 mx-2">/</span>
                  )}
                  {item.href && !item.isActive ? (
                    <a
                      href={item.href}
                      className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 truncate"
                    >
                      {item.label}
                    </a>
                  ) : (
                    <span className={`${item.isActive ? 'text-primary font-medium' : 'text-secondary'} truncate`}>
                      {item.label}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        </div>
      )}

      {/* Page Header */}
      {(title || headerActions) && (
        <div className="mb-3">
          <div className="space-y-2">
            {/* Title Section */}
            <div className="min-w-0">
              {title && (
                <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-primary break-words">
                  {title}
                </h1>
              )}
              {resolvedSubtitle && (
                <p className="mt-0.5 text-sm text-secondary break-words">
                  {resolvedSubtitle}
                </p>
              )}
            </div>

            {/* Actions Section - Responsive layout */}
            {headerActions && (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-end gap-2">
                {/* Actions take priority on mobile */}
                <div className="flex flex-wrap gap-2 sm:gap-3 min-w-0">
                  {headerActions}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Page Content */}
      <div className="space-y-6 min-w-0">
        {children}
      </div>
    </div>
  )
}