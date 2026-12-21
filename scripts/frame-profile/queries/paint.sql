-- Inclusive times. Nested image and paint intervals overlap.
SELECT name, substr(extract_arg(arg_set_id, 'debug.data.nodeName'),1,100) AS node,
 substr(extract_arg(arg_set_id, 'debug.data.url'),1,64) AS resource,
 COUNT(*) AS events, ROUND(SUM(dur)/1e6,3) AS inclusive_ms
FROM slice WHERE name IN ('Paint', 'PaintImage')
GROUP BY name,node,resource ORDER BY events DESC LIMIT 40;
