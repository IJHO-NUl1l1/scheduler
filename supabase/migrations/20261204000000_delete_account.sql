-- 회원 탈퇴: 로그인한 본인의 계정과 데이터를 모두 지운다.
-- 할 일·메모·기기·세션은 auth.users에 딸려 지워지고, 나머지 기록은 직접 지운다.
create function public.delete_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not signed in' using errcode = 'insufficient_privilege';
  end if;
  delete from realtime.messages where topic = 'sync:' || uid::text;
  delete from auth.flow_state where user_id = uid;
  delete from auth.audit_log_entries where payload ->> 'actor_id' = uid::text;
  delete from auth.users where id = uid;
end;
$$;

revoke all on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
