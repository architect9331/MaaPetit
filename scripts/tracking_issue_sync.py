"""Synchronize GitHub tracking issues with linked sub-issues and pull requests.

Uses only the Python standard library so it runs directly inside GitHub Actions
without installing third-party dependencies.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import sys
from typing import Any, Protocol
import urllib.error
import urllib.parse
import urllib.request

AUTO_START = "<!-- tracking-issue-sync:start -->"
AUTO_END = "<!-- tracking-issue-sync:end -->"
DEFAULT_AUTO_HEADING = "### 自动关联 / Auto-Linked"

TRUSTED_ASSOCIATIONS = frozenset({"OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR"})

TRACKING_TITLE_RE = re.compile(r"^\s*(?:\[tracking\]|tracking\s*[:：])", re.IGNORECASE)

_FENCED_CODE_RE = re.compile(r"(?m)^[ \t]*(```|~~~).*?^[ \t]*\1[ \t]*$", re.DOTALL)
_INLINE_CODE_RE = re.compile(r"`[^`\n]+`")
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)

_ISSUE_TOKEN_PATTERN = (
    r"(?:#(?P<num>\d+)"
    r"|https?://github\.com/(?P<owner>[^/\s]+)/(?P<repo>[^/\s]+)/(?P<kind>issues|pull)/(?P<url_num>\d+))"
)
_ISSUE_TOKEN_RE = re.compile(_ISSUE_TOKEN_PATTERN, re.IGNORECASE)

_TRACKING_DIRECTIVE_RE = re.compile(
    r"(?i)(?<![A-Za-z0-9_])(?:part\s+of|sub-?issue\s+of|tracked\s+(?:in|by)|tracking|parent)\s*[:：]?\s*"
    r"(?P<refs>(?:(?:#\d+|https?://github\.com/[^/\s]+/[^/\s]+/issues/\d+)(?:\s*(?:,|、|&|and)\s*)?)+)"
)

_CHECKLIST_LINE_RE = re.compile(r"^(?P<prefix>\s*[-*]\s+\[)(?P<mark>[ xX])(?P<suffix>\]\s+)(?P<rest>.*)$")

_LEADING_REF_RE = re.compile(
    r"^(?:[*_`~]*)"
    r"(?:"
    r"#(?P<num>\d+)"
    r"|\[#(?P<link_num>\d+)\]\(https?://github\.com/(?P<link_owner>[^/\s]+)/(?P<link_repo>[^/\s]+)/(?:issues|pull)/\d+[^\s)]*\)"
    r"|https?://github\.com/(?P<url_owner>[^/\s]+)/(?P<url_repo>[^/\s]+)/(?:issues|pull)/(?P<url_num>\d+)"
    r")"
    r"(?:[*_`~]*)(?=$|[\s—–\-:：(\[,./])",
    re.IGNORECASE,
)

_COMMAND_LINE_RE = re.compile(
    r"^\s*/(?P<cmd>track-sync|sync-tracking|untrack|track)(?:\s+(?P<args>.*))?$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class TrackedItem:
    number: int
    issue_id: int
    title: str
    is_done: bool
    is_pr: bool
    author: str


@dataclass(frozen=True)
class Command:
    action: str  # "track" | "untrack" | "sync"
    targets: tuple[int, ...]


class GitHubClientProtocol(Protocol):
    def get_issue(self, number: int) -> dict[str, Any]: ...
    def update_issue_body(self, number: int, body: str) -> None: ...
    def list_open_issues(self) -> list[dict[str, Any]]: ...
    def add_sub_issue(self, parent_number: int, sub_issue_id: int) -> str: ...
    def remove_sub_issue(self, parent_number: int, sub_issue_id: int) -> str: ...
    def add_comment_reaction(self, comment_id: int, content: str) -> None: ...
    def create_issue_comment(self, number: int, body: str) -> None: ...


class GitHubAPIError(RuntimeError):
    def __init__(self, status: int, message: str, payload: Any = None) -> None:
        super().__init__(f"GitHub API HTTP {status}: {message}")
        self.status = status
        self.payload = payload


class GitHubClient:
    """Minimal GitHub REST API client using urllib and GITHUB_TOKEN."""

    def __init__(
        self,
        owner: str,
        repo: str,
        token: str,
        *,
        api_url: str = "https://api.github.com",
    ) -> None:
        self.owner = owner
        self.repo = repo
        self.token = token
        self.api_url = api_url.rstrip("/")

    def _request(
        self,
        method: str,
        path: str,
        *,
        body: dict[str, Any] | None = None,
    ) -> tuple[int, Any]:
        url = f"{self.api_url}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "MaaPetit-Tracking-Issue-Sync",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, json.loads(raw) if raw else None
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                payload = json.loads(raw) if raw else None
            except json.JSONDecodeError:
                payload = raw
            msg = payload.get("message", raw) if isinstance(payload, dict) else str(payload)
            raise GitHubAPIError(exc.code, msg, payload) from exc

    def get_issue(self, number: int) -> dict[str, Any]:
        _, data = self._request("GET", f"/repos/{self.owner}/{self.repo}/issues/{number}")
        return data

    def update_issue_body(self, number: int, body: str) -> None:
        self._request(
            "PATCH",
            f"/repos/{self.owner}/{self.repo}/issues/{number}",
            body={"body": body},
        )

    def list_open_issues(self) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for page in range(1, 11):
            query = urllib.parse.urlencode({"state": "open", "per_page": 100, "page": page})
            _, batch = self._request("GET", f"/repos/{self.owner}/{self.repo}/issues?{query}")
            if not batch:
                break
            results.extend(batch)
            if len(batch) < 100:
                break
        return results

    def add_sub_issue(self, parent_number: int, sub_issue_id: int) -> str:
        try:
            self._request(
                "POST",
                f"/repos/{self.owner}/{self.repo}/issues/{parent_number}/sub_issues",
                body={"sub_issue_id": int(sub_issue_id)},
            )
            return "linked"
        except GitHubAPIError as exc:
            if exc.status == 422:
                return f"skipped_422:{exc}"
            if exc.status in (403, 404):
                return f"unavailable_{exc.status}:{exc}"
            raise

    def remove_sub_issue(self, parent_number: int, sub_issue_id: int) -> str:
        try:
            self._request(
                "DELETE",
                f"/repos/{self.owner}/{self.repo}/issues/{parent_number}/sub_issue",
                body={"sub_issue_id": int(sub_issue_id)},
            )
            return "unlinked"
        except GitHubAPIError as exc:
            if exc.status in (403, 404, 422):
                return f"skipped_{exc.status}:{exc}"
            raise

    def add_comment_reaction(self, comment_id: int, content: str) -> None:
        try:
            self._request(
                "POST",
                f"/repos/{self.owner}/{self.repo}/issues/comments/{comment_id}/reactions",
                body={"content": content},
            )
        except GitHubAPIError as exc:
            print(f"[warn] failed to add reaction {content!r} to comment {comment_id}: {exc}")

    def create_issue_comment(self, number: int, body: str) -> None:
        self._request(
            "POST",
            f"/repos/{self.owner}/{self.repo}/issues/{number}/comments",
            body={"body": body},
        )


def strip_non_prose(text: str) -> str:
    """Remove fenced code blocks, inline code spans, and HTML comments."""
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = _FENCED_CODE_RE.sub("", cleaned)
    cleaned = _HTML_COMMENT_RE.sub("", cleaned)
    cleaned = _INLINE_CODE_RE.sub("", cleaned)
    return cleaned


def is_pull_request_issue(issue: dict[str, Any]) -> bool:
    return bool(issue.get("pull_request"))


def is_tracking_issue(issue: dict[str, Any]) -> bool:
    """Return True if an issue is a designated tracking issue (not a PR)."""
    if is_pull_request_issue(issue):
        return False
    labels = issue.get("labels") or []
    for label in labels:
        name = label.get("name", "") if isinstance(label, dict) else str(label)
        if name.strip().lower() == "tracking":
            return True
    title = str(issue.get("title") or "")
    return TRACKING_TITLE_RE.search(title) is not None


def is_actor_authorized(
    actor_login: str | None,
    author_association: str | None,
    tracking_issue: dict[str, Any],
) -> bool:
    """Allow trusted repo contributors/maintainers or the tracking issue's own author."""
    assoc = (author_association or "").upper()
    if assoc in TRUSTED_ASSOCIATIONS:
        return True
    owner_login = ((tracking_issue.get("user") or {}).get("login") or "").lower()
    return bool(actor_login and owner_login and actor_login.lower() == owner_login)


