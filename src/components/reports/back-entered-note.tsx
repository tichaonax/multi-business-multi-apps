/**
 * MBM-396: on an EOD / daily report, the part of the day's sales that was
 * entered later from paper (back entry), shown separately. Nothing when none.
 */
export function BackEnteredNote({ backEntered }: { backEntered?: { count: number; total: number } | null }) {
  if (!backEntered || !backEntered.count) return null
  return (
    <div className="mt-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-900/30 dark:border-amber-700 px-3 py-2 text-sm text-amber-900 dark:text-amber-200 print:bg-white print:text-gray-900">
      ⏪ Of which entered later from paper (back entry): <b>{backEntered.count}</b> sale(s) · <b>${Number(backEntered.total).toFixed(2)}</b>
    </div>
  )
}
