-- 테스트용: Supabase가 기본으로 제공하는 역할, auth, realtime을 흉내 낸다
create role anon;
create role authenticated;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;

create schema auth;
grant usage on schema auth to anon, authenticated;
create table auth.users (id uuid primary key);
create table auth.flow_state (user_id uuid);
create table auth.audit_log_entries (payload json);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create schema realtime;
grant usage on schema realtime to authenticated;
create table realtime.messages (topic text, extension text, event text, payload jsonb, private boolean);
alter table realtime.messages enable row level security;
grant select, insert on realtime.messages to authenticated;
create function realtime.topic() returns text language sql stable
  as $$ select nullif(current_setting('test.topic', true), '') $$;
create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language sql
  as $$ insert into realtime.messages values (topic, 'broadcast', event, payload, private) $$;
