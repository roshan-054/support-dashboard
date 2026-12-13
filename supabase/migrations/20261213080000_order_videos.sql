-- Packing / return recording videos per order, from any More sheets source that has a
-- "Video Drive ID" or "Video Playback URL" column (the VMS OrderLog tab).
create or replace view public.v_order_videos with (security_invoker = true) as
  select
    s.order_key,
    s.source,
    s.row_num,
    nullif(coalesce(s.data->>'Video Drive ID', substring(s.data->>'Video Playback URL' from '/d/([A-Za-z0-9_-]+)')), '') as drive_id,
    s.data->>'Video Playback URL' as url,
    s.data->>'Timestamp' as recorded_at,
    s.data->>'Recording Type' as kind,
    s.data->>'Platform' as platform,
    s.data->>'Package Weight' as size,
    s.data->>'Status' as status,
    s.data->>'Playback Status' as playback
  from public.sheet_rows s
  where s.order_key is not null
    and (s.data ? 'Video Drive ID' or s.data ? 'Video Playback URL');

grant select on public.v_order_videos to authenticated;
