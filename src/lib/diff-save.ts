/**
 * Multi-user safe table sync helpers.
 *
 * Instead of "replace the whole table with what this browser holds" (which
 * deletes/overwrites rows other users wrote since our last fetch), a save is
 * diffed against `base` — the rows we last saw on the server:
 *   new id       → INSERT (an id collision is reported, never overwritten)
 *   changed row  → UPSERT
 *   removed id   → DELETE (only ids we actually had)
 */
import { getSupabase } from '@/lib/supabase-client'

export type Row = Record<string, unknown>

/** PostgREST caps one select (default 1000 rows) — page through. */
const PAGE_SIZE = 1000
const IGNORED_COLUMNS = new Set(['created_at', 'updated_at'])

export function rowId(row: Row): string {
  const id = row.id
  return id == null ? '' : String(id)
}

export function indexRows(rows: Row[]): Map<string, Row> {
  const map = new Map<string, Row>()
  for (const row of rows) {
    const id = rowId(row)
    if (id) map.set(id, row)
  }
  return map
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value as Row).sort()
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Row)[k])}`)
    .join(',')}}`
}

function normCell(value: unknown): string {
  if (value == null || value === '') return ''
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'object') return stableStringify(value)
  const s = String(value)
  // numeric columns can come back as "12.50" vs 12.5
  if (/^-?\d+(\.\d+)?$/.test(s)) return String(Number(s))
  return s
}

/** Compare only the columns the client projects (server may add more). */
export function sameRow(server: Row, local: Row): boolean {
  for (const [key, value] of Object.entries(local)) {
    if (IGNORED_COLUMNS.has(key)) continue
    if (normCell(server[key]) !== normCell(value)) return false
  }
  return true
}

export function sameRowSet(a: Row[] | undefined, b: Row[]): boolean {
  if (!a || a.length !== b.length) return false
  const byId = indexRows(a)
  if (byId.size !== a.length) return false
  for (const row of b) {
    const old = byId.get(rowId(row))
    if (!old || !sameRow(old, row) || !sameRow(row, old)) return false
  }
  return true
}

export async function fetchAllRows(table: string, columns = '*'): Promise<Row[]> {
  const sb = getSupabase()
  if (!sb) throw new Error('Supabase belum dikonfigurasi.')
  const out: Row[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await sb
      .from(table)
      .select(columns)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    const page = (data ?? []) as unknown as Row[]
    out.push(...page)
    if (page.length < PAGE_SIZE) break
  }
  return out
}

export function isUniqueViolation(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code: unknown }).code)
      : ''
  return code === '23505'
}

export class ConflictError extends Error {
  readonly code = 'EGABAH_CONFLICT'
  readonly table: string
  readonly ids: string[]
  constructor(table: string, ids: string[]) {
    super(
      `Nomor ${ids.join(', ')} sudah dipakai pengguna lain. Data terbaru sudah dimuat — ulangi input Anda.`,
    )
    this.table = table
    this.ids = ids
  }
}

/**
 * Write the difference between `rows` and `base` to `table`.
 * Mutates `base` to reflect what is now on the server.
 * Returns ids whose INSERT collided with a row someone else created.
 */
export async function diffSave(
  table: string,
  rows: Row[],
  base: Map<string, Row>,
  opts?: { appendOnly?: boolean },
): Promise<{ conflicts: string[] }> {
  const sb = getSupabase()
  if (!sb) throw new Error('Supabase belum dikonfigurasi.')
  const now = new Date().toISOString()

  const keep = new Set<string>()
  const inserts: Row[] = []
  const updates: Row[] = []
  for (const row of rows) {
    const id = rowId(row)
    if (!id || keep.has(id)) continue
    keep.add(id)
    const prev = base.get(id)
    if (!prev) inserts.push({ ...row, updated_at: now })
    else if (!opts?.appendOnly && !sameRow(prev, row)) {
      updates.push({ ...row, updated_at: now })
    }
  }
  // Append-only tables (audit log): rows dropped locally, e.g. by a display
  // cap, are simply no longer cached — never deleted on the server.
  const drop = opts?.appendOnly ? [] : [...base.keys()].filter((id) => !keep.has(id))

  // Refuse accidental full wipe (empty local projection vs non-empty server).
  if (!opts?.appendOnly && keep.size === 0 && base.size > 0) {
    throw new Error(
      `Menolak hapus semua baris ${table} — payload kosong sementara remote masih berisi data.`,
    )
  }

  const conflicts: string[] = []
  if (inserts.length) {
    const { error } = await sb.from(table).insert(inserts)
    if (!error) {
      for (const row of inserts) base.set(rowId(row), row)
    } else {
      if (!isUniqueViolation(error)) throw error
      // Isolate which ids collide; insert the rest.
      for (const row of inserts) {
        const { error: one } = await sb.from(table).insert(row)
        if (!one) base.set(rowId(row), row)
        else if (isUniqueViolation(one)) conflicts.push(rowId(row))
        else throw one
      }
    }
  }
  if (updates.length) {
    const { error } = await sb.from(table).upsert(updates)
    if (error) throw error
    for (const row of updates) base.set(rowId(row), row)
  }
  if (drop.length) {
    const { error } = await sb.from(table).delete().in('id', drop)
    if (error) throw error
    for (const id of drop) base.delete(id)
  }
  return { conflicts }
}
