import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useAuditStore } from '@/features/audit/audit-store'
import { useAuth } from '@/features/auth/AuthContext'
import { type AccountMapKey } from '@/features/keuangan/gl-data'
import type { DualTrackResult } from '@/features/keuangan/dual-track-result'
import { useFinanceStore } from '@/features/keuangan/finance-store'
import { assertPeriodOpen } from '@/features/keuangan/period-gate'
import { todayIsoDate } from '@/features/keuangan/period-helpers'
import {
  isPayrollPending,
  nextPayrollId,
  runTotal,
  type PayrollLine,
  type PayrollRun,
  type PayrollStatus,
} from '@/features/payroll/payroll-data'
import { payrollRepository } from '@/features/payroll/payroll-storage'
import {
  clearApprovals,
  hasApproval,
  upsertApproval,
  type ApprovalStamp,
} from '@/features/workflow/approvals'
import { hasProof, type ProofAttachment } from '@/features/workflow/proof'
import { useLiveReload } from '@/lib/use-live-reload'

type PayrollStoreValue = {
  runs: PayrollRun[]
  createRun: (period: string, lines: PayrollLine[], note: string) => string
  updateDraft: (
    id: string,
    patch: { lines?: PayrollLine[]; note?: string; mutationNote?: string },
  ) => void
  submitForApproval: (id: string) => string | undefined
  approveAsHr: (id: string) => string | undefined
  approveAsAdmin: (id: string) => string | undefined
  approveAsKeuangan: (id: string) => string | undefined
  rejectRun: (id: string, reason: string) => string | undefined
  postRun: (id: string, proof: ProofAttachment | string) => DualTrackResult
  voidRun: (id: string) => string | undefined
  deleteRun: (id: string) => void
}

const PayrollContext = createContext<PayrollStoreValue | null>(null)

function stamp(
  role: 'hr' | 'admin' | 'keuangan',
  name: string,
): ApprovalStamp {
  return {
    role,
    by: name,
    at: new Date().toISOString(),
  }
}

function advanceAfterStamp(
  run: PayrollRun,
  approvals: ApprovalStamp[],
): PayrollRun {
  const next: PayrollRun = { ...run, approvals }
  if (run.status === 'menunggu_hr' && hasApproval(approvals, 'hr')) {
    return { ...next, status: 'menunggu_admin' }
  }
  if (run.status === 'menunggu_admin' && hasApproval(approvals, 'admin')) {
    return { ...next, status: 'menunggu_keuangan' }
  }
  if (
    run.status === 'menunggu_keuangan' &&
    hasApproval(approvals, 'keuangan')
  ) {
    return { ...next, status: 'siap_cair' }
  }
  // Legacy parallel path
  if (run.status === 'menunggu_approve') {
    if (
      hasApproval(approvals, 'hr') &&
      hasApproval(approvals, 'admin') &&
      hasApproval(approvals, 'keuangan')
    ) {
      return { ...next, status: 'siap_cair' }
    }
    if (!hasApproval(approvals, 'hr')) return { ...next, status: 'menunggu_hr' }
    if (!hasApproval(approvals, 'admin')) {
      return { ...next, status: 'menunggu_admin' }
    }
    return { ...next, status: 'menunggu_keuangan' }
  }
  return next
}

function postPayrollJournal(
  postJournalEntry: ReturnType<typeof useFinanceStore>['postJournalEntry'],
  mapAccount: ReturnType<typeof useFinanceStore>['mapAccount'],
  input: {
    date: string
    memo: string
    sourceKey: string
    amount: number
    debitKey: AccountMapKey
    creditKey: AccountMapKey
  },
): string | undefined {
  const { amount, date, memo, sourceKey, debitKey, creditKey } = input
  if (!Number.isFinite(amount) || amount <= 0) return undefined
  return postJournalEntry({
    date,
    memo,
    sourceKey,
    sourceType: 'auto',
    manual: false,
    lines: [
      {
        accountId: mapAccount(debitKey),
        debit: amount,
        credit: 0,
        memo,
      },
      {
        accountId: mapAccount(creditKey),
        debit: 0,
        credit: amount,
        memo,
      },
    ],
  })
}

