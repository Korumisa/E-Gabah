-- 20261210_20: Realtime for live multi-role sync.
-- The client (src/lib/live-sync.ts) listens to postgres_changes on these
-- tables and re-fetches what changed, so an edit by one role shows up for the
-- others without reloading the page. Realtime still applies each table's
-- SELECT RLS policy: users only receive events for rows they may read.
-- Idempotent: safe to run more than once.

do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  foreach t in array array[
    -- ops (relational cache)
    'purchases', 'purchase_payments', 'purchase_returns', 'purchase_return_lines', 'lot_qc',
    'sale_orders', 'sale_order_payments', 'sale_returns', 'sale_return_lines',
    'production_batches', 'batch_outputs', 'pack_runs', 'pack_run_lines', 'lot_costs',
    'cash_entries', 'payables', 'receivables', 'expenses',
    'period_locks', 'period_unlock_requests',
    'bank_sessions', 'bank_lines',
    'tax_settings', 'tax_docs', 'tax_invoices',
    'gl_accounts', 'gl_account_map', 'gl_journals', 'gl_journal_lines', 'gl_failed_posts',
    'payroll_runs', 'payroll_lines',
    'audit_logs',
    -- loaded directly by their stores
    'partners', 'products', 'profiles',
    'stock_balances', 'stock_movements', 'stock_corrections',
    'attendance_records', 'leave_requests',
    'app_settings'
  ]
  loop
    if exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t and c.relkind = 'r'
    ) and not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
