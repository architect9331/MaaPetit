-- Change the filter in hits to inspect a different subsystem.
WITH RECURSIVE walk(sample,ts,tid,thread,site,depth,func) AS (
 SELECT s.id,s.ts,t.tid,t.name,c.parent_id,c.depth,f.name
 FROM perf_sample s JOIN thread t USING(utid)
 JOIN stack_profile_callsite c ON c.id=s.callsite_id
 JOIN stack_profile_frame f ON f.id=c.frame_id
 UNION ALL
 SELECT w.sample,w.ts,w.tid,w.thread,c.parent_id,c.depth,f.name
 FROM walk w JOIN stack_profile_callsite c ON c.id=w.site
 JOIN stack_profile_frame f ON f.id=c.frame_id
), hits AS (
 SELECT sample FROM walk WHERE func LIKE '%DrawIndexed%' OR func LIKE '%SellerCodeStrip%'
 GROUP BY sample ORDER BY sample LIMIT 10
)
SELECT ts/1000 AS qpc_us, tid, thread, depth, func FROM walk
WHERE sample IN (SELECT sample FROM hits) ORDER BY ts, sample, depth;
