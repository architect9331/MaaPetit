-- Measured compositor backpressure. ACKs have no frame token, so keep
-- only single outstanding submissions with one ACK before the next submit.
WITH events AS (
 SELECT s.track_id,s.ts,
   s.name='ProxyImpl::DidReceiveCompositorFrameAckOnImplThread' AS is_ack,
   extract_arg(s.arg_set_id,'chrome_graphics_pipeline.surface_frame_trace_id') AS token
 FROM slice s JOIN thread_track tt ON tt.id=s.track_id JOIN thread t USING(utid)
 WHERE t.name='Compositor' AND (s.name='ProxyImpl::DidReceiveCompositorFrameAckOnImplThread'
  OR (s.name='Graphics.Pipeline' AND extract_arg(s.arg_set_id,'chrome_graphics_pipeline.step')='STEP_SUBMIT_COMPOSITOR_FRAME'))
), numbered AS (
 SELECT *, lead(ts) OVER w AS ack_ts, lead(is_ack) OVER w AS next_ack,
   lead(is_ack,2) OVER w AS second_ack,
   sum(iif(is_ack,-1,1)) OVER w AS outstanding
 FROM events WINDOW w AS (PARTITION BY track_id ORDER BY ts ROWS UNBOUNDED PRECEDING)
), received AS (
 SELECT ts,extract_arg(arg_set_id,'chrome_graphics_pipeline.surface_frame_trace_id') AS token
 FROM slice WHERE name='Graphics.Pipeline'
 AND extract_arg(arg_set_id,'chrome_graphics_pipeline.step')='STEP_RECEIVE_COMPOSITOR_FRAME'
), drawn AS (
 SELECT a.int_value AS token,min(s.ts) AS first_use
 FROM slice s JOIN args a USING(arg_set_id)
 WHERE s.name='Graphics.Pipeline' AND a.key GLOB 'chrome_graphics_pipeline.aggregated_surface_frame_trace_ids*'
 GROUP BY a.int_value
)
SELECT n.token,n.ts/1000 AS submit_us,(n.ack_ts-n.ts)/1000 AS submit_to_ack_us,
 (n.ack_ts-r.ts)/1000 AS receive_to_ack_us,(n.ack_ts-d.first_use)/1000 AS ack_minus_first_use_us
FROM numbered n JOIN received r USING(token) LEFT JOIN drawn d USING(token)
WHERE NOT n.is_ack AND n.outstanding=1 AND n.next_ack AND NOT coalesce(n.second_ack,0)
AND r.ts BETWEEN n.ts AND n.ack_ts ORDER BY n.ts;