def item_from_issue_dict(issue: dict[str, Any]) -> TrackedItem:
    pr_info = issue.get("pull_request")
    is_pr = bool(pr_info)
    if is_pr:
        if "merged" in issue:
            is_done = bool(issue["merged"])
        elif isinstance(pr_info, dict) and "merged_at" in pr_info:
            is_done = bool(pr_info["merged_at"])
        else:
            is_done = issue.get("state") == "closed"
    else:
        is_done = issue.get("state") == "closed"
    return TrackedItem(
        number=int(issue["number"]),
        issue_id=int(issue["id"]),
        title=str(issue.get("title") or ""),
        is_done=is_done,
        is_pr=is_pr,
        author=str((issue.get("user") or {}).get("login") or "unknown"),
    )


def item_from_pr_payload(pr: dict[str, Any]) -> TrackedItem:
    return TrackedItem(
        number=int(pr["number"]),
        issue_id=int(pr["id"]),
        title=str(pr.get("title") or ""),
        is_done=bool(pr.get("merged") or pr.get("merged_at")),
        is_pr=True,
        author=str((pr.get("user") or {}).get("login") or "unknown"),
    )


def extract_tracking_references(
    body: str | None,
    *,
    owner: str,
    repo: str,
    self_number: int | None = None,
) -> list[int]:
    """Extract unique tracking issue numbers referenced via 'Part of #N' etc."""
    if not body:
        return []
    cleaned = strip_non_prose(body)
    found: list[int] = []
    seen: set[int] = set()
    for match in _TRACKING_DIRECTIVE_RE.finditer(cleaned):
        refs_text = match.group("refs")
        for token in _ISSUE_TOKEN_RE.finditer(refs_text):
            num_str = token.group("num")
            if num_str is not None:
                num = int(num_str)
            else:
                if (
                    (token.group("owner") or "").lower() != owner.lower()
                    or (token.group("repo") or "").lower() != repo.lower()
                    or (token.group("kind") or "").lower() != "issues"
                ):
                    continue
                num = int(token.group("url_num"))
            if self_number is not None and num == self_number:
                continue
            if num not in seen:
                seen.add(num)
                found.append(num)
    return found


