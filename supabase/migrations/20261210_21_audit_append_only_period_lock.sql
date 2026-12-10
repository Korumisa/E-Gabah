-- 20261210_21: tamper-proof audit trail + period lock that cannot be bypassed.
--
-- 1. audit_logs is append-only:
--    - every active user may INSERT (all roles produce audit entries);
--    - nobody may UPDATE or DELETE (no policy + trigger guard);
--    - actor / actor_id / at are stamped by the server from auth.uid(),
--      so the client can no longer write someone else's name.
-- 2. Period lock covers every change, not only INSERT / date edits:
--    - cash_entries, expenses, gl_journals: rows dated inside an active lock
--      cannot be inserted, deleted, moved, or have their amounts/content edited;
--    - gl_journal_lines follow their journal's date;
--    - still allowed on locked rows, matching the app's own rules:
--        gl_journals  reversed_by_id / voided_at (reversal posted today),
--        expenses     status (posting/unposting books cash + journal today),
--        all          receipt_name (attach a missing receipt).
-- Idempotent.

-- ========== 1. Audit log: append-only ==========

alter table public.audit_logs
  add column if not exists actor_id uuid;

create or replace function public.auth_is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active = true
  );
$$;

revoke all on function public.auth_is_active_user() from public;
grant execute on function public.auth_is_active_user() to authenticated;

drop policy if exists audit_logs_insert on public.audit_logs;
drop policy if exists audit_logs_update on public.audit_logs;
drop policy if exists audit_logs_delete on public.audit_logs;

create policy audit_logs_insert on public.audit_logs
  for insert to authenticated
  with check (public.auth_is_active_user());

create or replace function public.stamp_audit_log()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
begin
  -- Requests from the app always carry a user; SQL editor / service jobs do not.
  if v_uid is not null then
    select nullif(trim(p.name), '') into v_name
    from public.profiles p
    where p.id = v_uid;
    new.actor_id := v_uid;
    new.actor := coalesce(v_name, 'Pengguna');
  end if;
  new.at := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.forbid_audit_log_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Deliberate maintenance only (e.g. retention), from the SQL editor:
  --   set local app.allow_audit_maintenance = 'on';
  if coalesce(current_setting('app.allow_audit_maintenance', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  raise exception 'Audit log tidak boleh diubah atau dihapus.'
    using errcode = '42501';
end;
$$;

drop trigger if exists trg_audit_logs_stamp on public.audit_logs;
create trigger trg_audit_logs_stamp
  before insert on public.audit_logs
  for each row
  execute function public.stamp_audit_log();

drop trigger if exists trg_audit_logs_immutable on public.audit_logs;
create trigger trg_audit_logs_immutable
  before update or delete on public.audit_logs
  for each row
  execute function public.forbid_audit_log_change();

-- ========== 2. Period lock on every mutation ==========

create or replace function public.is_date_locked(p_date text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('app.allow_period_unlock', true), '') = 'on' then
    return false;
  end if;
  if p_date is null or length(trim(p_date)) = 0 then
    return false;
  end if;
  return exists (
    select 1
    from public.period_locks pl
    where pl.active = true
      and pl.start_date <= p_date
      and pl.end_date >= p_date
  );
end;
$$;

create or replace function public.enforce_locked_period_rows()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_date text;
  v_new_date text;
  v_old_locked boolean := false;
  v_new_locked boolean := false;
  v_allowed text[];
begin
  if tg_table_name = 'gl_journal_lines' then
    if tg_op in ('UPDATE', 'DELETE') then
      select j.date into v_old_date from public.gl_journals j where j.id = old.journal_id;
    end if;
    if tg_op in ('INSERT', 'UPDATE') then
      select j.date into v_new_date from public.gl_journals j where j.id = new.journal_id;
    end if;
    if public.is_date_locked(v_old_date) or public.is_date_locked(v_new_date) then
      raise exception 'Periode terkunci: baris jurnal bertanggal % tidak boleh diubah atau dihapus.',
        coalesce(v_old_date, v_new_date)
        using errcode = '42501';
    end if;
    return coalesce(new, old);
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    v_old_date := old.date;
    v_old_locked := public.is_date_locked(v_old_date);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new_date := new.date;
    v_new_locked := public.is_date_locked(v_new_date);
  end if;

  if tg_op = 'INSERT' then
    if v_new_locked then
      raise exception 'Periode terkunci: tanggal % berada di periode yang dikunci.', v_new_date
        using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if v_old_locked then
      raise exception 'Periode terkunci: data bertanggal % tidak boleh dihapus.', v_old_date
        using errcode = '42501';
    end if;
    return old;
  end if;

  -- UPDATE
  if v_new_locked and new.date is distinct from old.date then
    raise exception 'Periode terkunci: tidak boleh memindahkan data ke tanggal %.', v_new_date
      using errcode = '42501';
  end if;

  if v_old_locked then
    v_allowed := case tg_table_name
      when 'gl_journals' then array['reversed_by_id', 'voided_at', 'receipt_name', 'updated_at']
      when 'expenses' then array['status', 'receipt_name', 'updated_at']
      else array['receipt_name', 'updated_at']
    end;
    if (to_jsonb(old) - v_allowed) is distinct from (to_jsonb(new) - v_allowed) then
      raise exception 'Periode terkunci: data bertanggal % tidak boleh diubah.', v_old_date
        using errcode = '42501';
    end if;
    -- A reversal mark may be set once, never removed or swapped.
    -- (Nested IF + jsonb: other tables have no reversed_by_id column.)
    if tg_table_name = 'gl_journals' then
      if (to_jsonb(old) ->> 'reversed_by_id') is not null
         and (to_jsonb(new) ->> 'reversed_by_id')
           is distinct from (to_jsonb(old) ->> 'reversed_by_id') then
        raise exception 'Periode terkunci: pembalikan jurnal tidak boleh dibatalkan.'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

-- Replace the INSERT/date-only triggers from 20261105_14.
drop trigger if exists trg_cash_entries_period_lock on public.cash_entries;
drop trigger if exists trg_expenses_period_lock on public.expenses;
drop trigger if exists trg_gl_journals_period_lock on public.gl_journals;
drop trigger if exists trg_gl_journal_lines_period_lock on public.gl_journal_lines;

create trigger trg_cash_entries_period_lock
  before insert or update or delete on public.cash_entries
  for each row execute function public.enforce_locked_period_rows();

create trigger trg_expenses_period_lock
  before insert or update or delete on public.expenses
  for each row execute function public.enforce_locked_period_rows();

create trigger trg_gl_journals_period_lock
  before insert or update or delete on public.gl_journals
  for each row execute function public.enforce_locked_period_rows();

create trigger trg_gl_journal_lines_period_lock
  before insert or update or delete on public.gl_journal_lines
  for each row execute function public.enforce_locked_period_rows();
