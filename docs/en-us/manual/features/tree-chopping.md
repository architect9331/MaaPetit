# Auto Tree Chopping

## Map selection and two rows (experimental)

These modes work without road markers. Use the Chinese game UI on flat ground with the game in the foreground. Face north or south and check which way W moves on the map. Keep the one-tree limit for the first trial.

1. Choose **Map selection · Scan map**. The task opens the map with M, pans across sections, stitches matching views and marks possible canopies. It never swings the axe. Large or repetitive areas may have gaps. Black areas have no reliable coverage.
2. Open `config/orchard/picker.html` locally. If installed on the C drive, set `MAAPETIT_ORCHARD_DIR` to a dedicated directory on another drive, restart the app and open the picker there. Keep local maps private as they can contain in-game text.
3. Scroll to zoom, drag to pan and click circles to toggle trees. Use the second tool to add a missed tree and the third to mark cliffs, water or buildings as blocked. Exclude saplings, other elevations and manually harvested trees. Select up to 64 trees.
4. Copy the selection code into **Map selection · Run**. Set the camera heading and tree limit. The planner orders selected targets by path distance to reachable stands. Scan and select again after changes to zoom or terrain. Codes contain a map digest and coordinates only.

For regular plantations, **Two rows** starts between the top two trees. Keep at least three pairs visible below the player on the map. The route follows one row and returns along the other.

### Comparing orchard pacing

**Map selection · Run** and **Two rows** both offer an **Orchard pace** setting. A is the default.

| Pace | After pickup | When to use |
| --- | --- | --- |
| A · Steady | Finish reading wood receipts in place before opening the map to plan the next step | First runs, complicated surroundings or heavy occlusion |
| B · Faster | After wood arrives and the pickup prompt clears, start toward a neighbor in the same row while continuing to read the current tree's receipts | Regularly spaced trees on level ground with visible trunks and ground |
| C · Row sweep | Follow a row, check for drops on the far side and log uncertain outcomes | Level ground with a path on both sides |

#### Row sweep

Select a small level plot first. Mark cliffs and buildings as blocked. C favors neighbors in the same column, then changes columns at the end. It checks the path before returning for pickups.

- If stamina drops without a wood receipt, C checks the far side immediately. If the first pickup may be incomplete, C finishes the route and visits pending trees in reverse order. This pass only picks up items. Wood recovered after switching trees stays in the session total without a tree assignment.
- C records individual failures and pauses after three consecutive attempts without reliable evidence of a hit. With auto-eat enabled and food in the quick slot, it can refill after reading 1 or 2 stamina twice. It stops if it cannot verify recovery.
- Restart C with the same selection, account, game day and map to continue unattempted trees and pending pickups. Blocked return paths remain pending. Review the daily record after a new scan or when switching installations.
- Each attempt has a `status`. A wood receipt with a visible stamina cost of 3 is `verified`, and a receipt with a cost of 1 or 2 is `partial`. A stamina drop alone is `no_receipt`. Without a reliable drop, the status is `unconfirmed`. The visible cost cannot establish the number of swings left or whether all items were collected.

**Map selection · Run** saves up to 64 local observations per account, map version and camera heading. A sample needs a stamina cost of 3 and verified wood at the same tree. The latest reading replaces any previous observation at the same position. Removing the corresponding `aim-*.json` file resets this calibration while preserving the daily attempt log.

Only C uses the calibration. It estimates a vertical offset separately for each approach side using the median of the latest 4 to 16 consistent samples. The target can shift by at most 3 map pixels. A deviation over half a grid cell can trigger a short correction on known ground, followed by a fresh position check. See `timing.aim_adjustments` for the number of adjustments. Occlusion, tree species and collisions can still prevent a hit.

#### Comparing runs

B checks the direction of motion in the game view. If the background stays still after a step, B waits one more frame without repeating the input. The player marker must settle before the next correction. Each axis learns its own speed. After two overshoots, B skips the next early move.

When the canopy hides drops, B and C adjust camera pitch in small steps. B pauses early movement at turns, when the position or receipts are uncertain, or when tracking fails. It still checks the map before the next tree.

If the player is still obscured after approaching the trunk, C stops moving and looks to the side. It swings only after visibility improves in two consecutive frames. If the first side fails, it checks that the camera has returned to its original heading before trying the other side. If both views remain obstructed, adjust the camera and resume with the same selection code. Two consecutive moves without progress can trigger one detour around a hidden step. The route never jumps to another level.

All modes share daily records. Switching modes cannot reset the swing budget.