def parse_commands(comment_body: str | None, *, owner: str, repo: str) -> list[Command]:
    """Parse /track, /untrack, and /track-sync commands from non-quoted comment lines."""
    if not comment_body:
        return []
    cleaned = comment_body.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = _FENCED_CODE_RE.sub("", cleaned)
    cleaned = _HTML_COMMENT_RE.sub("", cleaned)
    commands: list[Command] = []
    for raw_line in cleaned.split("\n"):
        if raw_line.lstrip().startswith(">"):
            continue
        match = _COMMAND_LINE_RE.match(raw_line)
        if not match:
            continue
        cmd_raw = match.group("cmd").lower()
        args = _INLINE_CODE_RE.sub("", match.group("args") or "")
        if cmd_raw in ("track-sync", "sync-tracking"):
            commands.append(Command(action="sync", targets=()))
            continue
        targets: list[int] = []
        seen: set[int] = set()
        for token in _ISSUE_TOKEN_RE.finditer(args):
            num_str = token.group("num")
            if num_str is not None:
                num = int(num_str)
            else:
                if (
                    (token.group("owner") or "").lower() != owner.lower()
                    or (token.group("repo") or "").lower() != repo.lower()
                ):
                    continue
                num = int(token.group("url_num"))
            if num not in seen:
                seen.add(num)
                targets.append(num)
        commands.append(Command(action=cmd_raw, targets=tuple(targets)))
    return commands


def sanitize_title(title: str) -> str:
    return re.sub(r"\s+", " ", title).strip()


def format_auto_line(item: TrackedItem) -> str:
    mark = "x" if item.is_done else " "
    pr_tag = " (PR)" if item.is_pr else ""
    title = sanitize_title(item.title)
    if title:
        return f"- [{mark}] #{item.number}{pr_tag} — {title} (@{item.author})"
    return f"- [{mark}] #{item.number}{pr_tag} (@{item.author})"


