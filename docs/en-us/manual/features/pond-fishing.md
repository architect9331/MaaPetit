# Pond Auto-Fishing

Patrols along a soil road printed with a white line while a lightweight local AI model detects the pond surface and fish shadows in real time. When a catchable shadow appears, the character steps toward the bank until it meets the shoreline collision wall, then aims, casts and reels in a closed loop before returning to the road. It runs reliably by day, at dusk and at night. The main thing you need to do is lay the white-line road tight against the pond bank and keep the track clear of clutter and tree crowns.

> [!IMPORTANT]
> Lay a one-tile-wide, unbroken white-line road (Tilled Soil Road plus the Green Field print) tight against the pond bank. The terrain and road grids are offset by half a tile, so a road laid flush against the bank naturally leaves a 0.5-tile grass strip between road and water. Keep anything that blocks the track away from the pond edge. You can close the road into a loop for unlimited patrols, or leave it open with automatic 180-degree turn-backs at each end.

## Legend

![Legend: white-line road, pond water, sunken pond, fish shadow, start, finish, low shrub and a wrong-position marker](../../../images/pond-fishing/legend-en.png)

## Bank Structure

![Recommended: lay the road tight against the bank, with the natural 0.5-tile offset](../../../images/pond-fishing/bank-left-en.png)

![Not recommended: stepping one tile further out widens the gap to 1.5 tiles](../../../images/pond-fishing/bank-right-en.png)

- The pond dug in the terrain and the road tiles sit on grids that are offset by half a tile, so there is no whole-tile 0, 1 or 2 tile gap. Lay the road flush against the bank and a 0.5-tile grass strip appears naturally between road and water.
- When a fish shadow appears, the task crosses that 0.5-tile grass strip, steps toward the water until it hits the shoreline collision wall, then casts; after reeling in it returns to the road. Ponds on the left, on the right or on both sides of the road are all detected.

## What You Need

| Purpose | Place in game | Notes |
| --- | --- | --- |
| **White-line road** | Build → Road "Tilled Soil Road", plus Build → Print "Green Field" | Pave one-tile-wide tilled soil first, then print Green Field on every road tile so the line runs unbroken down the middle. |
| **Pond or inland lake** | A pond dug in your homestead, or an inland lake shore | Flat and one-tile-sunken ponds are both supported. For single-bank fishing keep the pond 3 to 5 tiles wide; for wider ponds, loop the road around the whole pond. |
| **On the character** | Fishing rod, portable food | The rod is equipped through the `Tab` tool wheel automatically; keep food in the quick bar so it is eaten when stamina hits zero. |

## Full Example

![Full example: ring-segmented ponds with an inner loop track](../../../images/pond-fishing/example-en.png)

1. **Start**: stand on the white-line road and turn the camera so the line runs up the screen. Any straight stretch of a loop works as a start.
2. **Z bends at the four corners**: the inner track joins into a loop with stepped Z bends at the diagonal corners. The task follows the line smoothly through them, so there is no need to rebuild them as right angles.
3. **Sunken or waterfall ponds**: ponds one tile lower on the outer ring are detected directly. If the upper edge landing circle is hidden by bank grass, the task raises the aim point until it is visible before releasing.
4. **Grass land bridge**: a one-tile grass strip between neighbouring ponds is treated as a barrier by the AI, so it will not cast across the grass into the next pond.
5. **Shrubs beside the track**: low shrubs or open ground inside the track do not block the white line in the top-down view.
6. **Large trees moved two tiles inward**: moving trees that used to hug the track further inward removes crown occlusion entirely.

