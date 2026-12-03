-- 동기화 표, RLS, push/pull 함수. 명세: docs/sync.md

create schema if not exists private;
revoke all on schema private from public;

create sequence private.sync_rev;

-- 표 -----------------------------------------------------------------------

create table public.items (
  user_id uuid not null references auth.users (id) on delete cascade,
  id text not null check (length(id) between 1 and 64),
  -- 처음 만든 기기와 시각. 같은 id를 서로 다른 항목이 쓰는지 구분한다
  origin text not null,
  -- content
  text text not null,
  priority text check (priority in ('highest', 'high', 'medium', 'low', 'lowest')),
  recurrence text,
  extra text,
  -- status
  status text,
  done_on text,
  -- dates (사용자 시간대의 YYYY-MM-DD. 직접 적은 잘못된 날짜도 보존하려고 text)
  due text,
  scheduled text,
  start_date text,
  created_on text,
  -- time
  kind text not null check (kind in ('task', 'event', 'allday', 'note')),
  time_start text,
  time_end text,
  -- place
  scope text not null check (scope in ('day', 'month', 'year', 'inbox')),
  scope_key text not null,
  section text not null,
  parent_id text,
  sort_key text collate "C" not null,

  source text not null default 'desktop',
  clocks jsonb not null,
  deleted boolean not null default false,
  device_id uuid not null,
  rev bigint not null,
  updated_at timestamptz not null,
  primary key (user_id, id)
);
create index items_rev on public.items (user_id, rev);

create table public.day_notes (
  user_id uuid not null references auth.users (id) on delete cascade,
  scope text not null check (scope in ('day', 'month', 'year', 'inbox')),
  scope_key text not null,
  headline text,
  memo text,
  extra_sections text,
  frontmatter_extra jsonb,

  clocks jsonb not null,
  deleted boolean not null default false,
  device_id uuid not null,
  rev bigint not null,
  updated_at timestamptz not null,
  primary key (user_id, scope, scope_key)
);
create index day_notes_rev on public.day_notes (user_id, rev);

create table public.devices (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  platform text not null,
  last_seen timestamptz not null default now(),
  last_rev bigint not null default 0
);
create index devices_user on public.devices (user_id);

-- 권한 ---------------------------------------------------------------------
-- items, day_notes는 읽기만. 쓰기는 push_changes로만 한다.

alter table public.items enable row level security;
alter table public.day_notes enable row level security;
alter table public.devices enable row level security;

revoke all on public.items, public.day_notes, public.devices from anon, authenticated;
grant select on public.items, public.day_notes to authenticated;
grant select, insert, update, delete on public.devices to authenticated;

create policy "own items" on public.items
  for select to authenticated using (user_id = (select auth.uid()));
create policy "own day_notes" on public.day_notes
  for select to authenticated using (user_id = (select auth.uid()));
create policy "own devices" on public.devices
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- 본인 채널만 구독. insert 정책이 없으므로 기기가 직접 신호를 보낼 수는 없다
create policy "own sync channel" on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast'
    and (select realtime.topic()) = 'sync:' || (select auth.uid())::text
  );

-- 병합 ---------------------------------------------------------------------