def extract_checklist_item_number(line: str, *, owner: str, repo: str) -> int | None:
    """Return the primary issue/PR number of a markdown checklist line, or None."""
    match = _CHECKLIST_LINE_RE.match(line)
    if not match:
        return None
    ref_match = _LEADING_REF_RE.match(match.group("rest").lstrip())
    if not ref_match:
        return None
    if ref_match.group("num"):
        return int(ref_match.group("num"))
    if ref_match.group("link_num"):
        if (
            ref_match.group("link_owner").lower() == owner.lower()
            and ref_match.group("link_repo").lower() == repo.lower()
        ):
            return int(ref_match.group("link_num"))
        return None
    if ref_match.group("url_num"):
        if (
            ref_match.group("url_owner").lower() == owner.lower()
            and ref_match.group("url_repo").lower() == repo.lower()
        ):
            return int(ref_match.group("url_num"))
        return None
    return None


def list_checklist_numbers(body: str | None, *, owner: str, repo: str) -> list[int]:
    if not body:
        return []
    found: list[int] = []
    seen: set[int] = set()
    for line in body.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        num = extract_checklist_item_number(line, owner=owner, repo=repo)
        if num is not None and num not in seen:
            seen.add(num)
            found.append(num)
    return found


def _find_auto_block(lines: list[str]) -> tuple[int, int] | None:
    start_idx = next((i for i, ln in enumerate(lines) if ln.strip() == AUTO_START), None)
    if start_idx is None:
        return None
    end_idx = next(
        (i for i in range(start_idx + 1, len(lines)) if lines[i].strip() == AUTO_END),
        None,
    )
    if end_idx is None:
        return None
    return start_idx, end_idx


def _cleanup_auto_block_if_default_empty(lines: list[str]) -> list[str]:
    block = _find_auto_block(lines)
    if block is None:
        return lines
    start_idx, end_idx = block
    inner = [ln.strip() for ln in lines[start_idx + 1 : end_idx] if ln.strip()]
    # Only drop the entire marker block automatically when it contains solely our
    # default auto-created heading with zero items left. If the author placed custom
    # empty markers (without DEFAULT_AUTO_HEADING), keep their markers intact.
    if inner == [DEFAULT_AUTO_HEADING]:
        before = lines[:start_idx]
        after = lines[end_idx + 1 :]
        while before and not before[-1].strip():
            before.pop()
        while after and not after[0].strip():
            after.pop(0)
        if before and after:
            return before + [""] + after
        return before + after
    return lines


def _set_checkbox_mark(line: str, is_done: bool) -> str:
    match = _CHECKLIST_LINE_RE.match(line)
    if not match:
        return line
    mark = "x" if is_done else " "
    return f"{match.group('prefix')}{mark}{match.group('suffix')}{match.group('rest')}"


def upsert_item_in_body(
    body: str | None,
    item: TrackedItem,
    *,
    owner: str,
    repo: str,
) -> str:
    """Insert or update a tracked item in a tracking issue body.

    - If the item already appears outside the auto-managed block, only its
      checkbox is updated (preserving human categorization and notes), and any
      duplicate copy inside the auto block is removed.
    - If the item appears inside the auto-managed block, its line is refreshed.
    - Otherwise, the item is appended to the auto-managed block (creating the
      block at the end of the body if not present).
    """
    raw = (body or "").replace("\r\n", "\n").replace("\r", "\n")
    lines = raw.split("\n") if raw else []
    block = _find_auto_block(lines)

    manual_indices: list[int] = []
    auto_indices: list[int] = []
    for idx, line in enumerate(lines):
        num = extract_checklist_item_number(line, owner=owner, repo=repo)
        if num != item.number:
            continue
        if block is not None and block[0] < idx < block[1]:
            auto_indices.append(idx)
        else:
            manual_indices.append(idx)

    if manual_indices:
        for idx in manual_indices:
            lines[idx] = _set_checkbox_mark(lines[idx], item.is_done)
        if auto_indices:
            for idx in reversed(auto_indices):
                lines.pop(idx)
            lines = _cleanup_auto_block_if_default_empty(lines)
        return "\n".join(lines)

    formatted = format_auto_line(item)
    if auto_indices:
        lines[auto_indices[0]] = formatted
        for idx in reversed(auto_indices[1:]):
            lines.pop(idx)
        return "\n".join(lines)

    if block is not None:
        _, end_idx = block
        lines.insert(end_idx, formatted)
        return "\n".join(lines)

    while lines and not lines[-1].strip():
        lines.pop()
    new_block = [AUTO_START, DEFAULT_AUTO_HEADING, formatted, AUTO_END]
    if lines:
        return "\n".join(lines + [""] + new_block)
    return "\n".join(new_block)


