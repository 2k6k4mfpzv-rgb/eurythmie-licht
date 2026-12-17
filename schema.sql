-- Licht · Copyright (c) 2026 Paul Andresen (https://github.com/2k6k4mfpzv-rgb) · MIT-Lizenz, siehe LICENSE
-- Bauplan der Datenbank für den Sync (Supabase-Projekt „Eurythmie Licht“)
-- Eine Zeile pro Projekt-Code. Direkter Zugriff ist gesperrt (RLS ohne Regeln),
-- die App spricht nur über die Funktionen unten, und die verlangen den Code.

create table if not exists public.licht_projekte (
  code        text primary key,
  version     integer not null default 0,
  state       jsonb not null default '{}'::jsonb,
  pdf_name    text,
  pdf_hash    text,
  pdf_b64     text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.licht_projekte enable row level security;

-- Neues Projekt mit Code anlegen (false, wenn es den Code schon gibt)
create or replace function public.licht_create(p_code text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_code is null or p_code !~ '^[A-Z0-9]{4}-[A-Z0-9]{4}$' then
    raise exception 'ungueltiger Code';
  end if;
  insert into public.licht_projekte (code) values (p_code);
  return true;
exception when unique_violation then
  return false;
end $$;

-- Stand holen (ohne Skript, das kommt extra)
create or replace function public.licht_get(p_code text)
returns json language sql security definer set search_path = '' stable as $$
  select json_build_object('version', version, 'state', state, 'pdf_hash', pdf_hash, 'pdf_name', pdf_name)
  from public.licht_projekte where code = p_code;
$$;

-- Stand schreiben, nur wenn niemand dazwischen geschrieben hat (sonst null → App holt neu)
create or replace function public.licht_put_state(p_code text, p_state jsonb, p_version integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare v integer;
begin
  update public.licht_projekte
     set state = p_state, version = version + 1, updated_at = now()
   where code = p_code and version = p_version
  returning version into v;
  return v;
end $$;

create or replace function public.licht_get_pdf(p_code text)
returns text language sql security definer set search_path = '' stable as $$
  select pdf_b64 from public.licht_projekte where code = p_code;
$$;

create or replace function public.licht_put_pdf(p_code text, p_name text, p_hash text, p_b64 text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.licht_projekte
     set pdf_name = p_name, pdf_hash = p_hash, pdf_b64 = p_b64, updated_at = now()
   where code = p_code;
  return found;
end $$;

revoke all on function public.licht_create(text), public.licht_get(text), public.licht_put_state(text, jsonb, integer),
  public.licht_get_pdf(text), public.licht_put_pdf(text, text, text, text) from public;
grant execute on function public.licht_create(text), public.licht_get(text), public.licht_put_state(text, jsonb, integer),
  public.licht_get_pdf(text), public.licht_put_pdf(text, text, text, text) to anon, authenticated;

-- Verlauf als zusätzliche Sicherung (seit 28.11.2026):
-- Vor jeder Änderung wird der alte Stand gemerkt, höchstens alle 10 Minuten einer,
-- die letzten 300 pro Code bleiben. Nicht über die App erreichbar, nur zum Wiederherstellen.
create table if not exists public.licht_verlauf (
  id         bigint generated always as identity primary key,
  code       text not null,
  state      jsonb not null,
  version    integer,
  created_at timestamptz not null default now()
);
create index if not exists licht_verlauf_code_idx on public.licht_verlauf (code, created_at desc);
alter table public.licht_verlauf enable row level security;

create or replace function public.licht_verlauf_merken()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.state is distinct from new.state and old.state <> '{}'::jsonb and not exists (
    select 1 from public.licht_verlauf
     where code = old.code and created_at > now() - interval '10 minutes'
  ) then
    insert into public.licht_verlauf (code, state, version) values (old.code, old.state, old.version);
    delete from public.licht_verlauf
     where code = old.code and id not in (
       select id from public.licht_verlauf where code = old.code order by created_at desc limit 300);
  end if;
  return new;
end $$;
revoke all on function public.licht_verlauf_merken() from public, anon, authenticated;

drop trigger if exists licht_verlauf_trigger on public.licht_projekte;
create trigger licht_verlauf_trigger before update on public.licht_projekte
  for each row execute function public.licht_verlauf_merken();
