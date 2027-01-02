# Repeat Rhythm Challenge

Play a set number of challenges at the Galactic Bazaar. If you prefer to sign up yourself, use the rhythm helper in [Resident Assist](resident-assist.md).

## Getting started

1. Stand by the stage sign at the Galactic Bazaar until the signup prompt appears.
2. Open **Add Task → Galactic Bazaar** and select **Repeat rhythm challenge**. You can leave Resident Assist off.
3. Set both options, start the task and keep the game in the foreground. The default stop key is `F11`.

When the signup prompt first appears, the task calibrates the camera and sets its pitch to 0.60 on a scale of 0 to 1. Avoid changing the pitch during the task.

## Task options

| Option | Default | Effect |
| --- | --- | --- |
| Challenges to finish | 2 | A challenge counts when the results close and the game HUD returns. Reaching the daily reward cap does not stop the task. |
| Early start interval (seconds) | 60 | If fewer than four players join, wait this long before requesting an early start. Retry at the same interval if the vote fails. |

Both fields accept integers from 1 to 9999. For example, set them to 1 and 30 to request an early start after 30 seconds if the group is still short, then stop after one challenge. The actual start time depends on the group and stage availability.

## Progress and troubleshooting

When hosting, the task selects the first song on Easy. It accepts any song and difficulty when joining an existing group. While the group is short of players, the task tries to reopen a hidden matchmaking window. It also automatically approves early start requests from teammates. A full group waits for the performance to start. If the stage is busy, the task waits for the message to disappear before retrying. Between challenges, it scans horizontally for the signup sign. It tracks the sign while approaching, searches nearby if it loses sight of it, and interacts when the signup prompt appears.

The run log shows group size, performance progress, completed challenges and elapsed time. A challenge stays uncounted if the task cannot confirm that the results closed and the HUD returned.

Initial signup allows 45 seconds. Each subsequent signup allows 100 seconds including movement. Waiting continues while matchmaking remains visible. The task stops after 120 seconds without matchmaking or a performance prompt, or if results take over 100 seconds to clear. Check game focus and obstructions, return to the sign and restart with the remaining count shown by your progress.