def update_item_state_in_body(
    body: str | None,
    item: TrackedItem,
    *,
    owner: str,
    repo: str,
) -> str:
    """Update checkbox state for an item ONLY if it is already listed in body."""
    if not body:
        return ""
    raw = body.replace("\r\n", "\n").replace("\r", "\n")
    lines = raw.split("\n")
    block = _find_auto_block(lines)

    changed = False
    manual_found = False
    auto_indices: list[int] = []
    for idx, line in enumerate(lines):
        num = extract_checklist_item_number(line, owner=owner, repo=repo)
        if num != item.number:
            continue
        if block is not None and block[0] < idx < block[1]:
            auto_indices.append(idx)
        else:
            manual_found = True
            updated = _set_checkbox_mark(line, item.is_done)
            if updated != line:
                lines[idx] = updated
                changed = True

    if manual_found:
        if auto_indices:
            for idx in reversed(auto_indices):
                lines.pop(idx)
            lines = _cleanup_auto_block_if_default_empty(lines)
            changed = True
    elif auto_indices:
        formatted = format_auto_line(item)
        if lines[auto_indices[0]] != formatted:
            lines[auto_indices[0]] = formatted
            changed = True
        if len(auto_indices) > 1:
            for idx in reversed(auto_indices[1:]):
                lines.pop(idx)
            changed = True

    return "\n".join(lines) if changed else raw


def remove_item_from_body(
    body: str | None,
    number: int,
    *,
    owner: str,
    repo: str,
) -> str:
    """Remove checklist line(s) for item `number` from the tracking issue body."""
    if not body:
        return ""
    raw = body.replace("\r\n", "\n").replace("\r", "\n")
    lines = raw.split("\n")
    kept = [
        line
        for line in lines
        if extract_checklist_item_number(line, owner=owner, repo=repo) != number
    ]
    if len(kept) == len(lines):
        return raw
    kept = _cleanup_auto_block_if_default_empty(kept)
    return "\n".join(kept)


def _normalize_body(body: str | None) -> str:
    return (body or "").replace("\r\n", "\n").replace("\r", "\n")


def _link_item_to_tracking(
    client: GitHubClientProtocol,
    *,
    owner: str,
    repo: str,
    tracking_issue: dict[str, Any],
    item: TrackedItem,
) -> bool:
    """Sync checklist entry and native sub-issue link for `item` on `tracking_issue`."""
    tracking_number = int(tracking_issue["number"])
    if item.number == tracking_number:
        return False
    if tracking_issue.get("state") != "open":
        print(f"[info] tracking issue #{tracking_number} is closed; skipping link of #{item.number}")
        return False

    mutated = False
    current_body = _normalize_body(tracking_issue.get("body"))
    new_body = upsert_item_in_body(current_body, item, owner=owner, repo=repo)
    if new_body != current_body:
        client.update_issue_body(tracking_number, new_body)
        tracking_issue["body"] = new_body
        print(f"[ok] updated checklist in #{tracking_number} for #{item.number}")
        mutated = True

    if not item.is_pr:
        status = client.add_sub_issue(tracking_number, item.issue_id)
        print(f"[sub-issue] #{tracking_number} <- #{item.number}: {status}")
        if status == "linked":
            mutated = True
    return mutated


def _unlink_item_from_tracking(
    client: GitHubClientProtocol,
    *,
    owner: str,
    repo: str,
    tracking_issue: dict[str, Any],
    item: TrackedItem,
) -> bool:
    tracking_number = int(tracking_issue["number"])
    if tracking_issue.get("state") != "open":
        print(f"[info] tracking issue #{tracking_number} is closed; skipping unlink of #{item.number}")
        return False

    mutated = False
    current_body = _normalize_body(tracking_issue.get("body"))
    new_body = remove_item_from_body(current_body, item.number, owner=owner, repo=repo)
    if new_body != current_body:
        client.update_issue_body(tracking_number, new_body)
        tracking_issue["body"] = new_body
        print(f"[ok] removed #{item.number} from #{tracking_number} checklist")
        mutated = True

    if not item.is_pr:
        status = client.remove_sub_issue(tracking_number, item.issue_id)
        print(f"[sub-issue] unlink #{tracking_number} -/-> #{item.number}: {status}")
        if status == "unlinked":
            mutated = True
    return mutated


