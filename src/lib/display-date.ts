import { readAppSettings, readDisplayPrefs } from '@/features/settings/app-settings'

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, mei: 4, may: 4, jun: 5, jul: 6,
  agu: 7, agt: 7, ags: 7, aug: 7, sep: 8, okt: 9, oct: 9, nov: 10,
  des: 11, dec: 11,
}

/** Parse `YYYY-MM-DD`, ISO datetime penuh, atau label lama seperti "29 Okt 2026". */
export function parseDisplayDate(iso: string): Date {
  const trimmed = iso.trim()
  if (!trimmed) return new Date(NaN)
  const label = trimmed.match(/^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{4})$/)
  if (label) {
    const month = MONTHS[label[2].toLowerCase()]
    return month === undefined
      ? new Date(NaN)
      : new Date(Number(label[3]), month, Number(label[1]))
  }
  if (
    /T\d|[+\-]\d{2}:\d{2}$|Z$/i.test(trimmed) ||
    /\s\d{2}:\d{2}/.test(trimmed)
  ) {
    return new Date(trimmed)
  }
  return new Date(`${trimmed.slice(0, 10)}T00:00:00`)
}

/** Format for UI — never throws on bad / ISO datetime stamps. */
export function formatDisplayDate(
  iso: string,
  opts: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  },
): string {
  if (!iso) return '—'
  const d = parseDisplayDate(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (opts.day && readDisplayPrefs().dateFormat === 'ymd') {
    return localDateKey(d)
  }
  return new Intl.DateTimeFormat('id-ID', opts).format(d)
}

/** Tanggal dan jam, mis. "29 Okt 2026, 14.30". */
export function formatDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const time = new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
  return `${formatDisplayDate(iso)}, ${time}`
}

/** Periode gaji atau buku, "2026-10" menjadi "Oktober 2026". */
export function formatPeriod(period: string): string {
  return /^\d{4}-\d{2}$/.test(period)
    ? formatDisplayDate(`${period}-01`, { month: 'long', year: 'numeric' })
    : period
}

/** Selisih hari dari jatuh tempo sampai hari ini; 0 bila belum lewat. */
export function daysPastDue(due: string, now = new Date()): number {
  const d = parseDisplayDate(due)
  if (Number.isNaN(d.getTime())) return 0
  const from = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const to = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.max(0, Math.round((to - from) / 86_400_000))
}

/** Terlambat = lewat jatuh tempo + masa toleransi di Pengaturan › Keuangan. */
export function isOverdue(due: string | undefined, today?: string): boolean {
  if (!due) return false
  const now = today ? parseDisplayDate(today) : new Date()
  return daysPastDue(due, now) > readAppSettings().finance.overdueGraceDays
}

function localDateKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Calendar day key `YYYY-MM-DD` from date-only or ISO datetime. */
export function dateKeyFromIso(iso: string): string {
  const trimmed = iso.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10)
  const d = parseDisplayDate(trimmed)
  if (Number.isNaN(d.getTime())) return trimmed.slice(0, 10)
  return localDateKey(d)
}
