-- Disjoint windows between successive renderer main frame ends, including
-- unpresented frames. RunTask wall time can include preemption and blocking.
WITH frames AS (
  SELECT s.track_id, t.tid, s.ts AS main_start, s.ts+s.dur AS finish,
    lag(s.ts+s.dur) OVER (PARTITION BY s.track_id ORDER BY s.ts) AS previous
  FROM slice s JOIN thread_track tt ON tt.id=s.track_id JOIN thread t USING(utid)
  WHERE t.name='CrRendererMain' AND s.name='ProxyMain::BeginMainFrame' AND s.dur>0
), work AS (
  SELECT f.*, s.name, min(s.ts+s.dur,f.finish)-max(s.ts,f.previous) AS elapsed,
    max(0,min(s.ts+s.dur,f.main_start)-max(s.ts,f.previous)) AS before_main
  FROM frames f JOIN slice s ON s.track_id=f.track_id
  WHERE s.ts<f.finish AND s.ts+s.dur>f.previous AND s.dur>0
    AND s.name IN ('RunTask','Layout','UpdateLayoutTree')
    AND NOT EXISTS (SELECT 1 FROM ancestor_slice(s.id) a WHERE a.name=s.name)
)
SELECT tid, main_start/1000 AS start_us, (finish-previous)/1000 AS interval_us,
  (finish-main_start)/1000 AS main_us,
  sum(iif(name='RunTask',elapsed,0))/1000 AS task_us,
  sum(iif(name='RunTask',before_main,0))/1000 AS prior_task_us,
  sum(iif(name='Layout',before_main,0))/1000 AS prior_layout_us,
  sum(iif(name='UpdateLayoutTree',before_main,0))/1000 AS prior_style_us
FROM work GROUP BY tid,main_start ORDER BY main_start;