def sync_tracking_issue_full(
    client: GitHubClientProtocol,
    *,
    owner: str,
    repo: str,
    tracking_number: int,
    discover_references: bool = True,
) -> dict[str, int]:
    """Re-sync all listed items in a tracking issue and optionally discover new references."""
    tracking_issue = client.get_issue(tracking_number)
    if not is_tracking_issue(tracking_issue):
        raise ValueError(f"Issue #{tracking_number} is not a tracking issue")

    stats = {"checked": 0, "updated": 0, "sub_issues_linked": 0, "discovered": 0}
    body = _normalize_body(tracking_issue.get("body"))
    listed_numbers = list_checklist_numbers(body, owner=owner, repo=repo)
    item_cache: dict[int, TrackedItem] = {}

    for num in listed_numbers:
        if num == tracking_number:
            continue
        try:
            child = client.get_issue(num)
        except GitHubAPIError as exc:
            print(f"[warn] could not fetch #{num}: {exc}")
            continue
        item = item_from_issue_dict(child)
        item_cache[num] = item
        stats["checked"] += 1
        updated_body = update_item_state_in_body(body, item, owner=owner, repo=repo)
        if updated_body != body:
            body = updated_body
            stats["updated"] += 1
        if not item.is_pr:
            status = client.add_sub_issue(tracking_number, item.issue_id)
            print(f"[sub-issue] #{tracking_number} <- #{item.number}: {status}")
            if status == "linked":
                stats["sub_issues_linked"] += 1

    if discover_references:
        for candidate in client.list_open_issues():
            cand_num = int(candidate["number"])
            if cand_num == tracking_number or cand_num in item_cache:
                continue
            refs = extract_tracking_references(
                candidate.get("body"),
                owner=owner,
                repo=repo,
                self_number=cand_num,
            )
            if tracking_number not in refs:
                continue
            cand_author = (candidate.get("user") or {}).get("login")
            if not is_actor_authorized(
                cand_author,
                candidate.get("author_association"),
                tracking_issue,
            ):
                print(
                    f"[info] skipping untrusted reference from #{cand_num} "
                    f"(author={cand_author}, assoc={candidate.get('author_association')})"
                )
                continue
            item = item_from_issue_dict(candidate)
            item_cache[cand_num] = item
            body = upsert_item_in_body(body, item, owner=owner, repo=repo)
            stats["discovered"] += 1
            if not item.is_pr:
                status = client.add_sub_issue(tracking_number, item.issue_id)
                print(f"[sub-issue] #{tracking_number} <- #{item.number}: {status}")
                if status == "linked":
                    stats["sub_issues_linked"] += 1

    if body != _normalize_body(tracking_issue.get("body")):
        client.update_issue_body(tracking_number, body)
        print(f"[ok] synced tracking issue #{tracking_number}: {stats}")
    else:
        print(f"[ok] tracking issue #{tracking_number} checklist already up to date: {stats}")
    return stats


def _sync_state_across_open_tracking_issues(
    client: GitHubClientProtocol,
    *,
    owner: str,
    repo: str,
    item: TrackedItem,
    already_checked: set[int],
) -> None:
    """Update checkboxes in any open tracking issue that already lists `item.number`."""
    for issue in client.list_open_issues():
        num = int(issue["number"])
        if num == item.number or num in already_checked:
            continue
        if not is_tracking_issue(issue):
            continue
        current_body = _normalize_body(issue.get("body"))
        new_body = update_item_state_in_body(current_body, item, owner=owner, repo=repo)
        if new_body != current_body:
            client.update_issue_body(num, new_body)
            print(f"[ok] synced state of #{item.number} in tracking issue #{num}")