Choose comparable groups of unattempted trees on the same flat plot. Use the same heading, limit and food settings. Open `comparison.html` in the orchard folder to see the latest run with swings or return checks for each mode. Compare confirmed trees, attributed wood and visible missed drops before comparing time per tree. Swing gaps include only consecutive trees with confirmed receipts. The `runs/` folder keeps individual records, including verified pickups from interrupted runs.

Movement uses 40–200 ms segments with combined directions. The planner corrects heading and distance from the measured position after each short leg. If the canopy obscures the player, the camera turns briefly and returns to its original heading. The final step faces the trunk and uses the measured gap.

Each matching position has a budget of three swings per game day. Before holding the action button for up to 2.6 seconds, the task reserves the remaining budget in one operation. Misses, exhaustion and interruptions do not refund the reservation. Restarting skips positions attempted that day. Exclude manually harvested trees and check the selection again if map coordinates change.

### Checking the harvest

- Refresh `picker.html` after a map selection run and check the date. Colored markers show the verified wood count for each tree, or a question mark if there is no confirmed receipt. Older reservations are labeled separately. The filter hides previously attempted positions.
- A tree requires a stamina drop during the action and a new wood notification in two consecutive frames after pickup. A pickup prompt, a visible drop or a change in stamina alone cannot confirm a tree.
- When fewer receipts appear than expected, the task checks its location and looks for drops close to the trunk or along its side where safe. It never swings again to fill a quota. Existing drops, ambiguous pickups near neighboring trees and pickups without hit evidence count only toward the session total.
- The orchard folder contains `last_run.json` for the last nonempty run. Each attempt records the position, reserved swings, stamina readings, direct pickups and recovered drops. See `confirmed` for verified trees, `by_item` for all wood and `unassigned` for wood without a reliable match. Game notifications cannot distinguish every earlier drop at the same spot.

On Windows, a click-through overlay shows the current step, confirmed trees, attributed wood and all wood pickups in the foreground. Map transitions wait for two stable frames and do not send another M during a black screen. When consecutive notices contain the same wood type, the tracker checks whether the previous text has left the screen.

Map colors do not establish elevation. The task stops if movement stalls or localization fails. A and B also stop on an unverified receipt. Background chopping and elevation changes are unsupported.

## White line (default)

Walks forward along a soil road printed with a white line, chops the trees on both sides one by one and picks up the logs, then stops at the end of the line. The line is read the same way by day and at night, with no color settings. Lay out the road and trees as described below and the task will run cleanly.

> [!IMPORTANT]
> Each row reads, from left to right: **shrub → tree → chopping spot → white-line road → chopping spot → tree → shrub** (one side only is fine too). The road is one tile wide and unbroken; chopping spots sit against the road; trees sit against the chopping spots; three shrubs go behind each tree (or dig a water channel there instead).

## Legend

![Legend: white-line road, chopping spot, tree, shrub, start, finish, grass and a wrong-position marker](../../../images/tree-chopping/legend-en.png)

## Row Structure

![Row structure: shrub, tree, chopping spot, white-line road, chopping spot, tree, shrub](../../../images/tree-chopping/row-en.png)

One row with a tree on each side (top-down). The trunk is exactly 1 tile from the road, with the chopping spot in between.

- When the character reaches the row of a chopping spot, it steps sideways onto the spot (the trunk stops it, so it does not overshoot), holds the attack button to keep swinging, holds `F` to pick up the logs, then steps back onto the road.
- Both sides of the same row can hold a chopping spot; one side alone also works.

## What You Need

| Purpose | Place in game | Notes |
| --- | --- | --- |
| **White-line road** | Build → Road "Tilled Soil Road", plus Build → Print "Green Field" | Pave the tilled soil road first, then print Green Field on every road tile so the line runs unbroken down the middle. The white line is required, since the task follows it. |
| **Chopping spot** | Build → Road "Raw Dirt Road" | One tile per tree to chop, placed between the road and the trunk. |
| **Tree** | The tree to chop | Planted on the outer side of the chopping spot, right against it. |
| **Shrub** | Shrub, or a dug water channel | Three tiles behind each tree to keep logs from rolling away (recommended, see below). Digging those three tiles into a water channel works too. |
| **On the character** | Axe, portable food | The axe is equipped through the `Tab` tool wheel automatically; keep food in the quick bar so it is eaten when stamina runs out. |

## Full Example

![Full example: start, white-line road, chopping spots, trees, shrubs, right-angle turn and finish](../../../images/tree-chopping/example-en.png)

