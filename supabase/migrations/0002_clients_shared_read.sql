-- Endereços (clientes) compartilhados: todo usuário logado vê os clientes de todos.
-- A escrita continua restrita ao dono: cada um só insere, altera e apaga as
-- próprias linhas. Apenas a leitura é liberada para toda a equipe.
--
-- Rode isto no SQL Editor do projeto Supabase ligado ao app.

drop policy if exists "clients read" on public.clients;
drop policy if exists "all read clients" on public.clients;
drop policy if exists "approved riders read clients" on public.clients;
drop policy if exists "own clients select" on public.clients;

create policy "clients read shared" on public.clients
  for select to authenticated using (true);
