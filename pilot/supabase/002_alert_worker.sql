create extension if not exists pg_cron;
create extension if not exists pg_net;
select vault.create_secret(replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''), 'agroai_alert_worker')
where not exists (select 1 from vault.secrets where name='agroai_alert_worker');

create or replace function public.agroai_alert_worker(secret text, action text, item jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare uid bigint := (item->>'chat_id')::bigint; fid text := item->>'field_id'; result jsonb;
begin
 if secret is null or not exists(select 1 from vault.decrypted_secrets where name='agroai_alert_worker' and decrypted_secret=$1) then
   raise insufficient_privilege;
 end if;
 case action
 when 'enable' then
 insert into public.agroai_subscriptions(chat_id, field_id, name, geometry, language)
 values(uid,fid,item->>'name',item->'geometry',item->>'language')
 on conflict(chat_id,field_id) do update set name=excluded.name,geometry=excluded.geometry,language=excluded.language;
 when 'disable' then delete from public.agroai_subscriptions where chat_id=uid and field_id=fid;
 when 'mine' then select jsonb_agg(jsonb_build_object('field_id',field_id)) into result from public.agroai_subscriptions where chat_id=uid;
 when 'all' then select jsonb_agg(to_jsonb(s)) into result from public.agroai_subscriptions s;
 when 'delivered' then update public.agroai_subscriptions set last_alert_date=(item->>'date')::date where chat_id=uid and field_id=fid;
 else raise invalid_parameter_value;
 end case;
 return coalesce(result,'[]'::jsonb);
end $$;
revoke all on function public.agroai_alert_worker(text,text,jsonb) from public;
grant execute on function public.agroai_alert_worker(text,text,jsonb) to anon;
select cron.schedule('agroai-five-day-scan','0 4 * * *',$job$
select net.http_post(url:='https://agroai-field-monitor.onrender.com/api/jobs/scan',
headers:=jsonb_build_object('Content-Type','application/json','X-AgroAI-Cron-Secret',decrypted_secret),
body:='{}'::jsonb,timeout_milliseconds:=300000)
from vault.decrypted_secrets where name='agroai_alert_worker' and (current_date-date '2026-11-28') % 5=0;
$job$);