def handle_issue_or_pr_event(
    client: GitHubClientProtocol,
    *,
    owner: str,
    repo: str,
    event_name: str,
    payload: dict[str, Any],
) -> None:
    action = payload.get("action")
    if event_name == "issues":
        raw = payload["issue"]
        item = item_from_issue_dict(raw)
        body = raw.get("body")
        actor_login = (raw.get("user") or {}).get("login")
        actor_assoc = raw.get("author_association")
    else:
        raw = payload["pull_request"]
        item = item_from_pr_payload(raw)
        body = raw.get("body")
        actor_login = (raw.get("user") or {}).get("login")
        actor_assoc = raw.get("author_association")

    ref_numbers = extract_tracking_references(
        body,
        owner=owner,
        repo=repo,
        self_number=item.number,
    )
    checked_tracking: set[int] = set()

    for tracking_number in ref_numbers:
        checked_tracking.add(tracking_number)
        try:
            tracking_issue = client.get_issue(tracking_number)
        except GitHubAPIError as exc:
            print(f"[warn] could not fetch referenced issue #{tracking_number}: {exc}")
            continue
        if not is_tracking_issue(tracking_issue):
            continue

        current_body = _normalize_body(tracking_issue.get("body"))
        already_listed = item.number in list_checklist_numbers(current_body, owner=owner, repo=repo)

        if already_listed:
            if tracking_issue.get("state") == "open":
                new_body = update_item_state_in_body(current_body, item, owner=owner, repo=repo)
                if new_body != current_body:
                    client.update_issue_body(tracking_number, new_body)
                    print(f"[ok] updated checkbox for #{item.number} in #{tracking_number}")
                if not item.is_pr and action in ("opened", "edited"):
                    status = client.add_sub_issue(tracking_number, item.issue_id)
                    print(f"[sub-issue] #{tracking_number} <- #{item.number}: {status}")
            continue

        if action in ("opened", "edited", "reopened", "closed"):
            if is_actor_authorized(actor_login, actor_assoc, tracking_issue):
                _link_item_to_tracking(
                    client,
                    owner=owner,
                    repo=repo,
                    tracking_issue=tracking_issue,
                    item=item,
                )
            else:
                print(
                    f"[info] skipping auto-link of #{item.number} to #{tracking_number}: "
                    f"author={actor_login} association={actor_assoc}"
                )

    if action in ("closed", "reopened"):
        _sync_state_across_open_tracking_issues(
            client,
            owner=owner,
            repo=repo,
            item=item,
            already_checked=checked_tracking,
        )


def handle_issue_comment_event(
    client: GitHubClientProtocol,
    *,
    owner: str,
    repo: str,
    payload: dict[str, Any],
) -> None:
    comment = payload["comment"]
    if (comment.get("user") or {}).get("type") == "Bot":
        return

    commands = parse_commands(comment.get("body"), owner=owner, repo=repo)
    if not commands:
        return

    comment_id = int(comment["id"])
    actor_login = (comment.get("user") or {}).get("login")
    actor_assoc = comment.get("author_association")
    current_issue = payload["issue"]
    current_number = int(current_issue["number"])
    current_is_tracking = is_tracking_issue(current_issue)

    any_succeeded = False
    errors: list[str] = []

    for cmd in commands:
        if cmd.action == "sync":
            if not current_is_tracking:
                if (actor_assoc or "").upper() in TRUSTED_ASSOCIATIONS:
                    errors.append(f"`/track-sync` 只能在 Tracking Issue 中使用（#{current_number} 不是 Tracking Issue）。")
                continue
            if not is_actor_authorized(actor_login, actor_assoc, current_issue):
                print(f"[info] unauthorized /track-sync by {actor_login} ({actor_assoc})")
                continue
            sync_tracking_issue_full(
                client,
                owner=owner,
                repo=repo,
                tracking_number=current_number,
                discover_references=True,
            )
            any_succeeded = True
            continue

        if current_is_tracking:
            if not is_actor_authorized(actor_login, actor_assoc, current_issue):
                print(f"[info] unauthorized /{cmd.action} on #{current_number} by {actor_login} ({actor_assoc})")
                continue
            if not cmd.targets:
                errors.append(f"请指定要操作的 Issue/PR 编号，例如 `/{cmd.action} #123`。")
                continue
            tracking_issue = client.get_issue(current_number)
            if tracking_issue.get("state") != "open":
                errors.append(f"Tracking Issue #{current_number} 已关闭，无法修改关联项。")
                continue
            for target_num in cmd.targets:
                if target_num == current_number:
                    continue
                try:
                    child_raw = client.get_issue(target_num)
                except GitHubAPIError as exc:
                    errors.append(f"无法读取 #{target_num}（HTTP {exc.status}）。")
                    continue
                child_item = item_from_issue_dict(child_raw)
                if cmd.action == "track":
                    _link_item_to_tracking(
                        client,
                        owner=owner,
                        repo=repo,
                        tracking_issue=tracking_issue,
                        item=child_item,
                    )
                else:
                    _unlink_item_from_tracking(
                        client,
                        owner=owner,
                        repo=repo,
                        tracking_issue=tracking_issue,
                        item=child_item,
                    )
                any_succeeded = True
        else:
            targets = list(cmd.targets)
            if not targets and cmd.action == "track":
                targets = extract_tracking_references(
                    current_issue.get("body"),
                    owner=owner,
                    repo=repo,
                    self_number=current_number,
                )
            if not targets:
                if (actor_assoc or "").upper() in TRUSTED_ASSOCIATIONS:
                    errors.append(f"请指定目标 Tracking Issue 编号，例如 `/{cmd.action} #218`。")
                continue
            child_source = current_issue
            pr_info = current_issue.get("pull_request")
            if (
                isinstance(pr_info, dict)
                and current_issue.get("state") == "closed"
                and "merged_at" not in pr_info
                and "merged" not in current_issue
            ):
                child_source = client.get_issue(current_number)
            child_item = item_from_issue_dict(child_source)
            for tracking_num in targets:
                if tracking_num == current_number:
                    continue
                try:
                    tracking_issue = client.get_issue(tracking_num)
                except GitHubAPIError as exc:
                    if (actor_assoc or "").upper() in TRUSTED_ASSOCIATIONS:
                        errors.append(f"无法读取 #{tracking_num}（HTTP {exc.status}）。")
                    continue
                if not is_actor_authorized(actor_login, actor_assoc, tracking_issue):
                    print(
                        f"[info] unauthorized /{cmd.action} from #{current_number} to #{tracking_num} "
                        f"by {actor_login} ({actor_assoc})"
                    )
                    continue
                if not is_tracking_issue(tracking_issue):
                    errors.append(
                        f"#{tracking_num} 不是 Tracking Issue（需要标题以 `Tracking:` 开头或带有 `tracking` 标签）。"
                    )
                    continue
                if tracking_issue.get("state") != "open":
                    errors.append(f"Tracking Issue #{tracking_num} 已关闭，无法修改关联项。")
                    continue
                if cmd.action == "track":
                    _link_item_to_tracking(
                        client,
                        owner=owner,
                        repo=repo,
                        tracking_issue=tracking_issue,
                        item=child_item,
                    )
                else:
                    _unlink_item_from_tracking(
                        client,
                        owner=owner,
                        repo=repo,
                        tracking_issue=tracking_issue,
                        item=child_item,
                    )
                any_succeeded = True

    if any_succeeded and not errors:
        client.add_comment_reaction(comment_id, "rocket")
    elif errors:
        client.add_comment_reaction(comment_id, "confused")
        client.create_issue_comment(current_number, "\n".join(f"- {e}" for e in errors))


