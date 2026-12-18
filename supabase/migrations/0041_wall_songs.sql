-- Songs for the wall screen, one per day, chosen in the app (Profile > Wall songs).
-- Days without a pick fall back to the wall's own weather list. Only shown on the wall; nothing is played.
create table if not exists public.wall_songs (
  day        date primary key,
  title      text not null check (char_length(title) between 1 and 200),
  artist     text not null check (char_length(artist) between 1 and 200),
  album      text check (album is null or char_length(album) <= 200),
  year       text check (year is null or char_length(year) <= 4),
  cover_url  text check (cover_url is null or cover_url like 'https://%'),
  created_at timestamptz not null default now()
);

alter table public.wall_songs enable row level security;

drop policy if exists "Anyone can read wall songs" on public.wall_songs;
create policy "Anyone can read wall songs" on public.wall_songs for select using (true);
drop policy if exists "Anyone can add wall songs" on public.wall_songs;
create policy "Anyone can add wall songs" on public.wall_songs for insert with check (true);
drop policy if exists "Anyone can change wall songs" on public.wall_songs;
create policy "Anyone can change wall songs" on public.wall_songs for update using (true) with check (true);
drop policy if exists "Anyone can remove wall songs" on public.wall_songs;
create policy "Anyone can remove wall songs" on public.wall_songs for delete using (true);

grant select, insert, update, delete on public.wall_songs to anon, authenticated;