> [!TIP]
> You can reuse ring-shaped pond blueprints such as the "flower, tree, fish, bug" layout from [PetitMaker](https://petitmaker.com.cn/) with one small change: swap the large trees beside the track with the shrub cluster two tiles inward, so the crowns no longer cover the road. In practice, the task runs reliably as long as nothing blocks the track along the pond edge.

## Pond Terrain and Auto Adaptation

![Pond terrain: sunken pond A, grass land bridge B, real-bobber re-cast C](../../../images/pond-fishing/terrain-en.png)

- **Auto step to the shoreline wall**: after spotting a shadow the task steps toward the water until it reaches the bank, so a road that sits slightly further from the edge does not cause short casts or unreachable shadows; it returns to the line after reeling in.
- **One-tile-sunken pond (A)**: fishing from the bank of a sunken pond works directly. When the character stands on the south bank casting upward and the landing circle is hidden by the bank grass, the task raises the aim point until it is clearly visible before releasing.
- **Grass land bridge (B)**: when two ponds are separated by grass, the task checks whether water connects the bank to the shadow, so it will not cast across dry ground.
- **Real-bobber re-cast (C)**: if a shadow swims away at the moment of casting and the landing point grazes the edge, the task tracks the bobber and the shadow, reels in within seconds and re-casts once from the same spot. When several small fish gather around, it also keeps a generous waiting window instead of tugging early.

## Turns, Loops and Fold-Back Routes

![Pond loop: recommended for unlimited patrols](../../../images/pond-fishing/loop-en.png)

![Open fold-back route: Z bends plus end turn-backs](../../../images/pond-fishing/foldback-en.png)

![Z bend following the shoreline](../../../images/pond-fishing/zbend-en.png)

> [!NOTE]
> Key difference from [Auto Tree Chopping](tree-chopping.md): tree chopping forbids loops, but pond fishing fully supports them. If the site allows it, a loop around the pond is the most hands-off layout; if you can only pave one bank, keep **End-of-Road Action** at the default **Turn Back and Forth** and the task reverses automatically at the end.

- **Right-angle and Z bends**: both use continuous 2D path tracking, so the character follows the line smoothly around bends or sideways shifts. There is no need to make the shoreline perfectly straight.
- **No forks**: neither a loop nor a fold-back route may branch into a T or cross junction.

## Common Mistakes

### Fork

![Fork: the road branches off](../../../images/pond-fishing/mistake-fork-en.png)

The road branches and the task does not know which side to take. The route must be a single line or a single loop.

### Broken or Missing Line

![Broken line: one tile was never printed with Green Field](../../../images/pond-fishing/mistake-line-gap-en.png)

If one tile is missing the Green Field print, the task treats that tile as the end and turns back or stops early.

### Two-Tile-Wide Road

![Two-tile-wide road: an extra parallel strip of soil road](../../../images/pond-fishing/mistake-road-wide-en.png)

The road must be one tile wide. Extra soil road beside it confuses white-line centre extraction and the return-to-line step.

### Road Too Far From the Pond

![Road too far from the pond: stepped one tile outward](../../../images/pond-fishing/mistake-too-far-en.png)

Terrain and road are already offset by 0.5 tile, so stepping one tile further out puts the road 1.5 tiles from the water. The water view narrows and the step to the bank is easily out of range.

### Line Crossing a Wooden Bridge

![Line crossing a wooden bridge: no print possible on the bridge](../../../images/pond-fishing/mistake-bridge-en.png)

A wooden bridge cannot hold the white line, which breaks the patrol route. Keep the line on continuous solid shoreline.

### White Furniture Beside the Road

![White furniture beside the road: a lounger mistaken for the line](../../../images/pond-fishing/mistake-white-furniture-en.png)

White loungers, fences and similar furniture are mistaken for the white line at night. Keep furniture and decorations off the road and its edges.

### Tree Crowns Covering the Line or Start

![Tree crowns covering the line: a tree hugging the track](../../../images/pond-fishing/mistake-tree-shade-en.png)

In the top-down view a large tree hugging the track covers the white line. Move it two tiles inward and use low shrubs beside the track instead.

### Pond Too Wide to Reach the Far Side

![Pond too wide: far shadows exceed casting range](../../../images/pond-fishing/mistake-pond-too-wide-en.png)

When fishing from one bank, a pond wider than 5 tiles puts far shadows beyond casting range. For wide ponds, loop the road around the pond.

> [!WARNING]
> The task runs reliably as long as nothing along the pond edge or beside the road blocks the track, especially tree crowns hugging the road and bright white furniture such as loungers and white fences. If a blueprint plants trees beside the track, swapping them with the inner shrubs is the easiest fix.

## Starting the Task

1. At the bottom of the MaaPetit left sidebar, click **Add Task → Fishing, Cooking & Chopping**, then add and check **Pond Auto-Fishing**.
2. Make sure there is a fishing rod in the inventory and portable food in the quick bar.
3. In game, stand on the white-line road (at the start for an open route, on any straight stretch for a loop), turn the camera roughly so the line runs up the screen, and keep the stretch ahead clear of tree crowns.
4. Click **Start Tasks** (or press `F10`). Do not touch the mouse or keyboard afterwards.

While running, the task equips the rod, lowers the camera to the most top-down angle and patrols the line. It steps to the bank when a shadow appears, aims, casts and reels in, and records results in the separate "Pond Fishing" statistics.

The task stops when it reaches the planned catch count or a custom stop condition, when the long no-catch timeout fires, when an open route is set to stop at the end of the line and reaches it, when the bag is full, when there is no food left or multiplayer vitality runs out, or when you click **Stop Tasks** (or press `F11`).

## Options

| Option | Default | Description |
| --- | --- | --- |
| **Planned Catch Count** | `Unlimited patrol (Recommended)` | Patrols the pond line until the bag is full, food runs out or another stop condition fires; can also be set to 20, 50 or 100. |
| **Custom Stop Conditions** | `Off` | Enables a custom target catch count and a maximum run time in minutes; the task stops when either is reached. |
| **Stop After No Catch** | `5 minutes` | Stops automatically when no fish is caught for the configured number of minutes, to avoid idling on a stuck state. Set 0 to disable. |
| **Fish Shadow Target** | `All shadows (Default)` | Choose **All shadows**, **Prefer gold high-quality shadows** or **Only gold high-quality shadows**. |
| **End-of-Road Action** | `Turn back and forth (Recommended)` | On an open route, turns 180 degrees at the end and patrols back. Can be changed to **Stop at the end of the line**. Loop routes cycle through corners and ignore this option. |
| **Game Daylight (Sunrise / Sunset)** | `07:00 / 16:00` | Fill in the sunrise and sunset times set under **Weather Clock → Daylight** (server time, UTC+8). Leave the default if you never changed it; see below. |
| **Auto-Eat Food at 0 Stamina** | `On (Recommended)` | Presses `Z` to eat quick-bar food when stamina runs out; stops safely when no food is left. |
| **Record Caught Fish Names** | `On (Recommended)` | Runs OCR on the fish name and quality after reeling in and writes them to the separate "Pond Fishing" report. |
| **Auto-Claim Loomi Footprints** | `Off` | When enabled, also claims completed Loomi Footprint rewards while the task runs. |

### Filling In Daylight Settings

Pond fishing mainly relies on local AI semantic segmentation of the water surface and the white line, so it adapts to all lighting conditions. A daylight color range computed from server time (Beijing time, UTC+8) is kept as a secondary fallback.

- The game defaults to **sunrise 07:00 and sunset 16:00**. If you changed them under **Weather Clock → Daylight**, enter your own times (for example 06:00 / 18:00).
- Daylight changes in game take effect only after **06:00 the next day**; keep the previous values on the day you change them.
- If the values are invalid (day or night shorter than 6 hours, or a malformed format), the log reports it and falls back to 07:00 / 16:00.

## Troubleshooting

| Symptom | What to Do |
| --- | --- |
| The log says no white line was found under the character | Stand on the white line, turn the camera so the line runs up the screen and start again; make sure the line ahead of the start is not covered by tree crowns. |
| The task turns back or stops halfway | Check whether a tile is missing the Green Field print, whether the road became two tiles wide, or whether tree crowns or furniture block it. |
| Shadows appear but the task does not cast, or casts too short | Check that the road sits flush against the pond bank (the natural 0.5-tile offset, not stepped further out), and whether the pond is too wide for the shadows to be in range; for wide ponds, loop the road around the pond. |
| Odd behaviour near grass land bridges or wooden bridges | Never pave the white line across a wooden bridge. Grass strips between ponds are treated as barriers automatically; follow one side of the land bridge or loop around the pond. |
| The line is occasionally lost at dusk or at night | Make sure **Game Daylight** matches the Weather Clock, and that no bright white furniture sits beside the road. |
| Missed fish, stuck at the bank, wrong turns and similar problems | Turn on **Developer Mode** under **Settings → Debug** and run again, then pack the logs with **Settings → Debug → Export Logs** and send them in. |

## Pre-Flight Checklist

- [ ] Every road tile is Tilled Soil Road, one tile wide and unbroken, with no forks (either a pond loop or an open fold-back route).
- [ ] Every road tile is printed with Green Field, so the line is one continuous strip that also turns cleanly at corners and Z bends.
- [ ] The line sits flush against the pond bank (the natural 0.5-tile grass offset, not stepped further out), never crosses a wooden bridge, and single-bank ponds are a sensible width (3 to 5 tiles); wide ponds already have a loop.
- [ ] Nothing along the pond edge or beside the track blocks it (trees hugging the track have been moved inward or replaced with low shrubs, and no white furniture remains).
- [ ] A fishing rod is in the inventory and portable food is in the quick bar.
- [ ] Before starting, the character stands on the line with the camera roughly facing along it (line runs up the screen).