1. **Start**: stand on the first road tile of the line, turn the camera so the line runs up the screen, then start the task.
2. **Chopping spot (Raw Dirt Road)**: flush against the road on either side.
3. **Tree**: flush against the outer side of the chopping spot, trunk exactly 1 tile from the road.
4. **Shrub**: the three tiles directly behind the tree (the side away from the road), namely back-left, back and back-right.
5. **Right-angle turn**: the road may turn 90° and the line turns with it. The camera turns 90° at the corner, and the new stretch keeps running up the screen.
6. **Finish**: the end of the white line, where the task stops automatically.
7. **Leave at least 1 tile between two chopping spots on the same side**; the two sides can be staggered or placed on the same row.

The stretch after a turn can also hold trees on both sides. Do not put a chopping spot beside the corner tile.

## Shrubs Behind Trees

When the road runs to the right of a tree, the shrubs go in the three tiles of the column to its left; when the road runs below a tree, they go in the three tiles of the row above it.

![Road to the right of the tree: shrubs in the three tiles of the column to its left](../../../images/tree-chopping/shrub-column-en.png)

![Road below the tree: shrubs in the three tiles of the row above it](../../../images/tree-chopping/shrub-row.png)

> [!TIP]
> A felled tree scatters logs around it. With open ground behind the tree, logs tend to roll behind it where the character cannot reach them from the chopping spot. Placing shrubs (or digging a water channel) on the back-left, back and back-right tiles keeps the logs on the road side, so pickup is more reliable.

- "Behind" means away from the road, and all three tiles must touch the tree: the tile directly behind plus the two beside it.
- A water channel can stand in for the shrubs: dig those three tiles into a channel and it stops the logs as well.
- Two neighbouring trees on the same side can share the middle shrub tile.
- Shrubs go behind trees only, never on a chopping spot or the white-line road.

## Turns

![Right-angle turn: the line turns at the corner tile](../../../images/tree-chopping/turn-right-angle-en.png)

![Z bend: the line shifts one tile sideways and continues](../../../images/tree-chopping/turn-z-en.png)

- **Right-angle turn**: the line must also turn on the corner tile so it connects both stretches. On reaching the corner the character aligns first, the camera turns 90°, and the new stretch keeps running up the screen.
- **Z bend**: the road shifts one tile sideways and keeps going in the same direction. This is recognized too, and the character crosses straight over to the next stretch.
- Keep chopping spots off right-angle turns and Z bends; put them on straight stretches.
- One road only: no forks, and no loop where the ends meet.

## Common Mistakes

### Fork

![Fork: another road branches off the middle](../../../images/tree-chopping/mistake-fork-en.png)

The road branches and the task does not know which way to go. The whole route must be a single line.

### Closed Loop

![Closed loop: the start and finish are joined](../../../images/tree-chopping/mistake-loop-en.png)

A loop has no end, so the task cannot stop. The road needs a head and a tail.

### Broken or Missing Line

![Broken line: one tile was never printed with Green Field](../../../images/tree-chopping/mistake-line-gap-en.png)

If one tile is missing the Green Field print, the task treats that tile as the end and stops early.

### Two-Tile-Wide Road

![Two-tile-wide road: an extra parallel strip of soil road](../../../images/tree-chopping/mistake-road-wide-en.png)

The road must be one tile wide. Extra soil road beside it confuses both the line reading and the chopping-spot search.

### Adjacent Chopping Spots on One Side

![Adjacent chopping spots: two Raw Dirt Road tiles form one block](../../../images/tree-chopping/mistake-points-adjacent-en.png)

Leave at least 1 tile between two chopping spots on the same side.

### Chopping Spot Beside a Corner

![Chopping spot beside a corner: Raw Dirt Road laid next to the corner tile](../../../images/tree-chopping/mistake-point-corner-en.png)

Do not put chopping spots beside the corner tile; keep them on straight stretches.

### Tree Not Flush With the Chopping Spot

![A gap between the tree and the chopping spot](../../../images/tree-chopping/mistake-tree-gap-en.png)

The trunk must be flush against the outer side of the chopping spot with no empty tile in between; never plant the tree directly beside the road.

### White Furniture Beside the Road

![White furniture beside the road: a lounger read as the line](../../../images/tree-chopping/mistake-white-furniture-en.png)

White furniture such as loungers is mistaken for the white line at night. Keep furniture and decorations off the road and its edges.

> [!WARNING]
> Keep furniture and decorations off the road and its edges, especially white items such as loungers and white fences, and avoid running the road right against purple beach sand. The stretch ahead of the start must not be completely hidden by tree crowns.

## Starting the Task

