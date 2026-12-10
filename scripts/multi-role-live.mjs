/**
 * Multi-role live update check (local demo mode, no Supabase needed).
 *
 * Each role logs in in its own tab ("Ingat sesi" off → per-tab session),
 * one role changes data through the UI, and another role's already-open tab
 * must show the change WITHOUT reloading.
 *
 *   npm run dev -- --port 5180 --host 127.0.0.1
 *   node scripts/multi-role-live.mjs
 */
import { chromium } from 'playwright'

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:5180'
const WAIT_LIVE_MS = 4000
const stamp = Date.now().toString(36).slice(-5).toUpperCase()

const browser = await chromium.launch({ headless: true })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
const pageErrors = []
ctx.on('page', (p) => p.on('pageerror', (e) => pageErrors.push(e.message)))

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

async function loginTab(email) {
  const page = await ctx.newPage()
  await page.goto(`${BASE}/login`)
  await page.locator('input[type="email"]').fill(email)
  await page.locator('input[type="password"]').fill('demo123')
  const sw = page.getByRole('switch', { name: /Ingat sesi/ })
  if ((await sw.getAttribute('aria-checked')) === 'true') await sw.click()
  await page.getByRole('button', { name: /^Masuk$/ }).click()
  await page.waitForURL((u) => !u.pathname.includes('/login'))
  return page
}

async function go(page, path) {
  await page.goto(`${BASE}${path}`)
  await page.waitForTimeout(900)
}

const mainText = (page) => page.locator('main').innerText()

/** Poll the observer tab (no reload) until `pred(text)` holds. */
async function seesLive(page, pred) {
  const until = Date.now() + WAIT_LIVE_MS
  while (Date.now() < until) {
    if (pred(await mainText(page))) return true
    await page.waitForTimeout(200)
  }
  return false
}

async function pickOption(page, triggerText, optionIndex = 0) {
  await page.locator('button', { hasText: triggerText }).first().click()
  await page.waitForTimeout(250)
  await page.getByRole('option').nth(optionIndex).click()
}

const topDoc = async (page, re) => ((await mainText(page)).match(re) || [])[0]
const idsIn = async (page, re) => new Set((await mainText(page)).match(new RegExp(re, 'g')) || [])
/** Id that appears in `page` now but not in `before`. */
async function newId(page, re, before) {
  for (const id of await idsIn(page, re)) if (!before.has(id)) return id
  return undefined
}
// 1x1 PNG as a stand-in for a proof photo
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

const beli = await loginTab('beli@egabah.local')
const kas = await loginTab('kas@egabah.local')
const jual = await loginTab('jual@egabah.local')
const admin = await loginTab('admin@egabah.local')
const gudang = await loginTab('gudang@egabah.local')
const produksi = await loginTab('produksi@egabah.local')
const hr = await loginTab('hr@egabah.local')

// 1. Pembelian → Keuangan (+ concurrent create must not collide/overwrite)
{
  await go(kas, '/app/pembelian')
  await go(beli, '/app/pembelian')
  await beli.getByRole('button', { name: '+ Catat pembelian' }).first().click()
  await pickOption(beli, 'Pilih pemasok gabah', 0)
  await beli.getByLabel(/Jumlah karung/).fill('70')
  await beli.getByLabel(/Taksiran berat/).fill('3500')
  await beli.getByRole('button', { name: 'Simpan catatan pembelian' }).click()
  await beli.waitForTimeout(800)
  const pbBeli = await topDoc(beli, /PB-\d{4}-\d{4}/)
  check('pembelian: keuangan melihat PO baru tanpa reload', await seesLive(kas, (t) => t.includes(pbBeli)), pbBeli)

  await kas.getByRole('button', { name: '+ Catat pembelian' }).first().click()
  await pickOption(kas, 'Pilih pemasok gabah', 1)
  await kas.getByLabel(/Jumlah karung/).fill('10')
  await kas.getByLabel(/Taksiran berat/).fill('500')
  await kas.getByRole('button', { name: 'Simpan catatan pembelian' }).click()
  await kas.waitForTimeout(800)
  const pbKas = await topDoc(kas, /PB-\d{4}-\d{4}/)
  check('pembelian: dua role membuat PO → nomor berbeda', pbKas && pbKas !== pbBeli, `${pbBeli} vs ${pbKas}`)
  check(
    'pembelian: PO kedua role tetap ada',
    await seesLive(beli, (t) => t.includes(pbBeli) && t.includes(pbKas)),
  )
}

// 2. Penjualan → Admin
{
  await go(admin, '/app/penjualan')
  await go(jual, '/app/penjualan')
  await jual.getByRole('button', { name: '+ Buat order' }).first().click()
  await pickOption(jual, 'Pilih pelanggan', 0)
  await jual.getByLabel(/Jumlah \(sak\)/).fill('4')
  await jual.getByRole('button', { name: 'Simpan order' }).click()
  await jual.waitForTimeout(800)
  const so = await topDoc(jual, /\b[A-Z]{2,3}-\d{4}-\d{3,4}\b/)
  check('penjualan: admin melihat order baru tanpa reload', !!so && (await seesLive(admin, (t) => t.includes(so))), so)
}

