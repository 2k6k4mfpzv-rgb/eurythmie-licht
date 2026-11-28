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
