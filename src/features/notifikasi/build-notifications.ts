import { readAppSettings } from '@/features/settings/app-settings'
import type { AuditLog } from '@/features/audit/audit-data'
import type { PayableRow, ReceivableRow } from '@/features/keuangan/keuangan-data'
import type { Purchase } from '@/features/pembelian/pembelian-data'
import type { PayrollRun } from '@/features/payroll/payroll-data'
import type { ProductionBatch } from '@/features/produksi/produksi-data'
import type { StockRow } from '@/features/persediaan/persediaan-data'
import { formatQty, isLowStock } from '@/features/persediaan/persediaan-data'

export type AppNotification = {
  id: string
  title: string
  meta: string
  href?: string
  unread: boolean
}

type Input = {
  stocks: StockRow[]
  payables: PayableRow[]
  receivables: ReceivableRow[]
  purchases: Purchase[]
  batches: ProductionBatch[]
  payrollRuns: PayrollRun[]
  audit: AuditLog[]
  dismissed: Set<string>
}

export function buildNotifications(input: Input): AppNotification[] {
  const items: AppNotification[] = []
  const { notif, stock } = readAppSettings()

  for (const s of notif.stockLow && stock.lowStockAlert ? input.stocks : []) {
    if (!isLowStock(s)) continue
    const id = `stock-${s.sku}-${s.location}`
    items.push({
      id,
      title: `Stok rendah: ${s.name}`,
      meta: `${s.location} · ${formatQty(s.qty, s.unit)} (min ${formatQty(s.minQty, s.unit)})`,
      href: '/app/persediaan',
      unread: !input.dismissed.has(id),
    })
  }

  for (const p of notif.overdueAlert ? input.payables : []) {
    if (p.status !== 'overdue') continue
    const id = `ap-${p.id}`
    items.push({
      id,
      title: `Utang terlambat: ${p.supplier}`,
      meta: `${p.invoice} · lewat ${p.agingDays} hari`,
      href: '/app/keuangan/utang',
      unread: !input.dismissed.has(id),
    })
  }

  for (const r of notif.overdueAlert ? input.receivables : []) {
    if (r.status !== 'overdue') continue
    const id = `ar-${r.id}`
    items.push({
      id,
      title: `Piutang terlambat: ${r.customer}`,
      meta: `${r.invoice} · lewat ${r.agingDays} hari`,
      href: '/app/keuangan/piutang',
      unread: !input.dismissed.has(id),
    })
  }

  for (const p of input.purchases) {
    if (p.voidedAt) continue
    if (p.stage === 'diajukan') {
      const id = `pb-sub-${p.id}`
      items.push({
        id,
        title: 'Pembelian menunggu persetujuan',
        meta: p.id,
        href: `/app/pembelian?dok=${encodeURIComponent(p.id)}`,
        unread: !input.dismissed.has(id),
      })
      continue
    }
    if (p.stage === 'menunggu_selesai') {
      const id = `pb-done-${p.id}`
      items.push({
        id,
        title: 'Pembelian menunggu selesai',
        meta: p.id,
        href: `/app/pembelian/penerimaan?dok=${encodeURIComponent(p.id)}`,
        unread: !input.dismissed.has(id),
      })
      continue
    }
    if (p.stage === 'ditolak') {
      const id = `pb-rej-${p.id}`
      items.push({
        id,
        title: 'Pembelian ditolak keuangan',
        meta: p.rejectReason ? `${p.id} · ${p.rejectReason}` : p.id,
        href: `/app/pembelian?dok=${encodeURIComponent(p.id)}`,
        unread: !input.dismissed.has(id),
      })
      continue
    }
    if (p.stage !== 'ditimbang' || !notif.weighConfirm) continue
    const id = `wb-${p.id}`
    items.push({
      id,
      title: `Timbang menunggu konfirmasi`,
      meta: p.id,
      href: `/app/pembelian/penerimaan?dok=${encodeURIComponent(p.id)}`,
      unread: !input.dismissed.has(id),
    })
  }

  for (const run of input.payrollRuns) {
    if (
      run.status === 'menunggu_hr' ||
      run.status === 'menunggu_admin' ||
      run.status === 'menunggu_keuangan' ||
      run.status === 'menunggu_approve'
    ) {
      const id = `pr-appr-${run.id}`
      const href =
        run.status === 'menunggu_keuangan' || run.status === 'menunggu_approve'
          ? `/app/keuangan/payroll?dok=${encodeURIComponent(run.id)}`
          : `/hr/payroll/persetujuan`
      items.push({
        id,
        title: 'Gaji menunggu persetujuan',
        meta: `${run.id} · ${run.period}`,
        href,
        unread: !input.dismissed.has(id),
      })
      continue
    }
    if (run.status === 'siap_cair') {
      const id = `pr-cair-${run.id}`
      items.push({
        id,
        title: 'Gaji siap cair',
        meta: `${run.id} · ${run.period}`,
        href: `/app/keuangan/payroll?dok=${encodeURIComponent(run.id)}`,
        unread: !input.dismissed.has(id),
      })
    }
  }

  for (const b of input.batches) {
    if (b.stage !== 'submitted') continue
    const id = `bat-sub-${b.id}`
    items.push({
      id,
      title: 'Batch menunggu persetujuan',
      meta: b.id,
      href: `/app/produksi?dok=${encodeURIComponent(b.id)}`,
      unread: !input.dismissed.has(id),
    })
  }

  for (const log of input.audit.slice(0, 5)) {
    const id = `aud-${log.id}`
    items.push({
      id,
      title: `Audit ${log.action}: ${log.entity}`,
      meta: `${log.entityId} · ${log.actor}`,
      href: '/app/audit',
      unread: !input.dismissed.has(id),
    })
  }

  return items.slice(0, 40)
}
