"""Stationary yaw calibration, relative ground turns and line comparison."""
from collections.abc import Callable
from dataclasses import asdict
import json
from math import hypot
from time import monotonic

import cv2

from maa.custom_action import CustomAction

from maapetit.agent.coastal_pier_pose import PierPose, PierVoAnchor, get_coastal_pier_localizer
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.navigation.ground_heading import GroundHeading
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.yaw_control import YawController, YawError, YawTrial, angle_delta
from maapetit.agent.navigation.yaw_profile import YawProfile, load_yaw_profile, publish_yaw_profile
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import TaskStopped, active_session


def _lock_top_down(runtime: Runtime, guard: Callable[[], None], generation: int | None) -> None:
    """Drive pitch into its stop, then verify by lifting and returning."""
    def move(dy: int) -> None:
        guard()
        if not runtime.relative_camera(0, dy, expected_generation=generation):
            raise YawError("pitch_input_rejected")
        guard()

    def sample() -> Frame:
        runtime.sleep(0.20)
        guard()
        frame = runtime.capture()
        guard()
        if frame is None:
            raise YawError("pitch_frame_unavailable")
        # Compare stationary ground away from the top HUD and character.
        h, w = frame.shape[:2]
        region = frame[h // 4:3 * h // 4, w // 4:3 * w // 4].copy()
        region[:, region.shape[1] // 3:2 * region.shape[1] // 3] = 0
        return cv2.resize(cv2.cvtColor(region, cv2.COLOR_BGR2GRAY), (96, 54), interpolation=cv2.INTER_AREA)

    def distance(first: Frame, second: Frame) -> float:
        return cv2.mean(cv2.absdiff(first, second))[0]

    for _ in range(7):
        move(200)
        runtime.sleep(0.03)
    endpoint = sample()
    move(200)
    stopped = sample()
    if distance(endpoint, stopped) > 2.5:
        raise YawError("pitch_limit_unconfirmed")
    move(-200)
    lifted = sample()
    move(200)
    move(200)
    returned = sample()
    if distance(stopped, lifted) < 4.0 or distance(stopped, returned) > 2.5:
        raise YawError("pitch_limit_unconfirmed")


def _profile_summary(profile: YawProfile) -> str:
    return f"{profile.name}，X+ {profile.positive:.3f}、X− {profile.negative:.3f} 输入单位/度"


@agent_action("maapetit.yaw_calibration")
class YawCalibrationAction(CustomAction):
    def run(self, context, argv) -> bool:
        runtime = Runtime(context)
        adapter = runtime._foreground_input()
        session = active_session()
        # The desktop can still have focus immediately after Start is clicked.
        runtime._foreground_guard(require_foreground=True)
        generation = session.generation if session else None
        localizer = get_coastal_pier_localizer()
        if localizer is None:
            runtime.log("水平校准失败：码头图集不可用。")
            return False
        references: list[PierVoAnchor] = []
        observations = []

        def guard() -> None:
            if runtime.stopped:
                raise TaskStopped("水平校准已停止。")
            if not adapter.foreground() or (session and session.generation != generation):
                raise YawError("focus_lost")

        try:
            _lock_top_down(runtime, guard, generation)
        except YawError as error:
            runtime.log(f"无法确认最高俯角（{error}），水平校准已停止。")
            return False
        runtime.log("已确认最高俯角，正在测量双向水平灵敏度。")

        def read_pose() -> tuple[PierPose, Frame]:
            for attempt in range(3):
                if attempt:
                    runtime.sleep(0.12)
                guard()
                frame = runtime.capture()
                guard()
                reference = references[-1] if references else None
                pose, anchor = localizer.stationary_pose(frame, reference)
                if pose is None or anchor is None:
                    continue
                if not pose.consistent_with_stationary_turn():
                    raise YawError("position_changed_or_pose_inconsistent")
                if not references:
                    references.append(anchor)
                observations.append({**asdict(pose), "segment": len(references) - 1,
                                     "retries": attempt})
                return pose, frame
            raise YawError("session_reference_lost")

        def read() -> float:
            first, _ = read_pose()
            runtime.sleep(0.12)
            second, frame = read_pose()
            if abs(angle_delta(second.yaw_deg, first.yaw_deg)) > 1:
                raise YawError("camera_not_settled")
            if hypot(second.x - first.x, second.y - first.y) > 12:
                raise YawError("position_changed_or_pose_inconsistent")
            # On return, unwind the same references. Verify home against the
            # original image even when the outbound leg needed several segments.
            heading = second.yaw_deg
            while len(references) > 1 and abs(heading) <= abs(references[-1].pose.yaw_deg) - 2:
                previous, _ = localizer.stationary_pose(frame, references[-2])
                if (previous is None or abs(angle_delta(previous.yaw_deg, heading)) > 2.5
                        or not previous.consistent_with_stationary_turn()):
                    raise YawError("return_reference_disagrees")
                references.pop()
                heading = previous.yaw_deg
                observations.append({**asdict(previous), "segment": len(references) - 1,
                                     "return_check": True})
            if len(references) > 1 and abs(heading) <= 2.5:
                raise YawError("origin_unconfirmed")
            if abs(angle_delta(heading, references[-1].pose.yaw_deg)) >= 5:
                if len(references) >= 10:
                    raise YawError("segment_limit")
                segment = localizer.stationary_reference(frame, second)
                if segment is None:
                    raise YawError("segment_unavailable")
                references.append(segment)
            return heading

        def send(dx: int) -> bool:
            guard()
            sent = runtime.relative_camera(dx, 0, expected_generation=generation)
            guard()
            if sent:
                runtime.sleep(0.24)
            return sent

        trial = YawTrial(read, send)
        report = trial.run()
        runtime.log(json.dumps({"observations": observations}), detail=True)
        runtime.log(json.dumps(asdict(report), ensure_ascii=False), detail=True)
        if report.failure:
            runtime.log(f"水平校准未通过（{report.failure}），已尝试 {report.pulses} 次输入。")
            return False

        try:
            profile = publish_yaw_profile(asdict(report), max_dx=trial.max_dx,
                                          min_inliers=min(p["inliers"] for p in observations),
                                          check_active=guard)
        except (OSError, ValueError, YawError) as error:
            runtime.log(f"水平校准未发布（{error}）。")
            return False
        runtime.log(f"已保存本机双向水平校准（{_profile_summary(profile)}）。")
        return True


@agent_action("maapetit.stationary_turn")
class StationaryTurnAction(CustomAction):
    """One relative turn, with no route, movement, pitch change or calibration write."""

    def run(self, context, argv) -> bool:
        runtime = Runtime(context)
        try:
            params = parse_custom_param(argv.custom_action_param)
            raw = params["degrees"]
            if isinstance(raw, bool):
                raise ValueError
            degrees = float(raw)
            if not 1 <= abs(degrees) <= 180:
                raise ValueError
        except (KeyError, ValueError, TypeError, OverflowError):
            runtime.log("请填写 1 至 180 度的转角，向左用负数。")
            return False
        revision = params.get("revision", "R10")
        if revision not in ("R5", "R6", "R7", "R8", "R9", "R10"):
            return False
        try:
            profile = load_yaw_profile()
        except YawError as error:
            runtime.log(str(error))
            return False
        runtime.log(f"已加载本机双向水平校准（{_profile_summary(profile)}）。")
        return _run_stationary_turn(runtime, revision, degrees, profile)


def _run_stationary_turn(runtime: Runtime, revision: str, degrees: float, profile: YawProfile) -> bool:
    sensor = GroundHeading(refresh_deg=2.0, accelerated=revision != "R5")
    mode = {"R5": "tracking", "R6": "compensated", "R7": "confirmed", "R8": "paced", "R9": "rechecked", "R10": "balanced"}[revision]
    started = monotonic()
    try:
        runtime.log(f"{revision} target={degrees:+.1f}", detail=True)
        runtime._foreground_guard(require_foreground=True)
        controller = YawController(runtime, runtime._foreground_input(), profile, sensor, mode=mode,
                                   step_limit=sensor.step_limit,
                                   recheck=sensor.recheck if revision in ("R9", "R10") else None)
        started = monotonic()
        result = controller.turn_by(degrees)
        runtime.sleep(0.18)
        check = controller.verify(result.heading - result.error)
    except YawError as error:
        runtime.log(f"原地转向未确认（{error}），已停止输入。")
        return False
    finally:
        runtime.log(f"{revision} elapsed={monotonic() - started:.3f}s {sensor.diagnostics()}", detail=True)
    runtime.log(f"目标 {degrees:+.1f}°，估计转角 {result.travel:+.2f}°，停稳偏差 {check:+.2f}°。")
    return True


@agent_action("maapetit.stationary_turn_compare")
class StationaryTurnCompareAction(CustomAction):
    """Run the agreed six-round R10/R9 crossover on the current ground."""

    def run(self, context, argv) -> bool:
        runtime = Runtime(context)
        runtime._foreground_guard(require_foreground=True)
        adapter = runtime._foreground_input()
        try:
            profile = load_yaw_profile()
        except YawError as error:
            runtime.log(str(error))
            return False
        runtime.log(f"已加载本机双向水平校准（{_profile_summary(profile)}）。")
        rounds = (("R10", -90), ("R9", -90), ("R10", 90),
                  ("R9", 90), ("R10", -90), ("R9", -90))
        for round_no, (first, angle) in enumerate(rounds, start=1):
            second = "R9" if first == "R10" else "R10"
            trials = ((first, angle), (first, -angle), (second, angle), (second, -angle))
            for sample, (revision, degrees) in enumerate(trials, start=1):
                if runtime.stopped:
                    raise TaskStopped("六轮转向对照已停止。")
                if not adapter.foreground():
                    runtime.log(f"第 {round_no} 轮第 {sample} 次前失去游戏前台，已停止。")
                    return False
                runtime.log(f"第 {round_no}/6 轮第 {sample}/4 次 · {revision} {degrees:+d}°")
                if not _run_stationary_turn(runtime, revision, degrees, profile):
                    runtime.log(f"第 {round_no} 轮第 {sample} 次失败，已结束对照。")
                    return False
        runtime.log("R10／R9 实机对照已完成，6 轮共 24 次。")
        return True
