-- Run once in the Supabase SQL Editor.
-- Public reads are needed because the parent portal uses Firebase Authentication,
-- while uploads are performed only by the server-side Edge Function.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'driver-photos',
  'driver-photos',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];
