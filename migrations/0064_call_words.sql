-- With ASSISTANT_CALLS=full, a record of an assistant's call keeps what was
-- asked and answered, which holds what assistants read through Homing, such as
-- the text of emails. Those words go after 30 days, while the rest of the
-- record stays its 90, so they never pile up, and going back to shape or off
-- leaves them at most 30 days. Housekeeping clears them in the same sweep, and
-- finds them by an index of only the records that still have them.

create index assistant_calls_words on assistant_calls (at) where request is not null or answer is not null;

-- The records older than 90 days are deleted and the words of those from 30 to
-- 90 days old cleared, two sets that never meet, so one statement does both.
create or replace function forget_old_uses() returns integer
language sql security definer set search_path = public, pg_temp
as $$
  with forgotten as (delete from connection_uses where used_at < now() - interval '90 days' returning 1),
       calls as (delete from assistant_calls where at < now() - interval '90 days' returning 1),
       words as (
         update assistant_calls set request = null, answer = null, cut_from = null
         where at >= now() - interval '90 days' and at < now() - interval '30 days' and (request is not null or answer is not null)
         returning 1
       )
  select ((select count(*) from forgotten) + (select count(*) from calls) + (select count(*) from words))::integer
$$;
