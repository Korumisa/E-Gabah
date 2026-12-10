/**
 * Live data hub: tells stores when data they show was changed elsewhere
 * (another user/role, another device, or another tab).
 *
 * - Cloud: Supabase Realtime `postgres_changes` + re-fetch when the tab
 *   regains focus (fallback if Realtime is not enabled on a table).
 * - Local demo: `storage` events between tabs (see create-local-repository).
 *
 * Keys are table names (cloud) or localStorage keys (local).
 */
import type { RealtimeChannel } from '@supabase/supabase-js'
import {
  isRelationalEnabled,
  refreshRelationalTable,
  subscribeRelationalConflict,
  wasRelationalHydrated,
} from '@/lib/cloud-relational'
import {
  ALL_RELATIONAL_HYDRATE_SPECS,
  type OpsTableName,
} from '@/lib/ops-relational/types'
import { getSupabase } from '@/lib/supabase-client'

type Listener = { keys: Set<string>; cb: () => void }
const listeners = new Set<Listener>()

export function subscribeLive(keys: string[], cb: () => void): () => void {
  const entry: Listener = { keys: new Set(keys), cb }
  listeners.add(entry)
  return () => {
    listeners.delete(entry)
  }
}

export function emitLive(keys: Iterable<string>): void {
  const changed = new Set(keys)
  if (!changed.size) return
  for (const l of [...listeners]) {
    for (const k of l.keys) {
      if (changed.has(k)) {
        try {
          l.cb()
        } catch (e) {
          console.error('live reload failed', e)
        }
        break
      }
    }
  }
}

const RELATIONAL_TABLES = new Set<string>(
  ALL_RELATIONAL_HYDRATE_SPECS.map((s) => s.table),
)

/** Tables owned by stores that load them themselves (not the relational cache). */
export const DIRECT_LIVE_TABLES = [
  'partners',
  'products',
  'profiles',
  'stock_balances',
  'stock_movements',
  'stock_corrections',
  'attendance_records',
  'leave_requests',
  'app_settings',
] as const

const FOCUS_REFRESH_MIN_MS = 10_000
const DEBOUNCE_MS = 250

/**
 * Start listening for remote changes. Call once after cloud hydrate.
 * Returns a stop function.
 */
export function startCloudLiveSync(): () => void {
  const sb = getSupabase()
  if (!sb || !isRelationalEnabled()) return () => undefined

  let stopped = false
  const queued = new Set<string>()
  let timer: number | undefined
  let lastFullRefresh = Date.now()

  async function processQueue() {
    timer = undefined
    const tables = [...queued]
    queued.clear()
    const changed: string[] = []
    await Promise.all(
      tables.map(async (t) => {
        if (RELATIONAL_TABLES.has(t)) {
          try {
            if (await refreshRelationalTable(t as OpsTableName)) changed.push(t)
          } catch (e) {
            console.error(`refresh ${t} failed`, e)
          }
        } else {
          changed.push(t)
        }
      }),
    )
    if (!stopped) emitLive(changed)
  }

  function enqueue(table: string) {
    queued.add(table)
    if (timer === undefined) timer = window.setTimeout(processQueue, DEBOUNCE_MS)
  }

  const channel: RealtimeChannel = sb.channel('egabah-live')
  const allTables = [...RELATIONAL_TABLES, ...DIRECT_LIVE_TABLES]
  for (const table of allTables) {
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table },
      () => enqueue(table),
    )
  }
  channel.subscribe()

  function refreshAll() {
    if (Date.now() - lastFullRefresh < FOCUS_REFRESH_MIN_MS) return
    lastFullRefresh = Date.now()
    for (const t of RELATIONAL_TABLES) {
      if (wasRelationalHydrated(t as OpsTableName)) queued.add(t)
    }
    for (const t of DIRECT_LIVE_TABLES) queued.add(t)
    if (timer === undefined) timer = window.setTimeout(processQueue, DEBOUNCE_MS)
  }

  const onVisible = () => {
    if (document.visibilityState === 'visible') refreshAll()
  }
  window.addEventListener('focus', refreshAll)
  document.addEventListener('visibilitychange', onVisible)

  const offConflict = subscribeRelationalConflict((table) => emitLive([table]))

  return () => {
    stopped = true
    if (timer !== undefined) window.clearTimeout(timer)
    window.removeEventListener('focus', refreshAll)
    document.removeEventListener('visibilitychange', onVisible)
    offConflict()
    void sb.removeChannel(channel)
  }
}
