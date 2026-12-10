import {
  ConflictError,
  diffSave,
  fetchAllRows,
  indexRows,
  type Row,
} from '@/lib/diff-save'
import { mapSupabaseError } from '@/features/master/master-cloud'
import type { PersediaanSnapshot } from '@/features/persediaan/persediaan-storage'
import {
  correctionFromRow,
  correctionToRow,
  movementFromRow,
  movementToRow,
  stockFromRow,
  stockToRow,
  type StockBalanceRow,
  type StockCorrectionDbRow,
  type StockMovementDbRow,
} from '@/features/persediaan/persediaan-db-map'

export { mapSupabaseError }

type StockTable = 'stock_balances' | 'stock_movements' | 'stock_corrections'

/** Server rows last seen, by id — saves are diffed against these. */
const bases: Record<StockTable, Map<string, Row>> = {
  stock_balances: new Map(),
  stock_movements: new Map(),
  stock_corrections: new Map(),
}

function resetBase(table: StockTable, rows: Row[]) {
  const target = bases[table]
  target.clear()
  for (const [id, row] of indexRows(rows)) target.set(id, row)
}

export async function loadPersediaanCloud(): Promise<PersediaanSnapshot> {
  const [stocks, movements, corrections] = await Promise.all([
    fetchAllRows('stock_balances'),
    fetchAllRows('stock_movements'),
    fetchAllRows('stock_corrections'),
  ])
  resetBase('stock_balances', stocks)
  resetBase('stock_movements', movements)
  resetBase('stock_corrections', corrections)

  return {
    version: 1,
    stocks: (stocks as unknown as StockBalanceRow[]).map(stockFromRow),
    movements: (movements as unknown as StockMovementDbRow[]).map(movementFromRow),
    corrections: (corrections as unknown as StockCorrectionDbRow[]).map(
      correctionFromRow,
    ),
    updatedAt: new Date().toISOString(),
  }
}

/** Postgres rejects upsert payloads that target the same PK twice. */
export function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const row of rows) {
    const id = String(row.id ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ ...row, id })
  }
  return out
}

/**
 * stock_balances also has UNIQUE(sku, location). Two different ids for the same
 * pair make upsert fail with 23505 even after PK dedupe.
 */
export function dedupeStocksBySkuLocation<T extends { id: string; sku: string; location: string }>(
  rows: T[],
): T[] {
  const bySkuLoc = new Map<string, T>()
  for (const row of dedupeById(rows)) {
    bySkuLoc.set(`${row.sku}::${row.location}`, row)
  }
  return [...bySkuLoc.values()]
}

function dedupeStockBalances(rows: StockBalanceRow[]): StockBalanceRow[] {
  return dedupeStocksBySkuLocation(rows)
}

/**
 * Diff save: only rows this user added/changed/removed are written, so stock
 * movements recorded by other roles at the same time are not deleted.
 */
async function syncCollection<T extends { id: string }>(
  table: StockTable,
  rows: T[],
): Promise<string[]> {
  const { conflicts } = await diffSave(
    table,
    dedupeById(rows) as unknown as Row[],
    bases[table],
  )
  return conflicts
}

export async function savePersediaanCloud(
  snap: PersediaanSnapshot,
): Promise<void> {
  const conflicts = [
    ...(await syncCollection(
      'stock_balances',
      dedupeStockBalances(snap.stocks.map(stockToRow)),
    )),
    ...(await syncCollection(
      'stock_movements',
      dedupeById(snap.movements.map(movementToRow)),
    )),
    ...(await syncCollection(
      'stock_corrections',
      dedupeById(snap.corrections.map(correctionToRow)),
    )),
  ]
  if (conflicts.length) throw new ConflictError('persediaan', conflicts)
}
