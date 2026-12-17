import { readDisplayPrefs } from '@/features/settings/app-settings'

/** Locale angka sesuai Pengaturan › Preferensi › Format angka. */
export function numberLocale(): 'id-ID' | 'en-US' {
  return readDisplayPrefs().numberFormat === 'en' ? 'en-US' : 'id-ID'
}

export function formatNumber(value: number, maxDigits = 3): string {
  return new Intl.NumberFormat(numberLocale(), {
    maximumFractionDigits: maxDigits,
  }).format(value)
}

/** Angka dengan jumlah desimal tetap, mis. 65 → "65,0". */
export function formatDecimal(value: number, digits = 1): string {
  return new Intl.NumberFormat(numberLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value)
}

export function formatPercent(value: number, digits = 1): string {
  return `${formatDecimal(value, digits)}%`
}

export function formatRupiah(value: number): string {
  const rounded = Math.round(value)
  return `${rounded < 0 ? '-' : ''}Rp\u00a0${formatNumber(Math.abs(rounded), 0)}`
}

export function formatRupiahShort(value: number): string {
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (abs >= 1_000_000_000) return `${sign}Rp\u00a0${formatDecimal(abs / 1_000_000_000)} M`
  if (abs >= 1_000_000) return `${sign}Rp\u00a0${formatDecimal(abs / 1_000_000)} jt`
  return formatRupiah(value)
}
