# Auto-Cooking

**Auto-Cooking** batch-cooks a selected dish at any stove while letting you choose the maximum ingredient quality allowed for the run.

## Starting a Batch Run

1. Open **Add Task -> Fishing & Cooking** and add **Auto-Cooking** to your current tab.
2. Expand the task options to configure **Target Recipe Name**, **Ingredient Quality Range**, and **Max Cooking Rounds**:
   - **Target Recipe Name** (optional): Leave empty to use the recipe already selected in game. When filled in, the task scrolls the recipe list and selects the matching name automatically before cooking; the name must exactly match the in-game public-beta recipe name.
   - **Ingredient Quality Range**: `Blue & Below (Default)`, `Purple & Below`, or `Gold & Below`
   - **Max Cooking Rounds**: `Unlimited (stop when out of mats or quality exceeds limit)` (default), or `5`, `10`, `20`, `50` rounds
3. Inside *Petit Planet*, interact with a stove to open the cooking screen and click the recipe you want to make (or leave it to the optional target-name auto-selection).
4. Check **Auto-Cooking** in MaaPetit and click **Start Tasks** (default hotkey `F10`).

## Continuous Cooking Flow

- **Leaves the quantity slider untouched**: MaaPetit cooks one round at a time without dragging the bottom quantity bar, so it cleanly finishes leftover stacks even when fewer than 5 portions remain.
- **Fast cutscene & settlement skipping**: After each round starts, the agent skips the cooking animation, clears the dish and mastery summary screen, closes the *Item Obtained* popup, and returns to the recipe screen for the next round.

## Ingredient Quality Range & Confirmation Handling

Game stoves automatically fill ingredient slots with higher-rarity items once lower-rarity stacks run dry. Auto-Cooking enforces your chosen quality cap on every round:

1. **Two-Frame Slot Quality Verification**: Before clicking *Start Cooking*, MaaPetit samples the quality background color of every active ingredient slot on the right across two consecutive frames. If any slot exceeds your chosen quality cap—or shows an ambiguous/occluded background—the task halts immediately without starting the stove.
2. **High-Quality Confirmation Popup Handling**: When the game opens the *"This cooking session will use high-quality ingredients. Confirm?"* dialog:
   - Under **Blue & Below (Default)**, MaaPetit immediately clicks **Cancel** and stops safely (also catching mixed stacks in multi-portion batches).
   - Under **Purple & Below** or **Gold & Below**, MaaPetit automatically clicks **Start Cooking** inside the popup to continue cooking.

> [!NOTE]
> Under **Purple & Below**, if you manually raise the in-game batch slider above 1x and a purple stack has fewer items left than the batch size, the stove may pull gold items into that final batch using the same confirmation dialog. Keep the slider at 1x (default) or leave spare purple stock if you want to keep gold items untouched.

> [!TIP]
> Looking for high-stamina dishes that require zero rare ingredients for AFK fishing? Open **Cooking Recipe Workbench -> Pantry Matcher**, pick the **Fishing Loop** preset, and keep **Ingredient Quality** set to `Normal Only (No Purple/Gold)`.

## Auto-Cooking Plan (whole cookbook)

**Auto-Cooking Plan** only cooks; it never explores. It reads the whole recipe list of the cooking screen — every page of every difficulty tab:

- Run **Enter Cooking Screen** first (it recognizes the Cooking prompt in the open world and presses F), or open the cooking screen yourself.
- Every visible card is read in turn (three per row, row positions detected from the frame, never assumed); a card is selected and only the button at its bottom right decides: **Start Cooking** means cook it until proficiency is full or the ingredients run out; **Today's Proficiency Full** and **Insufficient Ingredients** are skipped.
- **Unlearned dishes are always skipped** (the log says so). To unlock dishes run the separate **Unlock Recipes** task — cooking and exploring are two tasks and neither stands in for the other.
- Level-locked dishes are neither opened nor explored: a card that prints `Lv. N` (top centre) while the **Cooking Ability** level at the top right is still below N is skipped as a whole, and the log says so. The **Banquet** tab needs cooking level 8; below that the whole tab is skipped (a tab that shows its level gate is skipped the same way). The level rises as dishes are cooked, so every pass re-judges the cards; a whole round over all tabs that changed nothing reads the level again, and if it rose, one more round follows to pick up the newly unlocked dishes.
- Dishes this run has dealt with are remembered by name, so a list that re-sorts itself never gets the same dish twice. The moment a dish turns into **Insufficient Ingredients** the list is flicked back to its first row and the tab is read again from the top.
- The list is paged with slow drags (it ignores the mouse wheel), 2.5 rows (384 px) per page; after each drag only whether the list moved is judged — no re-drag correction, because the list swallows 14–44 px of every drag. At the end of a tab the next tab follows; a tab that brings no new action ends the run once all tabs have been read.

**After Proficiency Is Full** offers two modes, defaulting to Continue in Place:

- **Continue in Place (default)**: stay on the current screen, re-read it and carry on from the same slot, card after card. Faster, but a re-sort elsewhere in the list may take one more pass to catch up.
- **Back to the Top**: after every handled card the list is flicked back to the tab's first row and scanned again from page one, with handled dishes skipped by name. A re-sort cannot be missed, at the cost of more paging the further the scan goes.

In either mode a dish running out of ingredients sends the scan back to the top immediately — the list has already re-sorted.

**Unlock Recipes** does the exploring: only the slots still shown as `?` are filled. The category rail is calibrated by opening each icon and reading the category name above the grid (no fixed coordinates); ingredients are then identified by matching their icons against the local icon library (`resource/data/ingredient_icons`, generated offline from the game data; rebuild with `scripts/build_ingredient_icons.py`). A slot that only asks for a category takes any item whose plate ring is within the quality range (gold is never used; a 特优 slot takes purple only); a slot that names one ingredient is only filled when its icon really matches — nothing is guessed and nothing is hovered. A picked item is confirmed by the count-and-minus badge above its cell; the exploration starts only after every slot is filled.

**Fish slots (the 水生生物 page) are not identified by icon species — the order of the page decides.** The page lists 顶级 -> 特优 -> 普通 from the top and, inside each quality, freshwater fish come before sea fish, so a top / purple / normal slot that wants a freshwater fish (or names no water) takes the **first** fish of that quality, while a sea-fish slot takes the **last** one. Trailing cells of the last row may be empty, so the page is read by what is filled. After picking, the icon is used once as a water check; when it cannot be read the page order stands, and only a clear opposite is skipped (the other end of the same quality is tried).

**Ingredient Quality Range** defaults to Purple & Below (purple ingredients are allowed and the high-quality popup is confirmed automatically; gold stops the dish); Explore Dishes picks ingredients within the same range. **Max Rounds per Dish** defaults to unlimited.

Optional filter: click **Cooking Plan** in the top-right of the **Cooking Recipe Workbench**, search by name, filter by category or appliance, and uncheck ingredient categories on the right. **Save Cooking Plan** writes `config/cooking-plan.json` and the task then only cooks the planned dishes. Without a plan file the whole cookbook is covered; dish names can also be typed directly into the task's **Recipe names** option (comma separated).

To unlock the handbook without cooking, run **Unlock Recipes** on its own: it looks only at the 待掌握 marker printed on each card and never opens the rest; an unlearned card is opened just to read its name (the cook button is not read), the exploration fills the slots still shown as ? and starts after the cookware is picked, then the list is read again. Dishes above the cooking level, missing from the recipe table, unreadable, or whose exploration failed are skipped, and nothing is explored twice. It never cooks, and its log carries no cooking wording.
