export type AuditAction =
  | 'create'
  | 'update'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'start'
  | 'post'
  | 'return'
  | 'void'
  | 'delete'

export type AuditEntity =
  | 'batch'
  | 'purchase'
  | 'sale'
  | 'stock_correction'
  | 'expense'
  | 'partner'
  | 'product'
  | 'user'
  | 'attendance'
  | 'leave'

export type AuditLog = {
  id: string
  at: string
  actor: string
  action: AuditAction
  entity: AuditEntity
  entityId: string
  before?: unknown
  after?: unknown
  note?: string
}

/**
 * Unique without coordination: every role writes audit entries at the same
 * time, so a "max + 1" counter would collide between users.
 */
export function nextAuditId(): string {
  const time = Date.now().toString(36).toUpperCase()
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0')
  return `AUD-${time}-${rand}`
}
