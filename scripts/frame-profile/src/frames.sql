-- Match renderer commits to their presented compositor pipeline by Chromium
-- frame sequence. The first swap after a resize can still show the old page.
WITH main AS (
  SELECT s.id,s.ts,s.dur,s.track_id,t.tid,extract_arg(s.arg_set_id,'debug.begin_frame_id') begin_seq
  FROM slice s JOIN thread_track tt ON tt.id=s.track_id JOIN thread t USING(utid)
  JOIN process p USING(upid)
  WHERE p.pid=$renderer AND t.name='CrRendererMain'
    AND s.name='ProxyMain::BeginMainFrame' AND s.dur>0
), costs AS (
  SELECT m.id,m.ts,m.dur,m.tid,
    coalesce(max(CASE WHEN s.name='Commit' THEN extract_arg(s.arg_set_id,'debug.frameSeqId') END),m.begin_seq) AS seq,
    max(CASE WHEN s.name GLOB 'Viewport *' THEN s.ts END) AS resize,
    sum(iif(s.name='FunctionCall',s.dur,0)) AS js,
    sum(iif(s.name='UpdateLayoutTree',s.dur,0)) AS style,
    sum(iif(s.name='Layout',s.dur,0)) AS layout,
    sum(iif(s.name='PrePaint',s.dur,0)) AS pre,
    sum(iif(s.name='Paint',s.dur,0)) AS paint,
    sum(iif(s.name='Layerize',s.dur,0)) AS layers
  FROM main m JOIN slice s ON m.track_id=s.track_id AND s.ts>=m.ts AND s.ts<m.ts+m.dur
  WHERE NOT EXISTS(SELECT 1 FROM ancestor_slice(s.id) a WHERE a.name=s.name)
  GROUP BY m.id
), pipeline AS (
  SELECT p.id,extract_arg(p.arg_set_id,'frame_reporter.frame_sequence') AS seq,
   max(iif(c.name='SendBeginMainFrameToCommit',c.ts,NULL)) AS sent,
   max(iif(c.name='Activation',c.ts+c.dur,NULL)) AS activated,
   max(iif(c.name='SubmitCompositorFrameToPresentationCompositorFrame',c.ts,NULL)) AS submitted,
   max(iif(c.name='ReceiveCompositorFrameToStartDraw',c.ts,NULL)) AS received,
   max(iif(c.name='SwapEndToPresentationCompositorFrame',c.ts+c.dur,NULL)) AS feedback,
   max(iif(c.name='StartDrawToSwapStart',c.ts,NULL)) AS draw,
   max(iif(c.name='Swap',c.ts,NULL)) AS swap
  FROM slice p
  JOIN thread owner ON owner.utid=extract_arg(p.arg_set_id,'legacy_event.passthrough_utid')
  JOIN process proc ON proc.upid=owner.upid AND proc.pid=$renderer
  JOIN slice c ON c.track_id=p.track_id AND c.ts>=p.ts AND c.ts<p.ts+p.dur
  WHERE p.name='PipelineReporter' AND extract_arg(p.arg_set_id,'frame_reporter.state')='STATE_PRESENTED_ALL'
  GROUP BY p.id
), waits AS (
  -- The scheduler marker has no frame token. Report only temporal overlap
  -- with this renderer pipeline, on a Viz thread with a subsequent BeginFrame.
  SELECT p.id, min(b.ts) AS next_begin
  FROM pipeline p JOIN slice w ON w.name='Waiting for next BeginFrame'
    AND w.ts BETWEEN p.received AND p.draw
  JOIN slice b ON b.track_id=w.track_id AND b.name='DisplayScheduler::BeginFrame'
    AND b.ts BETWEEN w.ts AND p.draw
  GROUP BY p.id
)
SELECT tid,seq,coalesce(received/1000,0) AS received,coalesce(feedback/1000,0) AS feedback,
 coalesce(next_begin/1000,0) AS next_begin,coalesce(resize/1000,0) AS resize, ts/1000 AS start, (ts+dur)/1000 AS commit_end,
 activated/1000 AS activated, submitted/1000 AS submitted,draw/1000 AS draw,swap/1000 AS swap,
 js/1000 AS js,style/1000 AS style,layout/1000 AS layout,pre/1000 AS pre,paint/1000 AS paint,layers/1000 AS layers
FROM costs JOIN pipeline USING(seq) LEFT JOIN waits ON waits.id=pipeline.id
WHERE swap IS NOT NULL AND activated IS NOT NULL AND submitted IS NOT NULL AND draw IS NOT NULL
AND sent<=ts AND ts+dur<=activated AND activated<=submitted AND submitted<=draw AND draw<=swap
ORDER BY start
