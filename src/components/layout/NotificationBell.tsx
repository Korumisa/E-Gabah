import type { UserRole } from '@/types/auth'
import { SETTINGS_EVENT } from '@/features/settings/app-settings'
import { canAccessPath } from '@/features/nav/nav-config'
import { useAuth } from '@/features/auth/AuthContext'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuditStore } from '@/features/audit/audit-store'
import { useFinanceStore } from '@/features/keuangan/finance-store'
import { buildNotifications } from '@/features/notifikasi/build-notifications'
import { usePembelian } from '@/features/pembelian/PembelianContext'
import { usePersediaanStore } from '@/features/persediaan/persediaan-store'
import { usePayrollStore } from '@/features/payroll/payroll-store'
import { useProduksi } from '@/features/produksi/ProduksiContext'

const DISMISS_KEY = 'egabah.notif.dismissed'

function loadDismissed(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISS_KEY)
    if (!raw) return new Set()
    const arr = JSON.parse(raw) as string[]
    return new Set(Array.isArray(arr) ? arr : [])
  } catch {
    return new Set()
  }
}

/** Jangan tampilkan notifikasi yang halamannya tidak bisa dibuka peran ini. */
function canOpen(role: UserRole | undefined, href: string): boolean {
  if (!role) return false
  const path = href.split('?')[0]
  if (path.startsWith('/hr')) return role === 'admin' || role === 'hr'
  return canAccessPath(role, path)
}

function saveDismissed(ids: Set<string>) {
  localStorage.setItem(DISMISS_KEY, JSON.stringify([...ids].slice(-200)))
}

export function NotificationBell() {
  const rootRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [dismissed, setDismissed] = useState(loadDismissed)
  const { stocks } = usePersediaanStore()
  const { payables, receivables } = useFinanceStore()
  const { purchases } = usePembelian()
  const { batches } = useProduksi()
  const { runs: payrollRuns } = usePayrollStore()
  const { logs } = useAuditStore()
  const { user } = useAuth()
  const [settingsTick, setSettingsTick] = useState(0)

  useEffect(() => {
    const bump = () => setSettingsTick((n) => n + 1)
    window.addEventListener(SETTINGS_EVENT, bump)
    return () => window.removeEventListener(SETTINGS_EVENT, bump)
  }, [])

  const items = useMemo(
    () =>
      buildNotifications({
        stocks,
        payables,
        receivables,
        purchases,
        batches,
        payrollRuns,
        audit: logs,
        dismissed,
      }).filter((n) => !n.href || canOpen(user?.role, n.href)),
    [
      stocks,
      payables,
      receivables,
      purchases,
      batches,
      payrollRuns,
      logs,
      dismissed,
      user?.role,
      settingsTick,
    ],
  )
  const unread = items.filter((n) => n.unread).length

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onEscape)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onEscape)
    }
  }, [open])

  function markAllRead() {
    const next = new Set(dismissed)
    for (const n of items) next.add(n.id)
    setDismissed(next)
    saveDismissed(next)
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={[
          'relative flex size-10 items-center justify-center rounded-xl border border-line bg-panel text-muted transition',
          'hover:border-brand-300 hover:bg-brand-50/50 hover:text-brand-800',
          open ? 'border-brand-300 bg-brand-50 text-brand-800' : '',
        ].join(' ')}
        aria-label="Notifikasi"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <svg
          viewBox="0 0 24 24"
          className="size-[18px]"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          aria-hidden
        >
          <path d="M6 9a6 6 0 0 1 12 0c0 7 3 7 3 7H3s3 0 3-7" />
          <path d="M10 19a2 2 0 0 0 4 0" />
        </svg>
        {unread > 0 ? (
          <span className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-brand-800 px-1 text-[11px] leading-none font-semibold text-white ring-2 ring-panel">
            {unread > 9 ? '9+' : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-2xl border border-line bg-panel shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-line px-3.5 py-2.5">
            <p className="text-[13px] font-semibold text-ink">Notifikasi</p>
            <span className="font-mono text-[12px] text-muted">{unread} baru</span>
          </div>
          <ul className="max-h-72 overflow-y-auto py-1">
            {items.length === 0 ? (
              <li className="px-3.5 py-4 text-center text-[12.5px] text-muted">
                Tidak ada notifikasi
              </li>
            ) : (
              items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const next = new Set(dismissed)
                      next.add(item.id)
                      setDismissed(next)
                      saveDismissed(next)
                      setOpen(false)
                      if (item.href) navigate(item.href)
                    }}
                    className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition hover:bg-brand-50/80"
                  >
                    <span
                      className={[
                        'mt-1.5 size-2 shrink-0 rounded-full',
                        item.unread ? 'bg-brand-600' : 'bg-line',
                      ].join(' ')}
                    />
                    <span className="min-w-0">
                      <span className="block text-[13px] leading-snug font-medium text-ink">
                        {item.title}
                      </span>
                      <span className="mt-0.5 block font-mono text-[12px] text-muted">
                        {item.meta}
                      </span>
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
          <div className="border-t border-line px-3.5 py-2">
            <button
              type="button"
              onClick={() => {
                markAllRead()
                setOpen(false)
              }}
              className="w-full rounded-xl px-2 py-1.5 text-center text-[12px] font-medium text-brand-800 transition hover:bg-brand-50"
            >
              Tandai semua dibaca
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
