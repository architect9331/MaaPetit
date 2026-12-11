// Persistent ScreenCaptureKit SCStream bridge for low-latency macOS window capture.
// Compiled only on macOS (14.0+) via client/src-tauri/build.rs.
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

#include <errno.h>
#include <math.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>

typedef struct MaaPetitSCStream MaaPetitSCStream;

@interface MaaPetitSCDelegate : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic, assign) MaaPetitSCStream *owner;
@end

struct MaaPetitSCStream {
    uint32_t window_id;
    int32_t target_short_side;
    pthread_mutex_t lock;
    pthread_cond_t cond;
    uint8_t *latest_bgr;
    size_t latest_cap;
    int32_t width;
    int32_t height;
    uint64_t frame_seq;
    int32_t stopped;
    // Owned exclusively by the serial capture queue; swapped into latest_bgr under lock.
    uint8_t *staging_bgr;
    size_t staging_cap;
    void *stream_ref;
    void *delegate_ref;
    void *queue_ref;
};

static int is_complete_frame(CMSampleBufferRef sampleBuffer) {
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    if (!attachments || CFArrayGetCount(attachments) == 0) {
        return 1;
    }
    CFDictionaryRef dict = (CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
    if (!dict) {
        return 1;
    }
    CFNumberRef statusRef = (CFNumberRef)CFDictionaryGetValue(dict, (__bridge const void *)SCStreamFrameInfoStatus);
    if (!statusRef) {
        return 1;
    }
    NSInteger status = [(__bridge NSNumber *)statusRef integerValue];
    return status == SCFrameStatusComplete;
}

@implementation MaaPetitSCDelegate

- (void)stream:(SCStream *)stream
    didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
                   ofType:(SCStreamOutputType)type {
    (void)stream;
    MaaPetitSCStream *owner = self.owner;
    if (!owner || type != SCStreamOutputTypeScreen) {
        return;
    }
    if (!CMSampleBufferIsValid(sampleBuffer) || !is_complete_frame(sampleBuffer)) {
        return;
    }
    CVImageBufferRef imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
    if (!imageBuffer) {
        return;
    }

    if (CVPixelBufferLockBaseAddress(imageBuffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        return;
    }

    int32_t w = (int32_t)CVPixelBufferGetWidth(imageBuffer);
    int32_t h = (int32_t)CVPixelBufferGetHeight(imageBuffer);
    size_t src_stride = CVPixelBufferGetBytesPerRow(imageBuffer);
    const uint8_t *base = (const uint8_t *)CVPixelBufferGetBaseAddress(imageBuffer);

    if (w <= 0 || h <= 0 || !base || src_stride < (size_t)w * 4) {
        CVPixelBufferUnlockBaseAddress(imageBuffer, kCVPixelBufferLock_ReadOnly);
        return;
    }

    size_t dst_stride = (size_t)w * 3;
    size_t needed = dst_stride * (size_t)h;
    if (owner->staging_cap < needed) {
        uint8_t *grown = (uint8_t *)realloc(owner->staging_bgr, needed);
        if (!grown) {
            CVPixelBufferUnlockBaseAddress(imageBuffer, kCVPixelBufferLock_ReadOnly);
            return;
        }
        owner->staging_bgr = grown;
        owner->staging_cap = needed;
    }

    uint8_t *dst = owner->staging_bgr;
    for (int32_t y = 0; y < h; y++) {
        const uint8_t *src_row = base + (size_t)y * src_stride;
        uint8_t *dst_row = dst + (size_t)y * dst_stride;
        for (int32_t x = 0; x < w; x++) {
            dst_row[0] = src_row[0];
            dst_row[1] = src_row[1];
            dst_row[2] = src_row[2];
            src_row += 4;
            dst_row += 3;
        }
    }

    CVPixelBufferUnlockBaseAddress(imageBuffer, kCVPixelBufferLock_ReadOnly);

    pthread_mutex_lock(&owner->lock);
    if (!owner->stopped) {
        uint8_t *old_latest = owner->latest_bgr;
        size_t old_cap = owner->latest_cap;
        owner->latest_bgr = owner->staging_bgr;
        owner->latest_cap = owner->staging_cap;
        owner->staging_bgr = old_latest;
        owner->staging_cap = old_cap;
        owner->width = w;
        owner->height = h;
        owner->frame_seq += 1;
        pthread_cond_broadcast(&owner->cond);
    }
    pthread_mutex_unlock(&owner->lock);
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    (void)stream;
    (void)error;
    MaaPetitSCStream *owner = self.owner;
    if (!owner) {
        return;
    }
    pthread_mutex_lock(&owner->lock);
    owner->stopped = 1;
    pthread_cond_broadcast(&owner->cond);
    pthread_mutex_unlock(&owner->lock);
}

@end

static void compute_capture_size(CGSize frameSize, int32_t targetShortSide, size_t *outW, size_t *outH) {
    double w = frameSize.width;
    double h = frameSize.height;
    if (w <= 0.0 || h <= 0.0) {
        *outW = 1280;
        *outH = 720;
        return;
    }
    if (targetShortSide > 0) {
        double shortSide = (w < h) ? w : h;
        double scale = (double)targetShortSide / shortSide;
        size_t sw = (size_t)llround(w * scale);
        size_t sh = (size_t)llround(h * scale);
        if (sw >= 2 && (sw & 1)) sw += 1;
        if (sh >= 2 && (sh & 1)) sh += 1;
        *outW = sw > 0 ? sw : 1280;
        *outH = sh > 0 ? sh : 720;
    } else {
        size_t sw = (size_t)llround(w);
        size_t sh = (size_t)llround(h);
        if (sw >= 2 && (sw & 1)) sw += 1;
        if (sh >= 2 && (sh & 1)) sh += 1;
        *outW = sw > 0 ? sw : 1280;
        *outH = sh > 0 ? sh : 720;
    }
}

MaaPetitSCStream *maapetit_scstream_create(uint32_t window_id, int32_t target_short_side) {
    @autoreleasepool {
        __block SCWindow *targetWindow = nil;
        dispatch_semaphore_t contentSem = dispatch_semaphore_create(0);
        [SCShareableContent getShareableContentExcludingDesktopWindows:YES
                                                   onScreenWindowsOnly:NO
                                                     completionHandler:^(SCShareableContent *content, NSError *error) {
            if (!error && content) {
                for (SCWindow *win in content.windows) {
                    if (win.windowID == window_id) {
                        targetWindow = win;
                        break;
                    }
                }
            }
            dispatch_semaphore_signal(contentSem);
        }];

        dispatch_time_t contentTimeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
        if (dispatch_semaphore_wait(contentSem, contentTimeout) != 0 || !targetWindow) {
            return NULL;
        }

        SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:targetWindow];
        SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
        size_t outW = 0, outH = 0;
        compute_capture_size(targetWindow.frame.size, target_short_side, &outW, &outH);
        config.width = outW;
        config.height = outH;
        config.pixelFormat = kCVPixelFormatType_32BGRA;
        config.minimumFrameInterval = CMTimeMake(1, 30);
        config.queueDepth = 2;
        config.showsCursor = NO;
        config.scalesToFit = YES;
        if (@available(macOS 13.0, *)) {
            config.capturesAudio = NO;
        }

        MaaPetitSCStream *state = (MaaPetitSCStream *)calloc(1, sizeof(MaaPetitSCStream));
        if (!state) {
            return NULL;
        }
        state->window_id = window_id;
        state->target_short_side = target_short_side;
        pthread_mutex_init(&state->lock, NULL);
        pthread_cond_init(&state->cond, NULL);

        MaaPetitSCDelegate *delegate = [[MaaPetitSCDelegate alloc] init];
        delegate.owner = state;

        dispatch_queue_attr_t attr = dispatch_queue_attr_make_with_qos_class(
            DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0
        );
        dispatch_queue_t queue = dispatch_queue_create("org.maapetit.scstream", attr);

        SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:delegate];
        NSError *addErr = nil;
        if (![stream addStreamOutput:delegate type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:&addErr]) {
            delegate.owner = NULL;
            pthread_cond_destroy(&state->cond);
            pthread_mutex_destroy(&state->lock);
            free(state);
            return NULL;
        }

        __block BOOL started = NO;
        dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
        [stream startCaptureWithCompletionHandler:^(NSError *error) {
            started = (error == nil);
            dispatch_semaphore_signal(startSem);
        }];
        dispatch_time_t startTimeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
        if (dispatch_semaphore_wait(startSem, startTimeout) != 0 || !started) {
            delegate.owner = NULL;
            [stream removeStreamOutput:delegate type:SCStreamOutputTypeScreen error:nil];
            dispatch_sync(queue, ^{});
            pthread_cond_destroy(&state->cond);
            pthread_mutex_destroy(&state->lock);
            free(state->latest_bgr);
            free(state->staging_bgr);
            free(state);
            return NULL;
        }

        state->stream_ref = (void *)CFBridgingRetain(stream);
        state->delegate_ref = (void *)CFBridgingRetain(delegate);
        state->queue_ref = (void *)CFBridgingRetain(queue);
        return state;
    }
}