// 3. Master mitra (admin) → form pembelian (beli) dropdown
{
  await go(beli, '/app/pembelian')
  await go(admin, '/app/master-data')
  const nama = `Mitra Live ${stamp}`
  await admin.getByRole('button', { name: '+ Mitra' }).first().click()
  await admin.getByLabel(/Nama tampilan/).fill(nama)
  const save = admin.getByRole('button', { name: /^Simpan/ }).last()
  await save.click()
  await admin.waitForTimeout(800)
  await beli.waitForTimeout(800)
  await beli.getByRole('button', { name: '+ Catat pembelian' }).first().click()
  await beli.locator('button', { hasText: 'Pilih pemasok gabah' }).first().click()
  await beli.waitForTimeout(300)
  const opts = await beli.getByRole('option').allInnerTexts()
  check('master: pemasok baru muncul di form pembelian tanpa reload', opts.some((o) => o.includes(nama)), nama)
  await beli.keyboard.press('Escape')
  await beli.keyboard.press('Escape')
}

// 4. Koreksi stok (gudang) → saldo di tab admin
{
  await go(admin, '/app/persediaan')
  await go(gudang, '/app/persediaan/koreksi')
  const saldo = String(10000 + Math.floor(Math.random() * 900))
  await gudang.getByRole('button', { name: '+ Catat koreksi' }).first().click()
  await gudang.getByLabel(/Saldo baru/).fill(saldo)
  await gudang.getByLabel(/Alasan koreksi/).fill(`Uji live ${stamp}`)
  await gudang.getByRole('button', { name: 'Simpan koreksi' }).click()
  await gudang.waitForTimeout(800)
  const formatted = Number(saldo).toLocaleString('id-ID')
  check(
    'persediaan: admin melihat saldo hasil koreksi tanpa reload',
    await seesLive(admin, (t) => t.includes(formatted) || t.includes(saldo)),
    `${formatted} kg`,
  )
}

// 5. Batch produksi (produksi) → admin
{
  await go(admin, '/app/produksi')
  await go(produksi, '/app/produksi')
  const before = await idsIn(produksi, /BAT-\d{6}-\d{3}/)
  await produksi.getByRole('button', { name: '+ Batch' }).first().click()
  await produksi.getByLabel(/Qty input/).fill('1234')
  await produksi.getByLabel(/^Qty$/).first().fill('800') // rencana output beras
  await produksi.getByRole('button', { name: 'Simpan draft' }).click()
  await produksi.waitForTimeout(800)
  const bat = await newId(produksi, /BAT-\d{6}-\d{3}/, before)
  check('produksi: admin melihat batch baru tanpa reload', !!bat && (await seesLive(admin, (t) => t.includes(bat))), bat)
}

// 6. Cuti: karyawan ajukan → HR lihat; HR setujui → karyawan lihat
{
  await go(hr, '/hr/persetujuan')
  await go(beli, '/absensi/cuti')
  const alasan = `Cuti uji ${stamp}`
  await beli.getByRole('button', { name: '+ Ajukan' }).first().click()
  await beli.getByLabel(/Alasan/).fill(alasan)
  await beli
    .locator('input[type="file"]')
    .last()
    .setInputFiles({ name: 'bukti.png', mimeType: 'image/png', buffer: PNG })
  await beli.waitForTimeout(500)
  await beli.getByRole('button', { name: 'Kirim pengajuan' }).click()
  await beli.waitForTimeout(800)
  check('cuti: pengajuan tersimpan di tab karyawan', (await mainText(beli)).includes(alasan) || !(await beli.getByRole('button', { name: 'Kirim pengajuan' }).count()))
  check('cuti: HR melihat pengajuan baru tanpa reload', await seesLive(hr, (t) => t.includes(alasan)), alasan)

  const row = hr.locator('tr', { hasText: alasan })
  const approve = row.getByRole('button', { name: /Setuju/ })
  if (await approve.count()) {
    await approve.first().click()
    await hr.waitForTimeout(400)
    const dlg = hr.getByRole('dialog')
    if (await dlg.count()) {
      const note = dlg.locator('textarea, input[type="text"]')
      if (await note.count()) await note.first().fill('OK uji')
      await dlg.getByRole('button', { name: /Setuju|Ya|Simpan|Konfirmasi/ }).last().click()
    }
    await hr.waitForTimeout(800)
    check(
      'cuti: karyawan melihat status disetujui tanpa reload',
      await seesLive(beli, (t) => /Disetujui/i.test(t.split(alasan)[0] + (t.split(alasan)[1] ?? '').slice(0, 200)) || /Disetujui/.test(t)),
    )
  } else {
    check('cuti: tombol setuju ditemukan di tab HR', false, (await row.count()) ? 'baris ada, tombol tidak' : 'baris tidak ada')
  }
}

console.log(`\n${results.filter((r) => r.ok).length} PASS, ${results.filter((r) => !r.ok).length} FAIL`)
if (pageErrors.length) console.log('PAGE ERRORS:\n' + [...new Set(pageErrors)].join('\n'))
await browser.close()
process.exit(results.every((r) => r.ok) && !pageErrors.length ? 0 : 1)
