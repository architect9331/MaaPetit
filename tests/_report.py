"""Says what is found in a folder that belongs to everybody, and lets the test pass, as the architecture check does (``DESIGN.md``,
架构检查). ``client/tests/report.ts`` does the same for the client."""

import os
import sys
import warnings

import pytest

TITLE = "Layers (advisory)"


def report(found: list[tuple[str, str]], capfd: pytest.CaptureFixture[str]) -> None:
    """(a file, what is wrong with it and what to do instead). It stands at the end of the output of the tests, and on GitHub
    beside the file ("Files changed") and in the summary of the run."""
    for file, problem in found:
        warnings.warn(problem, stacklevel=2)
        if os.environ.get("GITHUB_ACTIONS"):
            with capfd.disabled():  # to the log of the run, also from a worker of xdist
                print(f"::warning file={file},title={TITLE}::{problem}", file=sys.stderr, flush=True)
    if found and (summary := os.environ.get("GITHUB_STEP_SUMMARY")):
        with open(summary, "a", encoding="utf-8") as page:
            page.write("\n".join([f"### {TITLE}", *(f"- {problem}" for _, problem in found), ""]))
