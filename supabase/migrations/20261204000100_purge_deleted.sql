-- 지운 항목은 다른 기기에 삭제를 알리려고 90일 동안만 남긴다. 매일 정리한다.
-- 테스트용 DB에는 pg_cron이 없어서 있을 때만 예약한다
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule(
      'purge-deleted-items', '0 18 * * *',
      $job$delete from public.items where deleted and updated_at < now() - interval '90 days'$job$
    );
  end if;
end $$;
