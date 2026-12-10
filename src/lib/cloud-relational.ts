import { isSupabaseConfigured } from '@/lib/supabase-client'
import { mapSupabaseError } from '@/features/master/master-cloud'
import {
  clearCloudPersistError,
  setCloudPersistError,
} from '@/lib/cloud-persist-bus'
import type { OpsTableName } from '@/lib/ops-relational/types'
import {
  ConflictError,
  diffSave,
  fetchAllRows,
  indexRows,
  sameRowSet,
  type Row,
} from '@/lib/diff-save'

/** Local projection: what the stores currently hold (incl. unsaved edits). */
const cache = new Map<OpsTableName, Row[]>()
/**
 * Last state known to be on the server, by id. Saves are diffed against this,
 * so a client only writes rows it changed and only deletes rows it removed —
 * rows other users added since our last fetch are never touched.
 */
const baseline = new Map<OpsTableName, Map<string, Row>>()
const hydrateOk = new Map<OpsTableName, boolean>()
const saveTimers = new Map<OpsTableName, number>()
const pending = new Map<OpsTableName, Row[]>()
const inFlight = new Map<OpsTableName, Promise<void>>()

/** Server rejects UPDATE/DELETE on these (see migration 20261210_21). */
const APPEND_ONLY_TABLES = new Set<OpsTableName>(['audit_logs'])

export function isRelationalEnabled(): boolean {
  return isSupabaseConfigured()
}

export function getRelationalCache(table: OpsTableName): Row[] | undefined {
  return cache.get(table)
}

export function setRelationalCache(table: OpsTableName, rows: Row[]): void {
  cache.set(table, rows)
}

/**
 * Rows just confirmed by the server (e.g. returned by an RPC): update both the
 * local projection and the diff baseline so they are not written back.
 */
export function markRelationalServerState(table: OpsTableName, rows: Row[]): void {
  cache.set(table, rows)
  baseline.set(table, indexRows(rows))
}

export function wasRelationalHydrated(table: OpsTableName): boolean {
  return hydrateOk.get(table) === true
}

function hasRelationalHydrateFailure(): boolean {
  for (const ok of hydrateOk.values()) {
    if (ok === false) return true
  }
  return false
}

export async function loadRelationalTable(table: OpsTableName): Promise<Row[]> {
  const rows = await fetchAllRows(table)
  cache.set(table, rows)
  baseline.set(table, indexRows(rows))
  hydrateOk.set(table, true)
  return rows
}

/** Kept for callers that check `instanceof`. */
export { ConflictError as RelationalConflictError }

/**
 * Diff save against the last known server state (see `diffSave`):
 * rows other users added since our last fetch are never touched.
 */
export async function saveRelationalTable(
  table: OpsTableName,
  rows: Row[],
): Promise<void> {
  const base = baseline.get(table) ?? new Map<string, Row>()
  baseline.set(table, base)
  const { conflicts } = await diffSave(table, rows, base, {
    appendOnly: APPEND_ONLY_TABLES.has(table),
  })
  if (conflicts.length) {
    // Our local copy of these ids is stale: take the server's version.
    const fresh = await fetchAllRows(table)
    cache.set(table, fresh)
    baseline.set(table, indexRows(fresh))
    throw new ConflictError(table, conflicts)
  }
}

function isForbiddenWrite(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code: unknown }).code)
      : ''
  const msg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message: unknown }).message)
      : String(err)
  return code === '42501' || /permission|row-level security/i.test(msg)
}

type ConflictListener = (table: OpsTableName) => void
const conflictListeners = new Set<ConflictListener>()

/** Notified after a rejected/colliding save re-fetched the table from the server. */
export function subscribeRelationalConflict(listener: ConflictListener): () => void {
  conflictListeners.add(listener)
  return () => {
    conflictListeners.delete(listener)
  }
}

/** The server refused the write (RLS, period lock, constraint) — not a network blip. */
function isServerRejection(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code: unknown }).code)
      : ''
  return code === '42501' || code === 'P0001' || code.startsWith('23')
}