int32_t maapetit_scstream_copy_latest(
    MaaPetitSCStream *state,
    uint8_t *dst,
    size_t dst_cap,
    int32_t *out_w,
    int32_t *out_h,
    size_t *out_needed,
    int32_t timeout_ms
) {
    if (!state) {
        return -1;
    }
    pthread_mutex_lock(&state->lock);
    if (state->frame_seq == 0 && !state->stopped && timeout_ms > 0) {
        struct timeval tv;
        gettimeofday(&tv, NULL);
        struct timespec ts;
        int64_t nsec = (int64_t)tv.tv_usec * 1000LL + (int64_t)timeout_ms * 1000000LL;
        ts.tv_sec = tv.tv_sec + (time_t)(nsec / 1000000000LL);
        ts.tv_nsec = (long)(nsec % 1000000000LL);
        while (state->frame_seq == 0 && !state->stopped) {
            int rc = pthread_cond_timedwait(&state->cond, &state->lock, &ts);
            if (rc == ETIMEDOUT) {
                break;
            }
        }
    }

    if (state->stopped) {
        pthread_mutex_unlock(&state->lock);
        return -1;
    }
    if (state->frame_seq == 0 || !state->latest_bgr || state->width <= 0 || state->height <= 0) {
        pthread_mutex_unlock(&state->lock);
        return 0;
    }

    size_t needed = (size_t)state->width * (size_t)state->height * 3;
    if (out_w) *out_w = state->width;
    if (out_h) *out_h = state->height;
    if (out_needed) *out_needed = needed;

    int32_t result = 2;
    if (dst && dst_cap >= needed) {
        memcpy(dst, state->latest_bgr, needed);
        result = 1;
    }
    pthread_mutex_unlock(&state->lock);
    return result;
}

