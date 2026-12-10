from __future__ import annotations

from pathlib import Path
import sys
import unittest

_SCRIPTS_DIR = str(Path(__file__).resolve().parents[1] / "scripts")
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

import tracking_issue_sync as tis


SAMPLE_218_BODY = """\
> 仓库里存在大量屎山，怎么办？

欢迎新建子 Issue / PR 并引用本追踪帖（`Part of #218`）。

## 子任务 / Sub-Issues

### Python Agent & Tests
- [ ] #215 — `refactor(fishing): typed ADTs`
- [ ] #216 — `refactor(tests,agent): follow-up to #215` *(in progress by @sssxks)*

### Rust Backend
- [ ] #238 — `fix: 清理 Rust 后端死代码`
"""


class FakeGitHubClient:
    def __init__(self, issues: dict[int, dict]) -> None:
        self.issues = {k: dict(v) for k, v in issues.items()}
        self.body_updates: list[tuple[int, str]] = []
        self.sub_issue_adds: list[tuple[int, int]] = []
        self.sub_issue_removes: list[tuple[int, int]] = []
        self.reactions: list[tuple[int, str]] = []
        self.comments: list[tuple[int, str]] = []
        self.sub_issue_add_result = "linked"

    def get_issue(self, number: int) -> dict:
        if number not in self.issues:
            raise tis.GitHubAPIError(404, "Not Found")
        return dict(self.issues[number])

    def update_issue_body(self, number: int, body: str) -> None:
        self.issues[number]["body"] = body
        self.body_updates.append((number, body))

    def list_open_issues(self) -> list[dict]:
        return [dict(v) for v in self.issues.values() if v.get("state") == "open"]

    def add_sub_issue(self, parent_number: int, sub_issue_id: int) -> str:
        self.sub_issue_adds.append((parent_number, sub_issue_id))
        return self.sub_issue_add_result

    def remove_sub_issue(self, parent_number: int, sub_issue_id: int) -> str:
        self.sub_issue_removes.append((parent_number, sub_issue_id))
        return "unlinked"

    def add_comment_reaction(self, comment_id: int, content: str) -> None:
        self.reactions.append((comment_id, content))

    def create_issue_comment(self, number: int, body: str) -> None:
        self.comments.append((number, body))


class TrackingReferenceParsingTests(unittest.TestCase):
    def test_extracts_real_world_and_multiform_references(self):
        body = """\
> 拟关联：Part of #218

Also tracked in https://github.com/architect9331/MaaPetit/issues/220 and #221.
Sub-issue of #222
Tracking: #223
Parent：#224
Fixes #999
Closes #998
Cross-repo: Part of https://github.com/other/repo/issues/300

Inline example should be ignored: `Part of #400`
<!-- Part of #401 -->
```markdown
Part of #402
```
"""
        refs = tis.extract_tracking_references(
            body,
            owner="architect9331",
            repo="MaaPetit",
            self_number=221,
        )
        self.assertEqual(refs, [218, 220, 222, 223, 224])

    def test_self_reference_in_tracking_issue_is_ignored(self):
        refs = tis.extract_tracking_references(
            SAMPLE_218_BODY + "\nPart of #218",
            owner="architect9331",
            repo="MaaPetit",
            self_number=218,
        )
        self.assertEqual(refs, [])

    def test_parse_commands_ignores_quotes_and_code_blocks(self):
        comment = """\
> /track #100
```
/track #101
```
/track #238 #244 https://github.com/architect9331/MaaPetit/pull/250
/untrack #215
/track-sync
"""
        cmds = tis.parse_commands(comment, owner="architect9331", repo="MaaPetit")
        self.assertEqual(
            cmds,
            [
                tis.Command("track", (238, 244, 250)),
                tis.Command("untrack", (215,)),
                tis.Command("sync", ()),
            ],
        )