/**
 * After a rejected write, local rows no longer match the server and every
 * later save would retry the same forbidden change. Take the server's rows
 * and let stores reload, so the UI shows what is actually saved.
 */
async function revertToServer(table: OpsTableName): Promise<void> {
  try {
    const fresh = await fetchAllRows(table)
    if (pending.has(table)) return
    cache.set(table, fresh)
    baseline.set(table, indexRows(fresh))
    for (const l of conflictListeners) l(table)
  } catch {
    // offline: keep local rows, next save retries
  }
}

function reportSaveError(table: OpsTableName, e: unknown) {
  if (e instanceof ConflictError) {
    setCloudPersistError(e.message)
    for (const l of conflictListeners) l(table)
    return
  }
  setCloudPersistError(mapSupabaseError(e))
  if (isServerRejection(e)) void revertToServer(table)
}

/** Serialize saves per table so diffs are always taken against a settled baseline. */
function runSave(table: OpsTableName, rows: Row[]): Promise<void> {
  const prev = inFlight.get(table) ?? Promise.resolve()
  const next = prev
    .catch(() => undefined)
    .then(() => saveRelationalTable(table, rows))
  const tracked = next.finally(() => {
    if (inFlight.get(table) === tracked) inFlight.delete(table)
  })
  inFlight.set(table, tracked)
  return next
}

export function scheduleRelationalSave(
  table: OpsTableName,
  rows: Row[],
  opts?: { quietForbidden?: boolean },
): void {
  if (!isRelationalEnabled()) return
  cache.set(table, rows)
  pending.set(table, rows)
  const prev = saveTimers.get(table)
  if (prev) window.clearTimeout(prev)
  const handle = window.setTimeout(() => {
    saveTimers.delete(table)
    pending.delete(table)
    void runSave(table, rows).catch((e) => {
      if (opts?.quietForbidden && isForbiddenWrite(e)) return
      reportSaveError(table, e)
    })
  }, 300)
  saveTimers.set(table, handle)
}

/** Push this table's pending edits (if any) and wait for in-flight saves. */
async function flushTable(table: OpsTableName): Promise<boolean> {
  const timer = saveTimers.get(table)
  if (timer) window.clearTimeout(timer)
  saveTimers.delete(table)
  const rows = pending.get(table)
  pending.delete(table)
  try {
    if (rows) await runSave(table, rows)
    else await inFlight.get(table)
    return true
  } catch (e) {
    reportSaveError(table, e)
    return false
  }
}

export async function flushPendingRelationalSaves(): Promise<void> {
  if (!isRelationalEnabled()) return
  const tables = new Set<OpsTableName>([...pending.keys(), ...inFlight.keys()])
  const outcomes = await Promise.all([...tables].map((t) => flushTable(t)))
  if (outcomes.every((ok) => ok) && !hasRelationalHydrateFailure()) {
    clearCloudPersistError()
  }
}

/**
 * Re-fetch one table after another user changed it.
 * Local edits are flushed first so they are not lost.
 * Resolves true when the local projection changed.
 */
export async function refreshRelationalTable(table: OpsTableName): Promise<boolean> {
  if (!isRelationalEnabled() || !wasRelationalHydrated(table)) return false
  await flushTable(table)
  const rows = await fetchAllRows(table)
  // New local edits arrived while fetching: keep them, retry on next signal.
  if (pending.has(table) || inFlight.has(table)) return false
  const changed = !sameRowSet(cache.get(table), rows)
  cache.set(table, rows)
  baseline.set(table, indexRows(rows))
  return changed
}

export async function hydrateRelationalTables(
  specs: { table: OpsTableName }[],
): Promise<{ failed: string[] }> {
  if (!isRelationalEnabled()) return { failed: [] }
  const failed: string[] = []
  await Promise.all(
    specs.map(async ({ table }) => {
      try {
        await loadRelationalTable(table)
      } catch {
        hydrateOk.set(table, false)
        failed.push(table)
      }
    }),
  )
  if (failed.length) {
    setCloudPersistError(
      `Gagal memuat tabel: ${failed.join(', ')}. Aplikasi menunggu cloud siap.`,
    )
  } else {
    clearCloudPersistError()
  }
  return { failed }
}
