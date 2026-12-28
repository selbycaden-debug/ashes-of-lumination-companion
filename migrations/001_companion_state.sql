create table if not exists companion_state (
  id text primary key,
  payload jsonb not null
);