class TrackingBodyMutationTests(unittest.TestCase):
    def test_updates_existing_manual_item_without_clobbering_notes_or_secondary_refs(self):
        item_215 = tis.TrackedItem(215, 10215, "refactor(fishing): typed ADTs", True, False, "sssxks")
        updated = tis.upsert_item_in_body(
            SAMPLE_218_BODY,
            item_215,
            owner="architect9331",
            repo="MaaPetit",
        )
        self.assertIn("- [x] #215 — `refactor(fishing): typed ADTs`", updated)
        # Line for #216 mentions #215 in its title and must remain unchecked.
        self.assertIn("- [ ] #216 — `refactor(tests,agent): follow-up to #215` *(in progress by @sssxks)*", updated)
        self.assertNotIn(tis.AUTO_START, updated)

    def test_appends_new_item_in_auto_block_and_deduplicates_when_moved_manually(self):
        item_244 = tis.TrackedItem(
            244,
            10244,
            "fix: `refactor(agent): 删除遗留定义`",
            False,
            False,
            "yayoinoyume",
        )
        body_with_auto = tis.upsert_item_in_body(
            SAMPLE_218_BODY,
            item_244,
            owner="architect9331",
            repo="MaaPetit",
        )
        self.assertIn(tis.AUTO_START, body_with_auto)
        self.assertIn(tis.DEFAULT_AUTO_HEADING, body_with_auto)
        self.assertIn("- [ ] #244 — fix: `refactor(agent): 删除遗留定义` (@yayoinoyume)", body_with_auto)

        # Simulate maintainer copying #244 into a manual section while forgetting to remove it from auto block.
        body_duplicated = body_with_auto.replace(
            "### Rust Backend",
            "- [ ] #244 — `refactor(agent): 删除遗留定义` *(verified)*\n\n### Rust Backend",
        )
        closed_244 = tis.TrackedItem(244, 10244, item_244.title, True, False, "yayoinoyume")
        cleaned = tis.upsert_item_in_body(
            body_duplicated,
            closed_244,
            owner="architect9331",
            repo="MaaPetit",
        )
        self.assertEqual(cleaned.count("#244"), 1)
        self.assertIn("- [x] #244 — `refactor(agent): 删除遗留定义` *(verified)*", cleaned)
        # Default empty auto block is removed cleanly.
        self.assertNotIn(tis.AUTO_START, cleaned)

    def test_custom_empty_marker_block_is_preserved_on_remove(self):
        custom = (
            "## Backlog\n"
            f"{tis.AUTO_START}\n"
            "- [ ] #245 — remove scipy (@yayoinoyume)\n"
            f"{tis.AUTO_END}\n"
        )
        after = tis.remove_item_from_body(custom, 245, owner="architect9331", repo="MaaPetit")
        self.assertNotIn("#245", after)
        self.assertIn(tis.AUTO_START, after)
        self.assertIn(tis.AUTO_END, after)


