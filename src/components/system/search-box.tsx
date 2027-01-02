'use client'

/**
 * MBM-409: search box for the System screens' lists. The lists are already
 * loaded in full, so filtering happens in the page.
 */

/** True when every typed word appears in one of the texts (case ignored). */
export function matches(query: string, ...texts: Array<string | number | null | undefined>) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = texts.filter(t => t !== null && t !== undefined).join(' ').toLowerCase()
  return words.every(w => hay.includes(w))
}

export function SearchBox({ value, onChange, placeholder, shown, total }: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  shown?: number
  total?: number
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <input
        type="search"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={`🔍 ${placeholder}`}
        aria-label={placeholder}
        className="w-full sm:w-80 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-primary"
      />
      {value.trim() && shown !== undefined && total !== undefined && (
        <span className="text-sm text-secondary">{shown} of {total}</span>
      )}
    </div>
  )
}
