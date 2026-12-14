# Resident Assist

Enable the **Resident Assist** toggle on the right dashboard (default hotkey `F9`) to automate repetitive inputs during manual play. It pauses automatically whenever the task queue runs and resumes afterward.

![Resident Assist manager modal](../../../images/resident-assist.png)

## Available Toggles

Click **Manage** on the Resident Assist card to toggle individual helpers (only **Auto Dialogue** is on by default):

| Helper | Default | Behavior |
| --- | --- | --- |
| **Auto Dialogue** | On | Advances speech bubbles (default `F`) and respects branch/neighbor safeguards |
| **Auto Pickup** | Off | Presses interact when enabled `[F]` prompts appear |
| **Auto Reel** | Off | Detects bites after manual casts, manages tension, and logs purple/gold/radiant catches |
| **Auto Eat** | Off | Presses `Z` to eat quick-slot food when hunger hits 0 and no UI overlay blocks input |
| **Auto Jump** | Off | Presses Space when yellow climb/jump prompts appear |
| **Auto Sprint** | Off | Holds Shift automatically while moving |
| **Auto Tide-Catch** | Off | Clicks automatically on yellow beachcombing prompts |
| **Auto Bug Catch** | Off | Clicks automatically on yellow bug-catching prompts |
| **Resident Harvest Stats** | Off | Tracks manual harvest counts in the background for the stats panel |
| **Auto Rhythm Challenge** | Off | Reads stage cues visually and presses `A`/`W`/`D` on beat (works muted) |
| **Cooking Assist** | Off | Skips stove cutscenes, speeds up results, and closes the item-received popup |
| **Crafting Assist** | Off | Skips crafting cutscenes and speeds up result screens |
| **Auto Claim Footprints** | Off | Claims visible Loomi Footprints rewards when you open the handbook |
| **Auto Claim Encyclopedia** | Off | Claims gift-badged rewards when you open the Encyclopedia |

## Dialogue Strategy & Neighbor Protection

Configure under **Settings → Task Settings → Game Keys & Dialogue**:

- **Advance Key**: `F` (recommended), `Space`, or Left Click.
- **Choice Policy**: Pick first option (recommended), single option only, or pause on choices.
- **Skip Neighbor Menus** (default on): Pauses when choices contain neighbor/shop keywords (`Gift`, `Shop`, `Starlight Travel`, `Goodbye`, etc.); add custom exclusions in the blacklist.

## Auto Pickup Filters

Configure under **Settings → Task Settings → Auto Pickup Filters**:

- **Pick (`[F] Pick`)**: On by default for drops, shells, flowers, and weeds.
- **Harvest (`[F] Harvest`)**: Off by default to protect crops kept for mutations.
- **Snowball (`[F] Pick Snowball`)**: Off by default.
- **Open (`[F] Open`)**: Off by default; matches exact `[F] Open` chest prompts.
- **Blacklist / Whitelist**: Blacklist overrides all switches and whitelist; separate keywords with commas or spaces.
