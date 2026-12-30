"""What the agent does in the cases of ``tests/fixtures/tasks``: a file here for each, by the name of the case.

``report(params, said)`` fills in the report of the task, given what the case says was found, and ``MOST`` is how much of
something the agent takes at once. ``test_task_cases.py`` finds them by itself.
"""


def names_in(value) -> set[str]:
    if isinstance(value, dict):
        return {*value, *names_in([*value.values()])}
    return {name for part in value for name in names_in(part)} if isinstance(value, list) else set()
