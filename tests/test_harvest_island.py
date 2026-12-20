from unittest.mock import patch

from maapetit.agent.harvest_vision import CreatureCatchObservation
from maapetit.agent.resident_harvest import ResidentHarvestCoordinator


def test_insect_action_and_recognition_are_distinct(tmp_path):
    coord = ResidentHarvestCoordinator(harvest_stats_on=False, root=tmp_path)
    with patch("maapetit.agent.debug_hud._send_packet") as send, patch.object(
        coord, "resolve_account_key", return_value=None
    ):
        coord.activity("insect")
        attempt = send.call_args.args[0]
        assert attempt["scene"] == "insect" and not attempt["caught"]
        assert "catches" not in attempt
        obs = CreatureCatchObservation("蝴蝶", "insect", "purple", is_new=True)
        coord._apply_observation(None, obs, None)
        event = send.call_args.args[0]
        assert event["caught"] and event["scene"] == "insect"
        assert event["top"] == [("蝴蝶", 1)]
        assert event["catches"] == event["purple"] == event["discoveries"] == 1
        assert "account_key" not in event
        coord.record_assist_fishing_reel(used_background=False)
        assert send.call_args.args[0]["scene"] == "fish"
        send.reset_mock()
        coord._apply_observation(None, obs, None, mode="upgrade")
        send.assert_not_called()
        coord.finish_all()
        assert send.call_args.args[0]["scene"] == "idle"


def test_shore_switch_keeps_separate_session_totals(tmp_path):
    coord = ResidentHarvestCoordinator(harvest_stats_on=False, root=tmp_path)
    with patch("maapetit.agent.debug_hud._send_packet") as send, patch.object(
        coord, "resolve_account_key", return_value=None
    ):
        insect = CreatureCatchObservation("蝴蝶", "insect", "purple")
        shore = CreatureCatchObservation("椰子螺", "shore", "gold", is_radiant=True)
        coord._apply_observation(None, insect, None)
        coord.activity("shore")
        assert send.call_args.args[0]["scene"] == "shore"
        assert not send.call_args.args[0]["caught"]
        coord._apply_observation(None, shore, None)
        result = send.call_args.args[0]
        assert result["scene"] == "shore" and result["caught"]
        assert result["top"] == [("椰子螺", 1)]
        assert result["catches"] == result["gold"] == result["radiant"] == 1
        assert not result["purple"]
        coord._apply_observation(None, insect, None, mode="upgrade")
        assert send.call_args.args[0] == result
        coord._apply_observation(None, insect, None)
        assert send.call_args.args[0]["top"] == [("蝴蝶", 2)]
        coord.finish_all()
