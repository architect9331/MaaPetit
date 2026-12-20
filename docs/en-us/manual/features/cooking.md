# Auto-Cooking

**Auto-Cooking** batch-cooks a selected dish at any stove while letting you choose the maximum ingredient quality allowed for the run.

## Starting a Batch Run

1. Open **Add Task -> Fishing & Cooking** and add **Auto-Cooking** to your current tab.
2. Expand the task options to set the ingredient quality, batch size, and round limit.
   - **Ingredient Quality Range**: `White Only (Normal)`, `Blue & Below (Default)`, `Purple & Below`, or `Gold & Below`
   - **Auto-Max Batch Quantity per Round (5x)** is on by default. Turn it off to use the quantity shown in the game at the start of each round.
   - **Max Cooking Rounds**: `Unlimited (stop when out of mats or quality exceeds limit)` (default), `5`, `10`, `20`, `50`, or `Custom`. Choose `Custom` to enter 1–999 rounds. Each batch counts as one round, regardless of portion count.
3. Inside *Petit Planet*, interact with a stove to open the cooking screen and click the recipe you want to make.
4. Check **Auto-Cooking** in MaaPetit and click **Start Tasks** (default hotkey `F10`).

## Continuous Cooking Flow

- **Batch size** — With auto-max enabled, MaaPetit tries to cook as many portions as the available ingredients allow, up to 5 per round. It drags the slider to the right and uses `+` if dragging is unavailable or falls short. After adjusting the quantity, it checks the ingredient slots again before cooking.
- **Auto-save Miracle Feast Screenshots**: Off by default. The task looks for the tilted fork beside the Chinese or English result title. It also recognizes the English title if the fork is obscured. When it detects a Miracle Feast, the task waits 1.5 seconds and saves one PNG at the original game resolution. If the original size is unavailable, it takes a regular screenshot after the same pause. In 16:10 fullscreen mode, screenshots exclude any black bars above and below the game. UID masking is on by default. Leave the folder blank to use `config/cooking_screenshots/miracle_feast/`.
- **Fast cutscene & settlement skipping**: After each round starts, the agent skips the cooking animation, clears the dish and mastery summary screen, closes the *Item Obtained* popup, and returns to the recipe screen for the next round.

## Ingredient Quality Range & Confirmation Handling

Game stoves automatically fill ingredient slots with higher-rarity items once lower-rarity stacks run dry. Auto-Cooking enforces your chosen quality cap on every round:

1. **Two-Frame Slot Quality Verification**: Before clicking *Start Cooking*, MaaPetit samples the quality background color of every active ingredient slot on the right across two consecutive frames. If any slot exceeds your chosen quality cap—or shows an ambiguous/occluded background—the task halts immediately without starting the stove.
2. **High-Quality Confirmation Popup Handling**: When the game opens the *"This cooking session will use high-quality ingredients. Confirm?"* dialog:
   - Under **White Only (Normal)** or **Blue & Below (Default)**, MaaPetit immediately clicks **Cancel** and stops safely (also catching mixed stacks in multi-portion batches).
   - Under **Purple & Below** or **Gold & Below**, MaaPetit automatically clicks **Start Cooking** inside the popup to continue cooking.

> [!NOTE]
> With **Purple & Below**, the game may fill a shortfall in a multi-portion batch with gold ingredients. MaaPetit automatically accepts the same confirmation for both qualities. To reduce this risk, turn off **Auto-Max Batch Quantity per Round (5x)** and select **1 portion** in the game before starting.

> [!TIP]
> Looking for high-stamina dishes that require zero rare ingredients for AFK fishing? Open **Cooking Recipe Workbench -> Pantry Matcher**, pick the **Fishing Loop** preset, and keep **Ingredient Quality** set to `Normal Only (No Purple/Gold)`.

## Shop Bulk Buy Ingredients

When stocking up on Meat, Egg, and Milk in the grocery shop before a batch cooking session, add `shop_bulk_buy` (**Shop Bulk Buy Ingredients**) from **Add Task -> Fishing & Cooking**:

1. Open the grocery shop screen (on the **Groceries** tab) in *Petit Planet*.
2. Expand the task options in MaaPetit:
   - **Ingredients to Buy** (`ShopBuy_Items`): Check any combination of `Meat`, `Egg`, and `Milk` (all three selected by default).
   - **Loops Per Ingredient** (`ShopBuy_Loops`): Pick `5`, `10` (default), `20`, `30`, `50`, or `Custom Loop Count` (`1` to `999`). Each loop drags the quantity slider to maximum (10 units), confirms the purchase, and dismisses the *Item Obtained* overlay.
3. Every round strictly verifies the dialog header (*Purchase Item*), preview icon, exact item name, gold coin total bar, and max slider state before clicking Buy. If a non-grocery tab, forbidden keyword (such as recharge/exchange/insufficient funds), or unconfirmed settlement is detected, MaaPetit cancels safely and aborts cleanly with an error status.

## Recipe discovery and hints

Choose **Recipe discovery and hints** under **Add Task**. Open the cooking screen and choose the display profile that matches your resolution and window mode. Keep the game in the foreground during automation.

- **Overlay only** shows appliance, ingredient and quality hints in the regular catalog and ingredient picker without clicking or consuming ingredients.
- **Unlock selected recipe** picks ingredients and attempts to cook the selected unmastered recipe once.
- **Unlock recipes in batches** scrolls through the regular catalog and clicks only unmastered cards.
- **Batch free cooking** starts in the regular catalog or free cooking. The first run scans recipes before checking inventory by category. The planner supports up to three slots. Use the regular catalog for four-slot recipes.