1. Click `+` on the top bar and select the **Auto Tree Chopping** preset. To use an existing tab instead, choose **Add Task → Fishing, Cooking & Chopping**, then add and check **Auto Tree Chopping**. Keep **Route Layout** at the default "Tilled Soil Road + Green Field Line (Recommended)".
2. Make sure there is an axe in the inventory and portable food in the quick bar.
3. In game, stand on the white line at the start tile, turn the camera roughly so the line runs up the screen, and keep the stretch ahead clear of tree crowns.
4. Click **Start Tasks** (or press `F10`). Do not touch the mouse or keyboard afterwards.

While running, the task switches to the top-down view and walks along the line. At each chopping spot it steps up, chops, picks up the logs, and moves on; chopped spots are never chopped twice. The camera turns with the line at each corner.

The task stops when it reaches the end of the line, when the game reports multiplayer vitality is used up, when stamina runs out and there is no food to eat, or when you click **Stop Tasks** (or press `F11`).

## Options

| Option | Default | Description |
| --- | --- | --- |
| **Route Layout** | `Tilled Soil Road + Green Field Line (Recommended)` | The layout described on this page. The other choice, **Colored Tiles (Old)**, will be removed later. |
| **In-game Daylight (Sunrise / Sunset)** | `07:00` / `16:00` | The sunrise and sunset set in the game's Weather Clock → Daylight, in server time. Keep the default if you never changed it; see [Setting the Daylight Hours](#setting-the-daylight-hours). |
| **Swing Hold Time (s)** | `3.5` | Seconds the attack button is held at each tree, about one swing per 0.95 s, so 3.5 s gives 4 swings. Raise it if pickup starts before the tree falls; lower it if the axe keeps swinging after the tree is down. Accepts 1 to 15. |
| **Auto-Eat Food at 0 Stamina** | `On` | Presses `Z` to eat quick-bar food when out of stamina, then finishes the remaining swing time; stops safely when no food is left. |

### Setting the Daylight Hours

The white line and the sand tiles change color with the game's light: more orange in the afternoon, pink and then grey after sunset, bluish at night. The task decides between day, dusk and night by **server time (Beijing time, UTC+8)**, whatever time zone your computer uses.

- The color ranges were measured on the game's default daylight setting: **sunrise 07:00, sunset 16:00** (9 hours of day, 15 of night). On that setting the sun is fully down around 17:00, dusk is read from 16:30 to 19:00, and night after that.
- Each player can change sunrise and sunset (Weather Clock → Daylight). If you did, enter your own pair, e.g. sunrise `06:00` and sunset `18:00`. The daytime is scaled onto the default 07:00–16:00, and the hours after sunset shift along with the sunset.
- A change in the game only takes effect **after 06:00 the next day**. On the day you change it, keep the old pair.
- The game keeps day and night each at least 6 hours. If the pair is invalid (sunset before sunrise, a day or night shorter than 6 hours, or a mistyped time), the log says so and the default 07:00 / 16:00 is used.

## Troubleshooting

| Symptom | What to Do |
| --- | --- |
| The log says no white line was found under the character (未在角色脚下找到白线) | Stand on the white line at the start and turn the camera so the line runs up the screen before starting. The line is not recognized when the camera is turned too far. |
| The task stops halfway | Check whether the line is broken or missing a print there, and whether furniture or decorations block the road. |
| A tree is not chopped | Check that its chopping spot is flush against the road, is not too close to a corner, and has at least one empty tile between it and the previous spot on the same side. |
| Logs are not all picked up | Place shrubs or dig a water channel on the three tiles behind the tree, see [Shrubs Behind Trees](#shrubs-behind-trees). |
| Trees are missed in the evening or at night | Check that **In-game Daylight** matches the Weather Clock setting in the game; see [Setting the Daylight Hours](#setting-the-daylight-hours). |
| The character leaves before the tree falls, or keeps swinging after it is down | Raise or lower **Swing Hold Time**. |
| Missed chops, wrong turns and similar problems | Turn on **Developer Mode** under **Settings → Debug** and run again (each step's view is saved), then pack the logs with **Settings → Debug → Export Logs** and send them in. |

## Pre-Flight Checklist

- [ ] Every road tile is Tilled Soil Road, one tile wide, unbroken from start to finish, with no forks and no loop.
- [ ] Every road tile is printed with Green Field, so the line is one continuous strip that also turns at corners.
- [ ] Every chopping spot (Raw Dirt Road) is flush against the road, at least 1 tile from the previous spot on the same side, and not beside a corner.
- [ ] Every tree is flush against the outer side of its chopping spot, trunk exactly 1 tile from the road.
- [ ] Every tree has shrubs (or a water channel) on the back-left, back and back-right tiles.
- [ ] No furniture, decorations or white objects on or beside the road.
- [ ] An axe is equipped and the quick bar holds food.
