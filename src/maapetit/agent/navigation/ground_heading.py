"""Stationary heading from textured ground, relative to the first frame."""
from math import hypot

from maapetit.agent.coastal_pier_pose import PierPose, PierVoAnchor, get_coastal_pier_localizer
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.yaw_control import YawError, angle_delta


class GroundHeading:
    """Use the calibrated top-down projection only. No atlas position match is needed."""

    def __init__(self, *, refresh_deg: float = 4.0, accelerated: bool = False):
        self._refresh_deg = refresh_deg
        self._accelerated = accelerated
        self._localizer = get_coastal_pier_localizer()
        self._anchor: PierVoAnchor | None = None
        self._previous_anchor: PierVoAnchor | None = None

        self._limit = 3.5
        self._flow_count = 0
        self._samples = 0
        self._last: PierPose | None = None

    def step_limit(self) -> float:
        return self._limit

    def diagnostics(self) -> str:
        pose = self._last
        detail = "" if pose is None else f" source={pose.keyframe} inliers={pose.inliers}"
        return f"observations={self._samples} flow={self._flow_count} limit={self._limit:.1f}{detail}"

    def recheck(self, frame: Frame) -> float | None:
        """Fit a fresh frame against the anchor from before the disputed read."""
        if self._previous_anchor is None:
            return None
        self._anchor = self._previous_anchor
        return self(frame)

    def __call__(self, frame: Frame) -> float | None:
        localizer = self._localizer
        if localizer is None:
            raise YawError("projection_unavailable")
        pose, anchor = localizer.stationary_pose(
            frame, self._anchor, refresh_deg=self._refresh_deg, wide_flow=self._accelerated
        )
        if pose is None or anchor is None:
            return None
        if not pose.consistent_with_stationary_turn():
            raise YawError(
                f"position_changed_or_pose_inconsistent x={pose.x:+.1f} y={pose.y:+.1f} "
                f"scale={pose.scale:.3f} inliers={pose.inliers} source={pose.keyframe}"
            )
        self._samples += 1
        self._last = pose
        flow = pose.keyframe == "bidirectional_flow"
        self._flow_count += int(flow)
        shift = hypot(pose.x, pose.y)
        scale_error = abs(pose.scale - 1)
        if flow or pose.inliers < 24 or shift > 10 or scale_error > 0.04:
            limit = 3.5
        elif pose.inliers >= 40 and shift <= 6 and scale_error <= 0.025:
            limit = 9.5
        else:
            limit = 6.5
        if self._accelerated and not flow:
            if limit == 9.5:
                limit = 18.0
            elif limit == 6.5:
                limit = 14.0
        # Reserve room for any rotation since the last reference.
        offset = abs(angle_delta(pose.yaw_deg, anchor.pose.yaw_deg))
        if offset >= self._refresh_deg:
            raise YawError("segment_unavailable")
        self._limit = min(limit, (18.0 if self._accelerated else 9.5) - offset)
        self._previous_anchor = self._anchor
        self._anchor = anchor
        return pose.yaw_deg