Automatic modes consume ingredients. Both the quality cap and permission to use purple or gold ingredients apply. Reserves apply to each star rating separately before available quantities of the same ingredient and quality are added together. A clearly blank quantity counts as one. Unreadable quantities are skipped. For fish slots without a quality requirement, white and blue fish take priority. Purple or gold fish are used within your settings only after confirming that no eligible lower-quality fish remain above the reserve. Every click on **Start Cooking** counts as an attempt, including submissions rejected by the appliance.

Free cooking reuses local records for each account. The initial scan records both mastered and pending recipes. Only confirmed pending dishes from the regular catalog are eligible. If a reward is collected without a confirmed unlock, the attempt stays recorded. Cooking continues once the free cooking screen returns with empty slots. Enable **Rescan before free cooking** after unlocking recipes manually or increasing your cooking level. Free-cooking exclusives rely on local history, so manually prepared dishes may repeat. An interrupted scan preserves the previous pending list. A completed scan allows retries for recipes confirmed as unmastered. Unverified recipes keep their duplicate protection. If the first page is unreadable, check the display profile and include the capture size and a screenshot with the UID hidden in your report.

## Scan Cooking Inventory (Refactored)

**Scan Cooking Inventory (Refactored)** in the **Experimental Tasks** group reads your ingredient inventory from the game into the current account's cooking record. The Inventory tab and the **In stock** filter of the Cooking Recipe Workbench use this record.

1. Open the recipe list or Free Cook at the stove and keep the game in the foreground.
2. Run the task, either from your task flow or with **Scan inventory** on the Inventory tab of the Cooking Recipe Workbench (this leaves your task list unchanged). It switches to Free Cook, selects **All** at the top of the category strip, and reads the whole ingredient list from top to bottom.
3. When it finishes, it saves the count for each ingredient and star rating, replacing the account's previous inventory. If no account is recognized, it writes to the account currently selected in the client (or to the default record when there is no account yet).

The task only looks at and scrolls the list. It never selects ingredients or cooks. Running **Sync Album** first improves recognition: after a sync, the client saves the fish, shore creatures, crops and flowers collected in the in-game Album to the cooking record, and when an icon is not recognized at first, the scan compares it again only with collected ingredients of the same rarity. Forage, milk, meat and eggs are not in the Album and are compared as usual. While scanning, the progress window beside the game shows how many stacks were read and how many were not, with small pictures of the unread ones. Each unread stack is written to the log, and its picture is saved in a folder named after the run time under `debug/cooking_inventory_scan/`. When an icon covers a count, the task reads it again after the scan, using the digit shapes it already read clearly in the same scan. A stack whose icon or count still cannot be read, or that two neighboring pages read differently, is recorded as not fully read: the workbench Inventory tab marks its count with "?" and lists stacks whose ingredient was not recognized separately, and **In stock** and the portion estimates count them neither as available nor as none. The log says how many there were.

The task counts stacks by their position in the list and checks the row two neighboring pages share when it pages down, so two stacks that look alike are both counted and an overlapping stack is counted once. When it cannot confirm that it read the whole list (for example two neighboring pages do not line up, or the list has no scrollbar and the screen does not show where the list ends), it still writes what it read and marks the scan as not covering the whole list: ingredients it did not see keep their earlier counts, shown in grey italics on the Inventory tab with the time they were read. If the tray already holds ingredients, counts would be short, so the task stops; empty the tray and run it again. If Free Cook closes or the list scrolls unexpectedly, the task stops without writing anything.

This experimental task is rewritten on the new layered agent framework and does not affect **Recipe discovery and hints**.

## Scan Cooking Recipes (Refactored)

**Scan Cooking Recipes (Refactored)** in the **Experimental Tasks** group reads the unlock status and proficiency of every dish in the stove's recipe list into the current account's cooking record. The status labels and filters of the Cooking Recipe Workbench use this record.

1. Open the recipe list or Free Cook at the stove and keep the game in the foreground.
2. Run the task, either from your task flow or with **Sync cooking station** at the top of the Recipes tab of the Cooking Recipe Workbench (this leaves your task list unchanged). It returns to the recipe list, opens the Simple, Signature, Banquet and Secret tabs in turn, and from the top names each card from its dish picture. The proficiency comes from the bottom of each card: To master, Beginner, Proficient, Skilled or Perfect.
3. When it finishes, it records each dish it read as unlocked with its proficiency, along with your cooking level.

Dishes are named from the pictures on the cards, without selecting each one. In every tab it first selects one card to check the name. When it matches, the other cards are named from their pictures. When it does not, that tab falls back to selecting each card to read its name, and the log says so.

The task only views and selects recipes. It never cooks or explores. Cards locked by cooking level are not clicked. Dishes it did not read in a tab are recorded as locked only when the task read the tab from the top to the bottom of the list and the tab's collection count matches the dishes it read (the count leaves out dishes still to master, so it is not enough without reaching the bottom). The Secret tab shows no count, but it lists only the secret recipes you have learned. So once the task reads it to the end with every name read, the secret dishes it did not see are recorded as locked. When a card's proficiency is unclear, the recorded tier is kept. Cards it could not name are written to the log. If you stop the task, the recipe list closes, or the list does not scroll before reaching its top or bottom, the task stops and nothing is written.
