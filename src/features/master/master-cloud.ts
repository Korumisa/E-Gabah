import { getSupabase } from '@/lib/supabase-client'
import type { MasterUser } from '@/features/master/master-data'
import type { MasterSnapshot } from '@/features/master/master-storage'
import {
  authUserFromProfile,
  partnerFromRow,
  partnerToRow,
  productFromRow,
  productToRow,
  userFromProfile,
  type PartnerRow,
  type ProductRow,
  type ProfileRow,
} from '@/features/master/master-db-map'
import {
  ConflictError,
  diffSave,
  fetchAllRows,
  indexRows,
  type Row,
} from '@/lib/diff-save'

export { authUserFromProfile }

export function mapSupabaseError(err: unknown): string {
  const msg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message: unknown }).message)
      : String(err)
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code: unknown }).code)
      : ''
  // Messages raised by our own triggers are already written for users.
  if (/^(Periode terkunci|Audit log tidak boleh)/.test(msg)) return msg
  if (code === '42501' || /permission|row-level security/i.test(msg)) {
    return 'Akun ini tidak berhak mengubah data tersebut.'
  }
  if (
    code === '23505' ||
    /duplicate key|unique constraint|affect row a second time/i.test(msg)
  ) {
    console.error(msg)
    return 'Data bentrok (duplikat). Muat ulang halaman lalu coba lagi.'
  }
  if (
    /VITE_|dikonfigurasi|PGRST|JWT|relation |column |Failed to fetch|schema cache/i.test(
      msg,
    )
  ) {
    console.error(msg)
    return 'Layanan sedang tidak tersedia. Coba lagi nanti.'
  }
  if (/invalid login|invalid credentials|email not confirmed/i.test(msg)) {
    return 'Email atau kata sandi salah.'
  }
  if (!msg) return 'Tidak bisa menyelesaikan permintaan. Coba lagi.'
  if (/^[A-Za-z0-9_ .:/-]+$/.test(msg)) {
    console.error(msg)
    return 'Tidak bisa menyelesaikan permintaan. Coba lagi.'
  }
  return msg
}

export async function loadProfileByUserId(userId: string): Promise<ProfileRow> {
  const sb = getSupabase()
  if (!sb) throw new Error('Supabase belum dikonfigurasi.')
  const { data, error } = await sb
    .from('profiles')
    .select('id, email, name, role, title, phone, branch, department, active')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('Profil pengguna tidak ditemukan.')
  return data as ProfileRow
}

/** Server rows last seen, by id — saves are diffed against these. */
const partnerBase = new Map<string, Row>()
const productBase = new Map<string, Row>()

function resetBase(target: Map<string, Row>, rows: Row[]) {
  target.clear()
  for (const [id, row] of indexRows(rows)) target.set(id, row)
}

export async function loadMasterCloud(): Promise<MasterSnapshot> {
  const [partnerData, productData, profileData] = await Promise.all([
    fetchAllRows('partners'),
    fetchAllRows('products'),
    fetchAllRows(
      'profiles',
      'id, email, name, role, title, phone, branch, department, active',
    ),
  ])
  resetBase(partnerBase, partnerData)
  resetBase(productBase, productData)

  const partners = (partnerData as unknown as PartnerRow[]).map(partnerFromRow)
  const products = (productData as unknown as ProductRow[]).map(productFromRow)
  const users = (profileData as unknown as ProfileRow[]).map(userFromProfile)

  return {
    version: 1,
    suppliers: partners.filter((p) => p.kind === 'supplier'),
    customers: partners.filter((p) => p.kind === 'customer'),
    products,
    users,
    updatedAt: new Date().toISOString(),
  }
}

/**
 * Diff save: only rows this user added/changed/removed are written, so
 * concurrent edits by other admins are not overwritten or deleted.
 */
export async function saveMasterCloud(snap: MasterSnapshot): Promise<void> {
  const partnerRows = [...snap.suppliers, ...snap.customers].map(
    partnerToRow,
  ) as unknown as Row[]
  const productRows = snap.products.map(productToRow) as unknown as Row[]

  const p = await diffSave('partners', partnerRows, partnerBase)
  const pr = await diffSave('products', productRows, productBase)
  const conflicts = [...p.conflicts, ...pr.conflicts]
  if (conflicts.length) throw new ConflictError('master', conflicts)
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function createBranchUser(input: {
  email: string
  password: string
  name: string
  role: MasterUser['role']
  title: string
  phone: string
  branch: string
  department: string
}): Promise<string> {
  const sb = getSupabase()
  if (!sb) throw new Error('Supabase belum dikonfigurasi.')
  const { data, error } = await sb.rpc('admin_create_branch_user', {
    p_email: input.email,
    p_password: input.password,
    p_name: input.name,
    p_role: input.role,
    p_title: input.title,
    p_phone: input.phone,
    p_branch: input.branch,
    p_department: input.department,
  })
  if (error) throw error
  if (typeof data !== 'string' || !data) {
    throw new Error('Akun tidak terbentuk.')
  }
  return data
}

export async function updateProfileUser(user: MasterUser): Promise<void> {
  const sb = getSupabase()
  if (!sb) throw new Error('Supabase belum dikonfigurasi.')
  if (!UUID_RE.test(user.id)) {
    throw new Error(
      'Pengguna baru harus dibuat di Supabase Auth terlebih dahulu.',
    )
  }
  const { error } = await sb
    .from('profiles')
    .update({
      name: user.name,
      email: user.email.trim().toLowerCase(),
      role: user.role,
      title: user.title,
      phone: user.phone,
      branch: user.branch,
      department: user.department,
      active: user.active,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)
  if (error) throw error
}