def run_from_env() -> int:
    repo_full = os.environ.get("GITHUB_REPOSITORY", "")
    if "/" not in repo_full:
        raise ValueError("GITHUB_REPOSITORY must be in 'owner/repo' format")
    owner, repo = repo_full.split("/", 1)
    token = os.environ.get("GITHUB_TOKEN", "")
    if not token:
        raise ValueError("GITHUB_TOKEN is required")

    event_name = os.environ.get("GITHUB_EVENT_NAME", "")
    event_path = os.environ.get("GITHUB_EVENT_PATH", "")
    payload = json.loads(Path(event_path).read_text(encoding="utf-8")) if event_path else {}

    client = GitHubClient(
        owner,
        repo,
        token,
        api_url=os.environ.get("GITHUB_API_URL", "https://api.github.com"),
    )

    if event_name in ("issues", "pull_request_target", "pull_request"):
        handle_issue_or_pr_event(
            client,
            owner=owner,
            repo=repo,
            event_name=event_name,
            payload=payload,
        )
    elif event_name == "issue_comment":
        handle_issue_comment_event(
            client,
            owner=owner,
            repo=repo,
            payload=payload,
        )
    elif event_name == "workflow_dispatch":
        inputs = payload.get("inputs") or {}
        raw_num = str(inputs.get("tracking_issue") or os.environ.get("INPUT_TRACKING_ISSUE") or "").strip().lstrip("#")
        if not raw_num.isdigit():
            raise ValueError(f"Invalid tracking_issue input: {raw_num!r}")
        raw_discover = inputs.get("discover_references", os.environ.get("INPUT_DISCOVER_REFERENCES", "true"))
        discover = str(raw_discover).strip().lower() not in ("false", "0", "no", "")
        sync_tracking_issue_full(
            client,
            owner=owner,
            repo=repo,
            tracking_number=int(raw_num),
            discover_references=discover,
        )
    else:
        print(f"[info] unsupported event: {event_name}")
    return 0


if __name__ == "__main__":
    sys.exit(run_from_env())