-- 묶음별로 change의 시각(HLC)이 더 나중이면 그 묶음의 열을 cur에 덮어쓴다.
-- 바뀐 게 없으면 null. HLC 형식: 밀리초 13자리-카운터 4자리-기기 uuid
create function private.merge_change(cur jsonb, change jsonb, groups jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  now_ms bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  changed boolean := false;
  grp text;
  cols jsonb;
  col text;
  hlc text;
begin
  for grp, cols in select key, value from jsonb_each(groups) loop
    hlc := change #>> array['clocks', grp];
    continue when hlc is null;
    if hlc !~ '^\d{13}-\d{4}-[0-9a-f-]{36}$' then
      raise exception 'bad clock' using errcode = 'invalid_parameter_value';
    end if;
    -- 시계가 5분 넘게 빠른 기기가 계속 이기지 않도록 서버 시각으로 낮춘다
    if left(hlc, 13)::bigint > now_ms + 300000 then
      hlc := now_ms::text || substr(hlc, 14);
    end if;
    continue when hlc collate "C" <= (cur #>> array['clocks', grp]) collate "C";

    for col in select jsonb_array_elements_text(cols) loop
      cur := jsonb_set(cur, array[col], coalesce(change -> col, 'null'));
    end loop;
    cur := jsonb_set(cur, array['clocks', grp], to_jsonb(hlc));
    changed := true;
  end loop;

  if not changed then
    return null;
  end if;

  -- 삭제보다 나중에 고친 내용이 있으면 되살린다
  if (cur ->> 'deleted')::boolean and exists (
    select 1 from jsonb_each_text(cur -> 'clocks') c
    where c.key <> 'deleted' and c.value collate "C" > (cur #>> '{clocks,deleted}') collate "C"
  ) then
    cur := jsonb_set(cur, '{deleted}', 'false');
  end if;
  return cur;
end;
$$;

-- 올리기 -------------------------------------------------------------------

-- changes: [{ table, id | scope+scope_key, origin, source, clocks: { 묶음: HLC }, ...바뀐 묶음의 열 }]
-- 반환: { results: [changes와 같은 순서], rev }
--   ok        반영됨 (서버 값이 더 나중이면 서버 값 유지)
--   id_taken  다른 항목이 쓰는 id. 새 id로 다시 올린다
--   missing   서버에 없는 항목. 모든 묶음을 넣어 다시 올린다
--   invalid   값이 잘못됨. 이 항목만 건너뛴다
create function public.push_changes(device uuid, changes jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  item_groups constant jsonb := '{
    "content": ["text", "priority", "recurrence", "extra"],
    "status": ["status", "done_on"],
    "dates": ["due", "scheduled", "start_date", "created_on"],
    "time": ["kind", "time_start", "time_end"],
    "place": ["scope", "scope_key", "section", "parent_id", "sort_key"],
    "deleted": ["deleted"]
  }';
  note_groups constant jsonb := '{
    "headline": ["headline"],
    "memo": ["memo"],
    "extra_sections": ["extra_sections"],
    "frontmatter_extra": ["frontmatter_extra"],
    "deleted": ["deleted"]
  }';
  uid uuid := auth.uid();
  change jsonb;
  cur jsonb;
  stamp jsonb;
  result text;
  results jsonb := '[]';
  new_rev bigint;
  last_rev bigint;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = 'insufficient_privilege';
  end if;
  if device is null or jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) > 500 then
    raise exception 'device and an array of up to 500 changes required' using errcode = 'invalid_parameter_value';
  end if;

  -- 같은 사용자의 올리기를 한 줄로 세운다. rev가 커밋 순서대로 늘어나 받기에서 빠지는 행이 없다
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));

  for change in select value from jsonb_array_elements(changes) loop
    result := 'ok';
    begin
      new_rev := nextval('private.sync_rev');
      stamp := jsonb_build_object('device_id', device, 'rev', new_rev, 'updated_at', now());

      if change ->> 'table' = 'items' then
        select to_jsonb(i) into cur from public.items i where i.user_id = uid and i.id = change ->> 'id';
        if cur is null and not coalesce(change -> 'clocks' ?& array['content', 'status', 'dates', 'time', 'place'], false) then
          result := 'missing';
        elsif cur is not null and cur ->> 'origin' is distinct from change ->> 'origin' then
          result := 'id_taken';
        else
          cur := private.merge_change(
            coalesce(cur, jsonb_build_object(
              'user_id', uid, 'id', change -> 'id', 'origin', change -> 'origin', 'deleted', false, 'clocks', '{}'::jsonb
            )),
            change, item_groups
          );
          if cur is not null then
            insert into public.items
            select r.* from jsonb_populate_record(
              null::public.items,
              cur || stamp || jsonb_build_object('source', coalesce(change ->> 'source', 'desktop'))
            ) r
            on conflict (user_id, id) do update set
              text = excluded.text, priority = excluded.priority, recurrence = excluded.recurrence, extra = excluded.extra,
              status = excluded.status, done_on = excluded.done_on,
              due = excluded.due, scheduled = excluded.scheduled, start_date = excluded.start_date, created_on = excluded.created_on,
              kind = excluded.kind, time_start = excluded.time_start, time_end = excluded.time_end,
              scope = excluded.scope, scope_key = excluded.scope_key, section = excluded.section,
              parent_id = excluded.parent_id, sort_key = excluded.sort_key,
              source = excluded.source, clocks = excluded.clocks, deleted = excluded.deleted,
              device_id = excluded.device_id, rev = excluded.rev, updated_at = excluded.updated_at;
            last_rev := new_rev;
          end if;
        end if;

      elsif change ->> 'table' = 'day_notes' then
        select to_jsonb(n) into cur from public.day_notes n
        where n.user_id = uid and n.scope = change ->> 'scope' and n.scope_key = change ->> 'scope_key';
        cur := private.merge_change(
          coalesce(cur, jsonb_build_object(
            'user_id', uid, 'scope', change -> 'scope', 'scope_key', change -> 'scope_key', 'deleted', false, 'clocks', '{}'::jsonb
          )),
          change, note_groups
        );
        if cur is not null then
          insert into public.day_notes
          select r.* from jsonb_populate_record(null::public.day_notes, cur || stamp) r
          on conflict (user_id, scope, scope_key) do update set
            headline = excluded.headline, memo = excluded.memo,
            extra_sections = excluded.extra_sections, frontmatter_extra = excluded.frontmatter_extra,
            clocks = excluded.clocks, deleted = excluded.deleted,
            device_id = excluded.device_id, rev = excluded.rev, updated_at = excluded.updated_at;
          last_rev := new_rev;
        end if;

      else
        result := 'invalid';
      end if;
    exception when data_exception or integrity_constraint_violation then
      -- 잘못된 항목 하나가 나머지 동기화를 막지 않게 한다
      raise warning 'push_changes: invalid change (%)', sqlstate;
      result := 'invalid';
    end;
    results := results || to_jsonb(result);
  end loop;

  if last_rev is not null then
    perform realtime.send(
      jsonb_build_object('rev', last_rev, 'device_id', device), 'changed', 'sync:' || uid::text, true
    );
  end if;
  return jsonb_build_object('results', results, 'rev', last_rev);
