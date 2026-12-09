-- Apenas o administrador pode apagar endereços (clientes).
-- Cria o papel de admin e libera o "apagar" só para quem tem esse papel.
-- Ler continua liberado para todo mundo logado; incluir endereço, também.

-- Papel de admin (idempotente: pode rodar de novo sem erro).
do $$ begin
  create type public.app_role as enum ('admin');
exception when duplicate_object then null; end $$;

create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  role public.app_role not null,
  unique (user_id, role)
);

alter table public.user_roles enable row level security;
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;

drop policy if exists "own roles read" on public.user_roles;
create policy "own roles read" on public.user_roles
  for select to authenticated using (auth.uid() = user_id);

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
$$;

-- Apagar cliente: somente admin.
drop policy if exists "clients delete" on public.clients;
drop policy if exists "admin delete clients" on public.clients;
create policy "admin delete clients" on public.clients
  for delete to authenticated using (public.has_role(auth.uid(), 'admin'));

-- Defina o administrador pelo e-mail da conta dele.
-- Troque 'COLE_SEU_EMAIL_AQUI' pelo e-mail com que o admin entra no app.
insert into public.user_roles (user_id, role)
select id, 'admin' from auth.users where email = 'COLE_SEU_EMAIL_AQUI'
on conflict (user_id, role) do nothing;
