create table if not exists public.agroai_state (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  fields jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  constraint agroai_field_array check (jsonb_typeof(fields) = 'array')
);
alter table public.agroai_state enable row level security;
revoke all on public.agroai_state from public, anon;
grant select, insert, update on public.agroai_state to authenticated;
create policy "Read own AgroAI state" on public.agroai_state for select to authenticated using ((select auth.uid()) = user_id);
create policy "Insert own AgroAI state" on public.agroai_state for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Update own AgroAI state" on public.agroai_state for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create table if not exists public.agroai_subscriptions (
  chat_id bigint not null,
  field_id text not null,
  name text not null,
  geometry jsonb not null,
  language text not null check (language in ('ru', 'uz')),
  last_alert_date date,
  primary key (chat_id, field_id)
);
alter table public.agroai_subscriptions enable row level security;
revoke all on public.agroai_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on public.agroai_subscriptions to service_role;
