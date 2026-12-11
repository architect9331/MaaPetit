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

## Auto-Cooking Plan

Click **Cooking Plan** in the top-right of the **Cooking Recipe Workbench** to open the filter panel:

- All recipes are selected by default; search by name, filter by category or appliance, and uncheck ingredient categories on the right. Recipes requiring an excluded category are removed from the plan automatically.
- **Save Cooking Plan** writes `config/cooking-plan.json`.
- Open the cooking screen and run the **Auto-Cooking Plan** task: it selects each planned recipe in order and cooks continuously.
- After each dish it checks for **Today's Proficiency Full** / **Daily Proficiency Cap Reached** and stops the current dish before moving on; when ingredients run out the whole plan ends.
- Unlearned recipes can be researched by the **Unlock Recipes** task: it scans the recipe list for `待掌握` cards, opens 探索菜肴, selects cookware and ingredients, and skips dishes with missing ingredients or full proficiency.
- In the open world, the **Enter Cooking Screen** task recognizes the Cooking prompt and presses F.
