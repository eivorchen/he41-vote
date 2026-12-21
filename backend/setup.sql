-- Run as the project administrator. No voter or host receives a database key.
begin;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create table if not exists private.he41_meetings (
  id text primary key check (id ~ '^[a-f0-9]{64}$'),
  box text not null check (octet_length(box) between 1 and 12000),
  n int not null check (n between 1 and 100),
  party_state text not null default 'ready' check (party_state in ('ready', 'open', 'closed')),
  review_state text not null default 'ready' check (review_state in ('ready', 'open', 'closed')),
  party_count int not null default 0,
  review_count int not null default 0,
  party_yes int[] not null default array[0,0] check (cardinality(party_yes) = 2),
  review_votes int[] not null check (cardinality(review_votes) = n)
);

-- Independent sets of per-round digests. No names, vote data, timestamps,
-- or device-to-fingerprint mapping in the deduplication records.
create table if not exists private.he41_markers (
  meeting_id text not null references private.he41_meetings(id) on delete cascade,
  ballot text not null check (ballot in ('party', 'review')),
  kind text not null check (kind in ('device', 'fp')),
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  primary key (meeting_id, ballot, kind, digest)
);
alter table private.he41_meetings enable row level security;
alter table private.he41_markers enable row level security;
revoke all on private.he41_meetings, private.he41_markers from public, anon, authenticated;
grant select, insert, update on private.he41_meetings to service_role;
grant select, insert on private.he41_markers to service_role;

-- Only the Edge Function may call this RPC. It checks host credentials and
-- sends a new, allow-listed request object without the host secret.
create or replace function public.he41_ballot(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $body$
declare
  m private.he41_meetings%rowtype;
  mid text := p->>'id';
  op text := p->>'action';
  ballot_type text := p->>'round';
  new_state text := p->>'state';
  current_state text;
  d text := p->>'device';
  f text := coalesce(p->>'fp', '');
  picked int[];
  already boolean;
  fp_seen boolean;
  used_flags jsonb := '{}';
  warnings jsonb := '{}';
begin
  if mid is null or mid !~ '^[a-f0-9]{64}$' or op is null
     or op not in ('create','admin','state','status','vote') then
    return '{"error":"INVALID"}';
  end if;

  if op = 'create' then
    if jsonb_typeof(p->'n') is distinct from 'number'
       or p->>'n' !~ '^([1-9][0-9]?|100)$'
       or jsonb_typeof(p->'box') is distinct from 'string'
       or octet_length(p->>'box') not between 1 and 12000 then
      return '{"error":"INVALID"}';
    end if;
    insert into private.he41_meetings(id, box, n, review_votes)
      values (mid, p->>'box', (p->>'n')::int, array_fill(0, array[(p->>'n')::int]))
      on conflict do nothing returning * into m;
    if not found then return '{"error":"CONFLICT"}'; end if;
  else
    if op in ('vote', 'state') then
      if ballot_type is null or ballot_type not in ('party','review') then
        return '{"error":"INVALID"}';
      end if;
      -- Closing and voting take the same lock. A concurrent vote either
      -- contributes to the closed total or is rejected before any write.
      select * into m from private.he41_meetings where id = mid for update;
    else
      select * into m from private.he41_meetings where id = mid;
    end if;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
  end if;

  if op = 'status' then
    foreach ballot_type in array array['party','review'] loop
      d := p->'device'->>ballot_type;
      f := p->'fp'->>ballot_type;
      select exists(select 1 from private.he41_markers where meeting_id = mid
        and ballot = ballot_type and kind = 'device' and digest = d) into already;
      select exists(select 1 from private.he41_markers where meeting_id = mid
        and ballot = ballot_type and kind = 'fp' and digest = f) into fp_seen;
      used_flags := used_flags || jsonb_build_object(ballot_type, already);
      warnings := warnings || jsonb_build_object(ballot_type, fp_seen and not already);
    end loop;
    return jsonb_build_object(
      'states', jsonb_build_object('party', m.party_state, 'review', m.review_state),
      'box', m.box, 'used', used_flags, 'warn', warnings
    );
  end if;

  current_state := case when ballot_type = 'party' then m.party_state else m.review_state end;
  if op = 'vote' then
    if current_state <> 'open' then return '{"error":"NOT_OPEN"}'; end if;
    if d is null or d !~ '^[a-f0-9]{64}$' or (f <> '' and f !~ '^[a-f0-9]{64}$')
       or jsonb_typeof(p->'choices') is distinct from 'array' then
      return '{"error":"INVALID"}';
    end if;
    if jsonb_array_length(p->'choices') > 4
       or exists (select 1 from jsonb_array_elements(p->'choices') as v
                  where jsonb_typeof(v) <> 'number' or v::text !~ '^[0-9]{1,2}$') then
      return '{"error":"INVALID"}';
    end if;
    picked := array(select val::int from jsonb_array_elements_text(p->'choices')
                    with ordinality as c(val, i) order by i);
    if ballot_type = 'party' then
      if cardinality(picked) <> 2 or not (picked <@ array[0,1]) then
        return '{"error":"INVALID"}';
      end if;
    elsif exists(select 1 from unnest(picked) as x where x < 0 or x >= m.n)
       or cardinality(picked) <> (select count(distinct x) from unnest(picked) as x) then
      return '{"error":"INVALID"}';
    end if;

    insert into private.he41_markers values (mid, ballot_type, 'device', d)
      on conflict do nothing;
    if not found then return '{"error":"DUPLICATE"}'; end if;
    if f <> '' then
      insert into private.he41_markers values (mid, ballot_type, 'fp', f)
        on conflict do nothing;
    end if;
    if ballot_type = 'party' then
      update private.he41_meetings
        set party_count = party_count + 1,
            party_yes = array[m.party_yes[1] + picked[1], m.party_yes[2] + picked[2]]
        where id = mid;
    else
      update private.he41_meetings
        set review_count = review_count + 1,
            review_votes = array(select m.review_votes[i] + ((i - 1) = any(picked))::int
                                 from generate_series(1, m.n) as i order by i)
        where id = mid;
    end if;
    return '{"ok":true}';
  end if;

  if op = 'state' then
    if new_state is null or new_state not in ('open','closed') then
      return '{"error":"INVALID"}';
    end if;
    if current_state <> new_state then
      if not ((current_state = 'ready' and new_state = 'open')
          or (current_state = 'open' and new_state = 'closed')) then
        return '{"error":"CONFLICT"}';
      end if;
      update private.he41_meetings
        set party_state = case when ballot_type = 'party' then new_state else party_state end,
            review_state = case when ballot_type = 'review' then new_state else review_state end
        where id = mid returning * into m;
    end if;
  end if;

  return jsonb_build_object(
    'states', jsonb_build_object('party', m.party_state, 'review', m.review_state),
    'box', m.box, 'n', m.n,
    'counts', jsonb_build_object('party', m.party_count, 'review', m.review_count),
    'results', jsonb_build_object(
      'party', case when m.party_state = 'closed' then m.party_yes end,
      'review', case when m.review_state = 'closed' then m.review_votes end)
  );
end;
$body$;
revoke all on function public.he41_ballot(jsonb) from public, anon, authenticated;
grant execute on function public.he41_ballot(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