class TrackingEventOrchestrationTests(unittest.TestCase):
    def _base_issues(self) -> dict[int, dict]:
        return {
            218: {
                "number": 218,
                "id": 900218,
                "title": "Tracking: AI 屎山重构",
                "state": "open",
                "labels": [],
                "user": {"login": "sssxks"},
                "author_association": "CONTRIBUTOR",
                "body": SAMPLE_218_BODY,
            },
            215: {
                "number": 215,
                "id": 900215,
                "title": "refactor(fishing): typed ADTs",
                "state": "closed",
                "labels": [],
                "user": {"login": "sssxks"},
                "author_association": "CONTRIBUTOR",
                "body": "Part of #218",
            },
            216: {
                "number": 216,
                "id": 900216,
                "title": "refactor(tests,agent): follow-up to #215",
                "state": "open",
                "labels": [],
                "user": {"login": "sssxks"},
                "author_association": "CONTRIBUTOR",
                "body": "Part of #218",
            },
            238: {
                "number": 238,
                "id": 900238,
                "title": "fix: 清理 Rust 后端死代码",
                "state": "open",
                "labels": [{"name": "enhancement"}],
                "user": {"login": "yayoinoyume"},
                "author_association": "CONTRIBUTOR",
                "body": "> 拟关联：Part of #218",
            },
        }

    def test_contributor_opening_issue_links_checklist_and_native_sub_issue(self):
        issues = self._base_issues()
        new_issue = {
            "number": 245,
            "id": 900245,
            "title": "fix: 移除未使用的 scipy",
            "state": "open",
            "labels": [],
            "user": {"login": "yayoinoyume"},
            "author_association": "CONTRIBUTOR",
            "body": "Part of #218",
        }
        issues[245] = new_issue
        client = FakeGitHubClient(issues)

        tis.handle_issue_or_pr_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            event_name="issues",
            payload={"action": "opened", "issue": new_issue},
        )

        self.assertIn("- [ ] #245 — fix: 移除未使用的 scipy (@yayoinoyume)", client.issues[218]["body"])
        self.assertEqual(client.sub_issue_adds, [(218, 900245)])

    def test_untrusted_author_cannot_auto_link_until_contributor_approves_via_command(self):
        issues = self._base_issues()
        external_issue = {
            "number": 260,
            "id": 900260,
            "title": "refactor: clean up helper",
            "state": "open",
            "labels": [],
            "user": {"login": "newcomer"},
            "author_association": "NONE",
            "body": "Part of #218",
        }
        issues[260] = external_issue
        client = FakeGitHubClient(issues)

        tis.handle_issue_or_pr_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            event_name="issues",
            payload={"action": "opened", "issue": external_issue},
        )
        self.assertEqual(client.body_updates, [])
        self.assertEqual(client.sub_issue_adds, [])

        # Untrusted user commenting /track gets ignored silently.
        tis.handle_issue_comment_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            payload={
                "issue": external_issue,
                "comment": {
                    "id": 1001,
                    "body": "/track #218",
                    "user": {"login": "newcomer", "type": "User"},
                    "author_association": "NONE",
                },
            },
        )
        self.assertEqual(client.body_updates, [])
        self.assertEqual(client.reactions, [])
        self.assertEqual(client.comments, [])

        # Contributor comments bare /track on #260 -> reads Part of #218 and links it.
        tis.handle_issue_comment_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            payload={
                "issue": external_issue,
                "comment": {
                    "id": 1002,
                    "body": "/track",
                    "user": {"login": "yayoinoyume", "type": "User"},
                    "author_association": "CONTRIBUTOR",
                },
            },
        )
        self.assertIn("- [ ] #260 — refactor: clean up helper (@newcomer)", client.issues[218]["body"])
        self.assertEqual(client.sub_issue_adds, [(218, 900260)])
        self.assertEqual(client.reactions, [(1002, "rocket")])

    def test_pr_closed_unmerged_stays_unchecked_and_merged_checks_box(self):
        issues = self._base_issues()
        pr_payload = {
            "number": 270,
            "id": 900270,
            "title": "refactor(rust): drop dead code",
            "state": "open",
            "merged": False,
            "user": {"login": "yayoinoyume"},
            "author_association": "CONTRIBUTOR",
            "body": "Part of #218",
        }
        client = FakeGitHubClient(issues)

        # PR opened -> added with (PR) tag, no native sub-issue call.
        tis.handle_issue_or_pr_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            event_name="pull_request_target",
            payload={"action": "opened", "pull_request": pr_payload},
        )
        self.assertIn("- [ ] #270 (PR) — refactor(rust): drop dead code (@yayoinoyume)", client.issues[218]["body"])
        self.assertEqual(client.sub_issue_adds, [])

        # PR closed without merging -> stays [ ].
        unmerged_pr = {**pr_payload, "state": "closed", "merged": False}
        tis.handle_issue_or_pr_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            event_name="pull_request_target",
            payload={"action": "closed", "pull_request": unmerged_pr},
        )
        self.assertIn("- [ ] #270 (PR) — refactor(rust): drop dead code (@yayoinoyume)", client.issues[218]["body"])

        # PR merged -> becomes [x].
        merged_pr = {**pr_payload, "state": "closed", "merged": True}
        tis.handle_issue_or_pr_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            event_name="pull_request_target",
            payload={"action": "closed", "pull_request": merged_pr},
        )
        self.assertIn("- [x] #270 (PR) — refactor(rust): drop dead code (@yayoinoyume)", client.issues[218]["body"])

    def test_closing_manually_linked_issue_without_body_ref_updates_checkbox(self):
        issues = self._base_issues()
        # Issue #238 has NO reference to #218 in its body, only listed in #218.
        issues[238]["body"] = "Standalone description"
        closed_238 = {**issues[238], "state": "closed"}
        issues[238] = closed_238
        client = FakeGitHubClient(issues)

        tis.handle_issue_or_pr_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            event_name="issues",
            payload={"action": "closed", "issue": closed_238},
        )
        self.assertIn("- [x] #238 — `fix: 清理 Rust 后端死代码`", client.issues[218]["body"])

    def test_track_sync_and_untrack_commands_on_tracking_issue(self):
        issues = self._base_issues()
        issues[245] = {
            "number": 245,
            "id": 900245,
            "title": "fix: 移除未使用的 scipy",
            "state": "open",
            "labels": [],
            "user": {"login": "yayoinoyume"},
            "author_association": "CONTRIBUTOR",
            "body": "Part of #218",
        }
        client = FakeGitHubClient(issues)

        # /track-sync refreshes #215 (closed -> [x]), attaches sub-issues, and discovers #245.
        tis.handle_issue_comment_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            payload={
                "issue": issues[218],
                "comment": {
                    "id": 2001,
                    "body": "/track-sync",
                    "user": {"login": "sssxks", "type": "User"},
                    "author_association": "CONTRIBUTOR",
                },
            },
        )
        body = client.issues[218]["body"]
        self.assertIn("- [x] #215 — `refactor(fishing): typed ADTs`", body)
        self.assertIn("- [ ] #245 — fix: 移除未使用的 scipy (@yayoinoyume)", body)
        self.assertEqual(
            client.sub_issue_adds,
            [(218, 900215), (218, 900216), (218, 900238), (218, 900245)],
        )
        self.assertEqual(client.reactions, [(2001, "rocket")])

        # /untrack #245 removes #245 from checklist and unlinks native sub-issue.
        tis.handle_issue_comment_event(
            client,
            owner="architect9331",
            repo="MaaPetit",
            payload={
                "issue": client.issues[218],
                "comment": {
                    "id": 2002,
                    "body": "/untrack #245",
                    "user": {"login": "yayoinoyume", "type": "User"},
                    "author_association": "CONTRIBUTOR",
                },
            },
        )
        self.assertNotIn("#245", client.issues[218]["body"])
        self.assertNotIn(tis.AUTO_START, client.issues[218]["body"])
        self.assertEqual(client.sub_issue_removes, [(218, 900245)])
        self.assertEqual(client.reactions, [(2001, "rocket"), (2002, "rocket")])

    def test_is_tracking_issue_by_title_or_label_rejects_prs(self):
        self.assertTrue(tis.is_tracking_issue({"title": "Tracking: refactor", "labels": []}))
        self.assertTrue(tis.is_tracking_issue({"title": "[tracking] cleanup", "labels": []}))
        self.assertTrue(tis.is_tracking_issue({"title": "技术债总览", "labels": [{"name": "tracking"}]}))
        self.assertFalse(tis.is_tracking_issue({"title": "fix: bug", "labels": []}))
        self.assertFalse(
            tis.is_tracking_issue(
                {"title": "Tracking: PR", "labels": [{"name": "tracking"}], "pull_request": {"url": "..."}}
            )
        )


if __name__ == "__main__":
    unittest.main()
