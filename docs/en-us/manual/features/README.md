# Features & Task Queue

MaaPetit organizes tasks into top config tabs, each storing its own task order, toggles, options, and schedule.

## Built-in Presets & Tabs

Click `+` to add custom tabs or double-click a tab title to rename:

- **Daily Claims** (`DailyClaims`): Mail, Events, Footprints, Encyclopedia
- **Spot Fishing** (`Fishing`): Fixed freshwater/pool fishing
- **Coastal Fishing** (`CoastalFishing`): Shoreline patrol fishing
- **Auto-Cooking** (`AutoCook`): Batch stove cooking
- **Bazaar Bridge Fishing** (`BazaarBridgeFishing`): H-loop canal bridge fishing

## Queue Controls

- Click **Start** (`F10`) to run checked tasks top-to-bottom, or **Stop** (`F11`) to abort.
- Per-task buttons: `>` options, `▷` run this task only, `⌄⌄` run from this task downward.

## Add Task & Special Actions

Click **Add Task** at the bottom-left to insert gameplay tasks or utility steps (drag handles to reorder):

![Add task drawer](../../../images/add-task.png)

- **Auto Recovery** (`auto_recovery`): Runs configured movement/wait steps (`0.01-30s` each) after returning home.
- **Countdown / Wait Until**: Fixed delay or wait until a target clock time.
- **Run Program / Kill Process**: Launch external scripts or terminate processes.
- **Notification / Webhook**: Desktop toast or HTTP request.
- **Power Actions**: Screen off, sleep, mute, restart, or shutdown after completion.

## Auto Launch/Close, Schedule & Webhooks

- **Start / Close Game**: Add from **Game Control** and pair with **Schedule** for unattended runs (enable launch-at-login and minimize-to-tray in Settings).
- **Webhooks** (**Settings → General → Run Notifications**): Sends a `GET` request with `{title}` and `{content}` when a queue finishes naturally.

## Feature Guides

- [Daily Claims & Auto-Navigation](daily.md)
- [Auto-Fishing](fishing.md)
- [Auto-Cooking](cooking.md)
- [Auto Tree Chopping](tree-chopping.md)
- [Resident Assist](resident-assist.md)
- [Planning Workbenches](workbenches.md)