end;
$$;

-- 받기 ---------------------------------------------------------------------

-- since_rev 이후에 바뀐 행을 rev 순서로. 반환: { rows: [{ table, ...열 }], rev, more }
-- more가 true면 돌려받은 rev로 다시 부른다
create function public.pull_changes(since_rev bigint default 0, max_rows int default 500)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with page as (
    select i.rev, to_jsonb(i) - 'user_id' || '{"table": "items"}' as data
    from public.items i
    where i.user_id = (select auth.uid()) and i.rev > since_rev
    union all
    select n.rev, to_jsonb(n) - 'user_id' || '{"table": "day_notes"}'
    from public.day_notes n
    where n.user_id = (select auth.uid()) and n.rev > since_rev
    order by rev
    limit least(greatest(max_rows, 1), 1000)
  )
  select jsonb_build_object(
    'rows', coalesce(jsonb_agg(data order by rev), '[]'),
    'rev', coalesce(max(rev), since_rev),
    'more', count(*) = least(greatest(max_rows, 1), 1000)
  )
  from page;
$$;

revoke all on function public.push_changes(uuid, jsonb) from public, anon;
revoke all on function public.pull_changes(bigint, int) from public, anon;
grant execute on function public.push_changes(uuid, jsonb) to authenticated;
grant execute on function public.pull_changes(bigint, int) to authenticated;
