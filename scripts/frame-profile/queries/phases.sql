-- Entire trace, including work outside BeginMainFrame. Do not add overlapping slices.
SELECT t.name AS thread, s.name, COUNT(*) AS events, ROUND(SUM(s.dur)/1e6,3) AS inclusive_ms
FROM slice s JOIN thread_track tt ON tt.id=s.track_id JOIN thread t USING(utid)
WHERE s.name IN ('ProxyMain::BeginMainFrame','UpdateLayoutTree','Layout','PrePaint','Paint','Layerize',
 'FunctionCall','EventDispatch','RasterTask','GpuRasterBuffer::Playback','Display::DrawAndSwap',
 'RasterDecoderImpl::DoRasterCHROMIUM','GPUTask','DirectRenderer::DrawRenderPass','SkiaOutputSurfaceImplOnGpu::FinishPaintRenderPass')
AND NOT EXISTS (SELECT 1 FROM ancestor_slice(s.id) a WHERE a.name=s.name)
GROUP BY t.name,s.name ORDER BY inclusive_ms DESC;
