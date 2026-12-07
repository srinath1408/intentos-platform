import type { ProductIntelligenceResponse } from '../../hooks/use-intent-os-query'

const PRESET_LABELS: Record<string, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  last_7_days: 'Last 7 days',
  week_to_date: 'This Week',
  month_to_date: 'This Month',
  last_month: 'Last month',
  last_30_days: 'Last 30 days',
  quarter_to_date: 'This Quarter',
  year_to_date: 'This Year',
}

export function formatReportingPreset(preset: string): string {
  return PRESET_LABELS[preset] ?? preset.replace(/_/g, ' ')
}

function getDatePartsInTimeZone(
  date: Date,
  timeZone: string
): { year: number; month: string; monthIndex: number; day: number } {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
  const parts = formatter.formatToParts(date)
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? date.getUTCFullYear())
  const month = parts.find((p) => p.type === 'month')?.value ?? ''
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? date.getUTCDate())

  const monthNumFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'numeric',
  })
  const monthIndex = Number(monthNumFormatter.format(date))

  return { year, month, monthIndex, day }
}

function resolveSafeTimeZone(timeZone: string | null | undefined): string {
  const candidate = timeZone?.trim() || 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date())
    return candidate
  } catch {
    return 'UTC'
  }
}

export function formatReportingPeriodRange(
  startIso: string,
  endIso: string,
  timeZone: string
): string {
  const start = new Date(startIso)
  const end = new Date(endIso)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return 'Current reporting period'
  }

  const safeTz = resolveSafeTimeZone(timeZone)
  const s = getDatePartsInTimeZone(start, safeTz)
  const e = getDatePartsInTimeZone(end, safeTz)

  if (s.year === e.year && s.monthIndex === e.monthIndex && s.day === e.day) {
    return `${s.month} ${s.day}, ${s.year}`
  }
  if (s.year === e.year && s.monthIndex === e.monthIndex) {
    return `${s.month} ${s.day}–${e.day}, ${s.year}`
  }
  if (s.year === e.year) {
    return `${s.month} ${s.day} – ${e.month} ${e.day}, ${s.year}`
  }
  return `${s.month} ${s.day}, ${s.year} – ${e.month} ${e.day}, ${e.year}`
}

export function formatReportCutoffTimestamp(endIso: string, timeZone: string): string {
  const end = new Date(endIso)
  if (Number.isNaN(end.getTime())) {
    return 'Unavailable'
  }
  const safeTz = resolveSafeTimeZone(timeZone)
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(end)
  const timePart = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(end)
  return `${datePart} at ${timePart}`
}

export function formatDateTimeInStoreTimezone(
  iso: string | null | undefined,
  timeZone: string | null | undefined
): string {
  if (!iso || typeof iso !== 'string') {
    return 'Unavailable'
  }
  return formatReportCutoffTimestamp(iso, timeZone ?? 'UTC')
}

export function getProductRankingSummary(data: ProductIntelligenceResponse): string {
  const sortBy = data.ranking.sort_by ?? 'weighted_score'
  const sortDirection = data.ranking.sort_direction ?? 'desc'
  const dir = sortDirection === 'asc' ? 'lowest to highest' : 'highest to lowest'
  switch (sortBy) {
    case 'revenue':
      return `Products are ranked ${dir} by net sales revenue in ${data.currency}.`
    case 'units_sold':
      return `Products are ranked ${dir} by total units sold.`
    case 'price':
      return `Products are ranked ${dir} by current retail price in ${data.currency}.`
    case 'weighted_score':
    default:
      return 'Each product is ranked using an equal combination of its revenue contribution and units sold.'
  }
}
