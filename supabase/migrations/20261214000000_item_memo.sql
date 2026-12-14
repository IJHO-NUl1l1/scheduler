-- 항목 메모 (항목 아래 들여쓴 글). 명세: docs/sync.md, docs/vault-format.md
-- 예전 앱은 memo 묶음을 보내지 않으므로 서버 값이 그대로 남는다.

alter table public.items add column memo text check (octet_length(memo) <= 20000);

-- 올리기: items에 memo 묶음 추가 (나머지는 20261208000000_files.sql과 같음) ----

create or replace function public.push_changes(device uuid, changes jsonb)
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
    "memo": ["memo"],
    "deleted": ["deleted"]
  }';
  note_groups constant jsonb := '{
    "headline": ["headline"],
    "memo": ["memo"],
    "extra_sections": ["extra_sections"],
    "frontmatter_extra": ["frontmatter_extra"],
    "deleted": ["deleted"]
  }';
  file_groups constant jsonb := '{
    "content": ["content"],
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
              parent_id = excluded.parent_id, sort_key = excluded.sort_key, memo = excluded.memo,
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

      elsif change ->> 'table' = 'files' then
        select to_jsonb(f) into cur from public.files f where f.user_id = uid and f.path = change ->> 'path';
        if cur is null and not coalesce(change -> 'clocks' ? 'content', false) then
          result := 'missing';
        else
          cur := private.merge_change(
            coalesce(cur, jsonb_build_object('user_id', uid, 'path', change -> 'path', 'deleted', false, 'clocks', '{}'::jsonb)),
            change, file_groups
          );
          if cur is not null then
            insert into public.files
            select r.* from jsonb_populate_record(null::public.files, cur || stamp) r
            on conflict (user_id, path) do update set
              content = excluded.content, clocks = excluded.clocks, deleted = excluded.deleted,
              device_id = excluded.device_id, rev = excluded.rev, updated_at = excluded.updated_at;
            last_rev := new_rev;
          end if;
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