const PENDING_EDIT: PayrollStatus[] = [
  'menunggu_hr',
  'menunggu_admin',
  'menunggu_keuangan',
  'menunggu_approve',
  'siap_cair',
]

export function PayrollProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const { appendAudit } = useAuditStore()
  const { addCashEntry, postJournalEntry, reverseJournalEntry, mapAccount } =
    useFinanceStore()
  const [runs, setRuns] = useState<PayrollRun[]>(
    () => payrollRepository.load().runs,
  )

  useEffect(() => {
    payrollRepository.save({
      version: 1,
      runs,
      updatedAt: new Date().toISOString(),
    })
  }, [runs])

  useLiveReload(payrollRepository.subscribe, () => {
    setRuns(payrollRepository.load().runs)
  })

  const createRun = useCallback(
    (period: string, lines: PayrollLine[], note: string) => {
      const id = nextPayrollId(runs, period)
      const row: PayrollRun = {
        id,
        period,
        status: 'draft',
        createdAt: new Date().toISOString(),
        actor: user?.name ?? 'Sistem',
        lines,
        note,
        approvals: [],
      }
      setRuns((list) => [row, ...list])
      appendAudit({
        action: 'create',
        entity: 'expense',
        entityId: id,
        after: row,
        note: `Payroll ${period}`,
      })
      return id
    },
    [runs, user?.name, appendAudit],
  )

  const updateDraft = useCallback(
    (
      id: string,
      patch: { lines?: PayrollLine[]; note?: string; mutationNote?: string },
    ) => {
      setRuns((list) =>
        list.map((r) => {
          if (r.id !== id) return r
          if (r.status === 'posted' || r.status === 'void') return r

          const linesChanged =
            patch.lines !== undefined &&
            JSON.stringify(patch.lines) !== JSON.stringify(r.lines)

          if (linesChanged && PENDING_EDIT.includes(r.status)) {
            return {
              ...r,
              lines: patch.lines!,
              approvals: clearApprovals(),
              status: 'draft',
              ...(patch.note !== undefined ? { note: patch.note } : null),
              ...(patch.mutationNote !== undefined
                ? { mutationNote: patch.mutationNote }
                : null),
            }
          }

          if (r.status === 'draft') {
            return {
              ...r,
              ...(patch.lines ? { lines: patch.lines } : null),
              ...(patch.note !== undefined ? { note: patch.note } : null),
              ...(patch.mutationNote !== undefined
                ? { mutationNote: patch.mutationNote }
                : null),
            }
          }

          return {
            ...r,
            ...(patch.note !== undefined ? { note: patch.note } : null),
            ...(patch.mutationNote !== undefined
              ? { mutationNote: patch.mutationNote }
              : null),
          }
        }),
      )
    },
    [],
  )

  const submitForApproval = useCallback(
    (id: string): string | undefined => {
      if (user?.role !== 'hr' && user?.role !== 'admin') {
        return 'Hanya HR (atau admin override buat) yang mengajukan — idealnya HR.'
      }
      const current = runs.find((r) => r.id === id)
      if (!current || current.status !== 'draft') {
        return 'Hanya draft yang bisa diajukan'
      }
      setRuns((list) =>
        list.map((r) =>
          r.id === id
            ? {
                ...r,
                status: 'menunggu_hr',
                approvals: clearApprovals(),
                rejectReason: undefined,
              }
            : r,
        ),
      )
      appendAudit({
        action: 'submit',
        entity: 'expense',
        entityId: id,
        note: 'Gaji diajukan, menunggu HR',
      })
      return undefined
    },
    [runs, user, appendAudit],
  )

  const approveAsHr = useCallback(
    (id: string): string | undefined => {
      if (user?.role !== 'hr') return 'Hanya HR yang bisa menyetujui tahap ini'
      const current = runs.find((r) => r.id === id)
      if (!current || current.status !== 'menunggu_hr') {
        return 'Gaji ini tidak menunggu persetujuan HR'
      }
      if (hasApproval(current.approvals, 'hr')) {
        return 'Persetujuan HR sudah tercatat'
      }
      const next = advanceAfterStamp(
        current,
        upsertApproval(current.approvals, stamp('hr', user.name)),
      )
      setRuns((list) => list.map((r) => (r.id === id ? next : r)))
      appendAudit({
        action: 'approve',
        entity: 'expense',
        entityId: id,
        note: 'Persetujuan gaji (HR)',
      })
      return undefined
    },
    [runs, user, appendAudit],
  )

  const approveAsAdmin = useCallback(
    (id: string): string | undefined => {
      if (user?.role !== 'admin') return 'Hanya admin yang bisa menyetujui tahap ini'
      const current = runs.find((r) => r.id === id)
      if (!current || current.status !== 'menunggu_admin') {
        return 'Gaji ini tidak menunggu persetujuan admin'
      }
      if (hasApproval(current.approvals, 'admin')) {
        return 'Persetujuan admin sudah tercatat'
      }
      const next = advanceAfterStamp(
        current,
        upsertApproval(current.approvals, stamp('admin', user.name)),
      )
      setRuns((list) => list.map((r) => (r.id === id ? next : r)))
      appendAudit({
        action: 'approve',
        entity: 'expense',
        entityId: id,
        note: 'Persetujuan gaji (admin)',
      })
      return undefined
    },
    [runs, user, appendAudit],
  )

  const approveAsKeuangan = useCallback(
    (id: string): string | undefined => {
      if (user?.role !== 'keuangan') {
        return 'Hanya keuangan yang bisa menyetujui tahap ini'
      }
      const current = runs.find((r) => r.id === id)
      if (!current || current.status !== 'menunggu_keuangan') {
        return 'Gaji ini tidak menunggu persetujuan keuangan'
      }
      if (hasApproval(current.approvals, 'keuangan')) {
        return 'Persetujuan keuangan sudah tercatat'
      }
      const next = advanceAfterStamp(
        current,
        upsertApproval(current.approvals, stamp('keuangan', user.name)),
      )
      setRuns((list) => list.map((r) => (r.id === id ? next : r)))
      appendAudit({
        action: 'approve',
        entity: 'expense',
        entityId: id,
        note: 'Persetujuan gaji (keuangan)',
      })
      return undefined
    },
    [runs, user, appendAudit],
  )

  const rejectRun = useCallback(
    (id: string, reason: string): string | undefined => {
      const role = user?.role
      if (role !== 'admin' && role !== 'keuangan' && role !== 'hr') {
        return 'Hanya HR, admin, atau keuangan yang dapat menolak gaji'
      }
      const trimmed = reason.trim()
      if (!trimmed) return 'Alasan penolakan wajib diisi.'
      const current = runs.find((r) => r.id === id)
      if (
        !current ||
        (!isPayrollPending(current.status) && current.status !== 'siap_cair')
      ) {
        return 'Gaji ini tidak menunggu persetujuan'
      }
      setRuns((list) =>
        list.map((r) =>
          r.id === id
            ? {
                ...r,
                status: 'draft',
                approvals: clearApprovals(),
                rejectReason: trimmed,
              }
            : r,
        ),
      )
      appendAudit({
        action: 'reject',
        entity: 'expense',
        entityId: id,
        note: `Tolak gaji: ${trimmed}`,
      })
      return undefined
    },
    [runs, user, appendAudit],
  )

  const postRun = useCallback(
    (id: string, proof: ProofAttachment | string): DualTrackResult => {
      const role = user?.role
      if (role !== 'keuangan' && role !== 'admin') {
        return {
          ok: false,
          error: 'Hanya keuangan atau admin yang bisa mencairkan gaji',
        }
      }
      const current = runs.find((r) => r.id === id)
      if (!current || current.status !== 'siap_cair') {
        return { ok: false, error: 'Gaji harus siap cair sebelum dicairkan' }
      }
      if (!hasProof(proof)) {
        return { ok: false, error: 'Lampirkan bukti transfer sebelum cair' }
      }
      const locked = assertPeriodOpen(todayIsoDate())
      if (locked) return { ok: false, error: locked }
      const total = runTotal(current)
      const cashErr = addCashEntry({
        direction: 'out',
        category: 'Gaji',
        description: `Gaji ${current.period} · ${current.id}${
          current.mutationNote ? ` · ${current.mutationNote}` : ''
        }`,
        amount: total,
      })
      if (cashErr) return { ok: false, error: cashErr }
      setRuns((list) =>
        list.map((r) =>
          r.id === id
            ? {
                ...r,
                status: 'posted',
                postedAt: new Date().toISOString(),
                transferProof: proof,
              }
            : r,
        ),
      )
      const journalError = postPayrollJournal(postJournalEntry, mapAccount, {
        date: todayIsoDate(),
        memo: `Gaji ${current.period} · ${current.id}`,
        sourceKey: `payrun:${id}:post`,
        amount: total,
        debitKey: 'payroll',
        creditKey: 'cash',
      })
      appendAudit({
        action: 'post',
        entity: 'expense',
        entityId: id,
        note: `Cair gaji ${total}`,
      })
      return journalError ? { ok: true, journalError } : { ok: true }
    },
    [runs, user?.role, addCashEntry, postJournalEntry, mapAccount, appendAudit],
  )

  const voidRun = useCallback(
    (id: string): string | undefined => {
      const role = user?.role
      if (role !== 'keuangan' && role !== 'admin') {
        return 'Hanya keuangan atau admin yang bisa membatalkan gaji'
      }
      const current = runs.find((r) => r.id === id)
      if (!current || current.status === 'void') return undefined
      const locked = assertPeriodOpen(todayIsoDate())
      if (locked) return locked
      if (current.status === 'posted') {
        const cashErr = addCashEntry({
          direction: 'in',
          category: 'Gaji',
          description: `Batal gaji ${current.period} · ${current.id}`,
          amount: runTotal(current),
        })
        if (cashErr) return cashErr
        const revErr = reverseJournalEntry({ sourceKey: `payrun:${id}:post` })
        if (revErr) return revErr
      }
      setRuns((list) =>
        list.map((r) =>
          r.id === id
            ? { ...r, status: 'void', voidedAt: new Date().toISOString() }
            : r,
        ),
      )
      appendAudit({
        action: 'void',
        entity: 'expense',
        entityId: id,
        note: 'Batal gaji',
      })
      return undefined
    },
    [runs, user?.role, addCashEntry, reverseJournalEntry, appendAudit],
  )

  const deleteRun = useCallback(
    (id: string) => {
      setRuns((list) => {
        const target = list.find((r) => r.id === id)
        if (!target || target.status !== 'draft') return list
        appendAudit({
          action: 'delete',
          entity: 'expense',
          entityId: id,
          before: target,
        })
        return list.filter((r) => r.id !== id)
      })
    },
    [appendAudit],
  )

  const value = useMemo(
    () => ({
      runs,
      createRun,
      updateDraft,
      submitForApproval,
      approveAsHr,
      approveAsAdmin,
      approveAsKeuangan,
      rejectRun,
      postRun,
      voidRun,
      deleteRun,
    }),
    [
      runs,
      createRun,
      updateDraft,
      submitForApproval,
      approveAsHr,
      approveAsAdmin,
      approveAsKeuangan,
      rejectRun,
      postRun,
      voidRun,
      deleteRun,
    ],
  )

  return (
    <PayrollContext.Provider value={value}>{children}</PayrollContext.Provider>
  )
}

export function usePayrollStore(): PayrollStoreValue {
  const ctx = useContext(PayrollContext)
  if (!ctx) throw new Error('usePayrollStore harus di dalam PayrollProvider')
  return ctx
}