void maapetit_scstream_destroy(MaaPetitSCStream *state) {
    if (!state) {
        return;
    }
    @autoreleasepool {
        pthread_mutex_lock(&state->lock);
        state->stopped = 1;
        pthread_cond_broadcast(&state->cond);
        pthread_mutex_unlock(&state->lock);

        SCStream *stream = state->stream_ref ? (SCStream *)CFBridgingRelease(state->stream_ref) : nil;
        MaaPetitSCDelegate *delegate = state->delegate_ref ? (MaaPetitSCDelegate *)CFBridgingRelease(state->delegate_ref) : nil;
        dispatch_queue_t queue = state->queue_ref ? (dispatch_queue_t)CFBridgingRelease(state->queue_ref) : nil;
        state->stream_ref = NULL;
        state->delegate_ref = NULL;
        state->queue_ref = NULL;

        if (delegate) {
            delegate.owner = NULL;
        }
        if (stream && delegate) {
            [stream removeStreamOutput:delegate type:SCStreamOutputTypeScreen error:nil];
        }
        if (stream) {
            dispatch_semaphore_t stopSem = dispatch_semaphore_create(0);
            [stream stopCaptureWithCompletionHandler:^(NSError *error) {
                (void)error;
                dispatch_semaphore_signal(stopSem);
            }];
            dispatch_time_t stopTimeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC));
            dispatch_semaphore_wait(stopSem, stopTimeout);
        }
        if (queue) {
            // Drain any in-flight callback before releasing buffers and struct.
            dispatch_sync(queue, ^{});
        }

        pthread_cond_destroy(&state->cond);
        pthread_mutex_destroy(&state->lock);
        free(state->latest_bgr);
        free(state->staging_bgr);
        free(state);
    }
}
