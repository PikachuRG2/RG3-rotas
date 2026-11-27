-- Banco do app Rota Moto.
-- O app usa login (Supabase Auth): cada pessoa so acessa as proprias linhas.
-- As politicas de RLS comparam auth.uid() com a coluna user_id, e o papel
-- publico (anon) nao recebe nenhum acesso. Sem login nao se le nem se escreve.

create table if not exists public.clients (
  id text primary key,
  user_id uuid not null default auth.uid(),
  name text not null,
  street text not null default '',
  address text not null default '',
  lat double precision not null,
  lng double precision not null,
  created_at timestamptz not null default now()
);

create table if not exists public.routes (
  id text primary key,
  user_id uuid not null default auth.uid(),
  name text not null,
  stops jsonb not null default '[]'::jsonb,
  raw_path jsonb not null default '[]'::jsonb,
  snapped_path jsonb not null default '[]'::jsonb,
  distance_m double precision not null default 0,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.clients enable row level security;
alter table public.routes enable row level security;

-- Nada para o publico (anon); apenas usuarios logados.
revoke all on public.clients from anon;
revoke all on public.routes from anon;
grant select, insert, update, delete on public.clients to authenticated;
grant select, insert, update, delete on public.routes to authenticated;

drop policy if exists "clients read" on public.clients;
drop policy if exists "clients insert" on public.clients;
drop policy if exists "clients update" on public.clients;
drop policy if exists "clients delete" on public.clients;
create policy "clients read" on public.clients for select to authenticated using (auth.uid() = user_id);
create policy "clients insert" on public.clients for insert to authenticated with check (auth.uid() = user_id);
create policy "clients update" on public.clients for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "clients delete" on public.clients for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "routes read" on public.routes;
drop policy if exists "routes insert" on public.routes;
drop policy if exists "routes update" on public.routes;
drop policy if exists "routes delete" on public.routes;
create policy "routes read" on public.routes for select to authenticated using (auth.uid() = user_id);
create policy "routes insert" on public.routes for insert to authenticated with check (auth.uid() = user_id);
create policy "routes update" on public.routes for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "routes delete" on public.routes for delete to authenticated using (auth.uid() = user_id);

create index if not exists clients_user_idx on public.clients(user_id);
create index if not exists routes_user_idx on public.routes(user_id);
