use crate::Result;
use std::{path::PathBuf, sync::mpsc::SyncSender};
use windows_capture::{
    capture::{Context, GraphicsCaptureApiHandler},
    encoder::{AudioSettingsBuilder, ContainerSettingsBuilder, VideoEncoder, VideoSettingsBuilder},
    frame::Frame,
    graphics_capture_api::InternalCaptureControl,
    monitor::Monitor,
    settings::{
        ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
        MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
    },
};

struct Recorder {
    video: Option<VideoEncoder>,
    times: Vec<i64>,
    ready: Option<SyncSender<()>>,
}
impl GraphicsCaptureApiHandler for Recorder {
    type Flags = (PathBuf, SyncSender<()>);
    type Error = Box<dyn std::error::Error + Send + Sync>;
    fn new(ctx: Context<Self::Flags>) -> Result<Self> {
        let monitor = Monitor::primary()?;
        let (path, ready) = ctx.flags;
        let video = VideoEncoder::new(
            VideoSettingsBuilder::new(monitor.width()?, monitor.height()?),
            AudioSettingsBuilder::default().disabled(true),
            ContainerSettingsBuilder::default(),
            path,
        )?;
        Ok(Self {
            video: Some(video),
            times: vec![],
            ready: Some(ready),
        })
    }
    fn on_frame_arrived(&mut self, frame: &mut Frame, _: InternalCaptureControl) -> Result<()> {
        let stamp = frame.timestamp().Duration;
        self.video.as_mut().unwrap().send_frame(frame)?;
        self.times.push(stamp);
        if let Some(tx) = self.ready.take() {
            tx.send(())?
        }
        Ok(())
    }
}

pub fn record<T>(path: PathBuf, run: impl FnOnce() -> Result<T>) -> Result<(T, Vec<i64>)> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let settings = Settings::new(
        Monitor::primary()?,
        CursorCaptureSettings::Default,
        DrawBorderSettings::Default,
        SecondaryWindowSettings::Default,
        MinimumUpdateIntervalSettings::Default,
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        (path, tx),
    );
    let control = Recorder::start_free_threaded(settings)?;
    let callback = control.callback();
    let result = rx
        .recv_timeout(std::time::Duration::from_secs(10))
        .map_err(Into::into)
        .and_then(|_| run());
    control.stop()?;
    let mut state = callback.lock();
    state.video.take().unwrap().finish()?;
    Ok((result?, std::mem::take(&mut state.times)))
}
