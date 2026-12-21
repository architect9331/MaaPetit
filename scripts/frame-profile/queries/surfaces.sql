-- Full Chromium traces. Identify the exact surfaces used by each Viz draw.
-- Link by surface frame trace ID, not by the nearest renderer timestamp.
WITH ticks AS (
  SELECT track_id,ts,lead(ts) OVER (PARTITION BY track_id ORDER BY ts) AS end_ts,
    extract_arg(arg_set_id,'debug.args.sequence_number') AS tick
  FROM slice WHERE name='DisplayScheduler::BeginFrame'
), decisions AS (
  SELECT t.track_id,t.ts,
    min(CASE WHEN s.name='DisplayScheduler::OnBeginFrameDeadline' THEN s.ts END) AS fired,
    min(CASE WHEN s.name='All active surfaces ready' THEN s.ts END) AS early,
    min(CASE WHEN s.name='Using new deadline' AND extract_arg(s.arg_set_id,'debug.deadline_mode')=1
             THEN extract_arg(s.arg_set_id,'debug.desired_deadline') END) AS regular_us
  FROM ticks t JOIN slice s ON s.track_id=t.track_id AND s.ts>=t.ts AND (t.end_ts IS NULL OR s.ts<t.end_ts)
  WHERE s.name IN ('DisplayScheduler::OnBeginFrameDeadline','All active surfaces ready','Using new deadline')
  GROUP BY t.track_id,t.ts
), impl_ticks AS (
  SELECT track_id,ts,lead(ts) OVER (PARTITION BY track_id ORDER BY ts) AS end_ts,
    extract_arg(arg_set_id,'debug.args.sequence_number') AS tick
  FROM slice WHERE name='Scheduler::BeginFrame'
), dispatch AS (
  -- Order of events in the producer's current tick, even when Viz used an older frame.
  SELECT tt.utid,i.tick,
    min(CASE WHEN s.name='ProxyImpl::DidReceiveCompositorFrameAckOnImplThread' THEN s.ts END) AS ack,
    min(CASE WHEN s.name='ProxyImpl::ScheduledActionSendBeginMainFrame' THEN s.ts END) AS sent
  FROM impl_ticks i JOIN thread_track tt ON tt.id=i.track_id
  JOIN slice s ON s.track_id=i.track_id AND s.ts>=i.ts AND (i.end_ts IS NULL OR s.ts<i.end_ts)
  WHERE s.name IN ('ProxyImpl::DidReceiveCompositorFrameAckOnImplThread','ProxyImpl::ScheduledActionSendBeginMainFrame')
  GROUP BY tt.utid,i.tick
), reports AS (
  SELECT DISTINCT extract_arg(arg_set_id,'frame_reporter.surface_frame_trace_id') AS token,
    extract_arg(arg_set_id,'frame_reporter.frame_sequence') AS seq,
    extract_arg(arg_set_id,'legacy_event.passthrough_utid') AS producer
  FROM slice WHERE name='PipelineReporter'
), received AS (
  SELECT ts,extract_arg(arg_set_id,'chrome_graphics_pipeline.surface_frame_trace_id') AS token,
    extract_arg(arg_set_id,'chrome_graphics_pipeline.frame_sink_id.frame_sink_client_id') AS client,
    extract_arg(arg_set_id,'chrome_graphics_pipeline.frame_sink_id.frame_sink_id') AS sink
  FROM slice WHERE name='Graphics.Pipeline'
    AND extract_arg(arg_set_id,'chrome_graphics_pipeline.step')='STEP_RECEIVE_COMPOSITOR_FRAME'
), used AS (
  SELECT s.id,s.track_id,s.ts,a.int_value AS token
  FROM slice s JOIN args a USING(arg_set_id)
  WHERE s.name='Graphics.Pipeline' AND a.key GLOB 'chrome_graphics_pipeline.aggregated_surface_frame_trace_ids*'
)
SELECT t.tick,u.id AS aggregation,
  d.regular_us-t.ts/1000 AS regular_after_tick_us,
  (d.early-t.ts)/1000 AS ready_after_tick_us,
  (d.fired-t.ts)/1000 AS decision_after_tick_us,u.ts/1000 AS aggregate_us,
  (u.ts-t.ts)/1000 AS tick_to_aggregate_us,r.client,r.sink,p.seq,
  (r.ts-t.ts)/1000 AS receive_relative_to_tick_us,
  (u.ts-r.ts)/1000 AS receive_to_aggregate_us,u.token,
  (a.sent-a.ack)/1000 AS current_tick_send_minus_ack_us
FROM used u JOIN ticks t ON u.track_id=t.track_id AND u.ts>=t.ts AND (t.end_ts IS NULL OR u.ts<t.end_ts)
LEFT JOIN decisions d ON d.track_id=t.track_id AND d.ts=t.ts
LEFT JOIN received r ON r.token=u.token LEFT JOIN reports p ON p.token=u.token
LEFT JOIN dispatch a ON a.utid=p.producer AND a.tick=t.tick
ORDER BY u.ts,r.client,r.sink;
