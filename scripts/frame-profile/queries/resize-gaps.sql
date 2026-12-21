-- Count events starting during each visible gap. Use display_us to look up
-- the earlier submission window in gap-presents.csv before attributing work.
WITH inputs AS (
  SELECT min(s.ts) lo, max(s.ts) hi
  FROM slice s JOIN track t ON t.id=s.track_id
  WHERE t.name='Input / SetWindowPos'
), gaps AS (
  SELECT s.ts AS shown, s.dur, s.ts+s.dur AS next_shown
  FROM slice s JOIN track t ON t.id=s.track_id CROSS JOIN inputs
  WHERE t.name='PresentMon / Display interval' AND s.dur>25000000
    AND s.ts>=lo AND s.ts+s.dur<=hi
), events AS (
  SELECT s.ts, s.dur, s.name
  FROM slice s JOIN thread_track tt ON tt.id=s.track_id JOIN thread t USING(utid)
  WHERE (t.name='CrBrowserMain' AND s.name IN
    ('Scheduler::BeginImplFrame','LayerTreeHostImpl::DidNotProduceFrame'))
    OR (t.name='CrRendererMain' AND s.name='ProxyMain::BeginMainFrame')
    OR (t.name='VizCompositorThread' AND s.name IN
    ('Damage not visible.','Display::SetSurfaceId','Display::DrawAndSwap'))
)
SELECT g.next_shown/1000 AS display_us, g.dur/1000 AS interval_us,
  count(*) FILTER (WHERE e.name='ProxyMain::BeginMainFrame') AS main_frames,
  max(e.dur) FILTER (WHERE e.name='ProxyMain::BeginMainFrame')/1000 AS max_main_us,
  count(*) FILTER (WHERE e.name='Scheduler::BeginImplFrame') AS browser_begins,
  count(*) FILTER (WHERE e.name='LayerTreeHostImpl::DidNotProduceFrame') AS browser_skips,
  count(*) FILTER (WHERE e.name='Damage not visible.') AS invisible_damage,
  count(*) FILTER (WHERE e.name='Display::SetSurfaceId') AS root_changes,
  count(*) FILTER (WHERE e.name='Display::DrawAndSwap') AS draws
FROM gaps g LEFT JOIN events e ON e.ts>=g.shown AND e.ts<g.next_shown
GROUP BY g.next_shown,g.dur ORDER BY g.dur DESC;
