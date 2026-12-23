# Auto Flower Picking

Follows a tilled-soil road with a white line, holds the interact key (default `F`) whenever the game shows a pickup prompt, then returns to the line and continues to the end of the route. It does not recognize flower species or maturity and needs no axe or chopping spots.

## Route layout

- Pave the road with Tilled Soil Road and print the white Green Field line (Prints tab) along its middle; the line turns with the road at corners.
- Run the white line beside the flower field so the character passes within pickup range of the flowers; no Raw Dirt Road task spots are needed.
- Start standing on the white line at the route's first tile with the camera facing along the line. The task locks top-down pitch and turns the camera so the line runs straight ahead.

## How it runs

- Walks along the white line with `W`, turns the camera 90 degrees at corners, and steps across Z-bends automatically.
- While walking it checks for the game's `[F]` pickup prompt. When one appears it holds the interact key (default `F` for 1 second), lets the character walk to the flower, then recenters onto the line and continues.
- No flower species or maturity selection is required; only the game's own pickup prompt is used.
- Uses foreground screen recognition and simulated keyboard/mouse input only, without reading or modifying game process memory.
- Releases held keys and stops safely at the end of the line, when the line is lost, when the screen is unavailable, or when you stop the task.

## Options

- **In-game Daylight (Sunrise / Sunset)**: Advanced option. Enter the server-time sunrise and sunset from the game's Weather Clock → Daylight; keep the defaults `07:00` / `16:00` if unchanged. The white line changes color around sunrise and sunset, and recognition times the light from these two settings.

## Notes

- Keep the white line continuous and not fully covered by objects. When the line disappears, the task first tries backing up or walking one blind step in the same direction; if it still cannot find the line, it stops and records the reason.
- The character may walk toward the flower when the pickup prompt appears. The task realigns to the white line after each pickup; if it drifts too far or the line is covered, it treats this as a lost line and stops safely.
- Messages such as a full backpack have no dedicated detection or stop logic yet. If the game stops showing pickup prompts because of them, the task continues along the white line.
