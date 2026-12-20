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

## Auto-Cooking (Refactored)

**Auto-Cooking (Refactored)** in the **Experimental Tasks** group is Auto-Cooking rewritten on the new layered agent framework. It sits beside the original **Auto-Cooking**, and neither affects the other.

- **Selected dish** (default): like Auto-Cooking, each round sets the batch size, skips the cutscene and result pages, and checks the ingredient slots on two frames before cooking, stopping when a slot is above the selected quality range. By default it cooks until the ingredients run out; **Portions** below can limit it.
- **Portions** (shown with Selected dish): how many portions to cook in all; the default 0 cooks until the ingredients run out. With a count, the rounds are worked out as for the recipe list: each round makes up to 5, set on the quantity bar before cooking, and the last round is set to what is left; below the Proficient tier each round makes 1; when the count on the bar cannot be read, the task stops. **Auto-Max Batch Quantity per Round** then has no effect.
- **Recipe list**: in **Recipe list**, open the dropdown to add dishes (typing a name filters it, if you like), enter the portions to the right of each dish, and use the arrows to change the order. A dish with 0 portions cooks until the ingredients run out. The task works out the rounds: each round makes up to 5, set on the quantity bar left of Start Cooking, and the last round is set to what is left, so 12 portions cook as 5, 5 and 2. The task finds these dishes in the recipe list and cooks them in turn. Dishes not learned yet or short of ingredients are skipped, and at the end the log lists how many portions each dish got and why it stopped. Each dish can also choose ingredients for its slots and be marked Unlock first, as described below. With an empty list, the selected dish is cooked. When the list has entries but none of them is a dish the task knows, it cooks nothing and says so in the log instead of cooking the selected dish.
- **Ingredient stars** (shown with Recipe list): 1★ only, 2★ & below, or Any stars (default). It limits only the ingredients the list chooses. An ingredient with a star range of its own in **Reserve** follows its own.
- **Reserve** (shown with Recipe list): pick an ingredient the dishes of the list can use and enter, per star level, how many of it to leave after cooking; you can also choose which star levels of it to use. Only slots whose ingredient the list chooses keep it.
- **Stop when today's proficiency is full**: when on, a dish that shows its proficiency is full for the day is not cooked further, and a recipe list moves on to the next dish.

Rounds and stops work as in the original Auto-Cooking: a round counts once the cooking screen is back, without needing to see the reward page, and when the backpack-full toast appears, it stops without counting that round. These things differ:

- When the skip button is never recognised during the cutscene, it presses Esc once and says so in the log instead of waiting for the timeout.
- Before clicking Start Cooking, the button, the slot quality, the chosen ingredients and **Stop when today's proficiency is full** are all checked on the last frame. When the window lost focus or another input was sent after that check, it does not click the old position: it checks again first. When a frame cannot tell what a slot with a chosen ingredient holds, it looks at two more; when the slot holds another ingredient, or three frames cannot tell, it stops and saves a failure record (the whole frame, with each chosen slot's wanted ingredient, what it was taken for and the match scores).
- When the portions are set (in the list or in **Portions**) or the list chooses ingredients, each round counts the portions read off the quantity bar. On the last frame the bar must be readable and show from 1 up to the most the round may cook (the least of the portions left, the portions the chosen ingredients allow, and 5). When it cannot be read, it looks twice more and then stops instead of assuming the target. To set the quantity it clicks − or + as many times as the difference in one run, reads the count once after it, and makes up a shortfall with another run, at most 3 runs and 12 clicks in all.
- Below the Proficient tier, the cooking screen has no quantity bar and each cook makes 1 portion. Only when two frames in a row show no quantity bar (no count bubble, no + and no bubble saying how many portions can be cooked) does the task cook and count 1 portion, without setting the quantity, so N portions take N rounds. When the dish reaches Proficient along the way and the bar appears, rounds go back to up to 5. When the cooking record puts the dish at Proficient or above but the screen shows no quantity bar, the task stops and reports that it did not complete.
- When Start Cooking gets no response, it clicks once more only if the screen stayed on the cooking screen without a focus change, every check passes again and the quantity is unchanged; it never changes ingredients or the quantity before that click. When it cannot tell whether the click started cooking (the window lost focus in between, say), the task stops without counting the round and the log asks you to check the ingredients used in your backpack.

When a count or star level in the task options is not valid (portions negative or not a whole number; the reserve of a star level of an ingredient not 0 or a positive whole number, a star level the ingredient does not have, or a star range with no star level in it), the task stops before doing anything in the game, and the log names the dish or ingredient. Portions left out take the default; 0 keeps its meaning: cook until the ingredients run out, or for a dish marked **Unlock first**, only unlock it.

Reaching the portions, running out of ingredients, today's proficiency being full, a full backpack, and stopping by the quality range or the chosen ingredients' rules all count as a normal end. When the quantity cannot be set or read, Start Cooking gets no response, the result page times out, the cooking screen closes, or it cannot tell whether cooking started, the task reports that it did not complete. The portions already cooked are still listed in the log and recorded, and the dish is not cooked again on its own.

The **Auto-Cook** tab of the Cooking Recipe Workbench lets you line up dishes and portions and start them with **Start cooking** (Windows desktop client only). Its plan is used only when started from the tab. Run from your task flow, the task uses its own options. Both are edited with the same lists and offer the same settings: the recipe list (portions, chosen ingredients and **Unlock first** for each dish), ingredient quality, ingredient stars, skipping dishes whose proficiency is full today, and the reserve. With an inventory record for the current account, both estimate from it how many portions each dish can make.

### Chosen Ingredients

On the tab, or in the task's **Recipe list**, each dish lists its ingredient slots below it, counted from the top of the right side of the cooking screen. For each slot you can pick an ingredient that fits it from a dropdown; slots left at **Game's choice** get the game's own choice. With an inventory record, the dropdown shows how many of each ingredient can be used within the range, most first.

 Before the first round, the task opens the slot, switches to the ingredient's own tab (shorter than All, which it falls back to when the tab does not show it), reads the stock of that ingredient at each star level within the quality range, takes out what the game placed with the − on its badge, and puts in enough for the round, fewest stars first. In later rounds the game keeps the choice, so the slot is opened again only when the stack used last runs short of a round, but the slot icons are checked before every click of Start Cooking. With a chosen ingredient, no more portions are cooked than its stock holds: when the portions exceed it, the dish stops and the summary says why, because the game would quietly fill the gap with another ingredient while the cooking screen still shows the chosen one. Portions set to 0 cook until the chosen ingredient runs out. When one ingredient is chosen for several slots, each portion takes one from each of them, so the portions it allows are its stock divided by the number of those slots. When the ingredient is not in the list or the swap fails, the dish stops too.

The Ingredient stars setting (1★ only, 2★ & below, Any stars) affects only two things: the servings estimated from the stock, and the stock read and the stacks used for a chosen ingredient. An ingredient with a star range of its own in **Reserve** uses that range for both. Slots filled by the game are not limited by it. The estimate also leaves out ingredients above the Ingredient quality setting.

### Reserve

The **Reserve** is set per star level: for each ingredient, enter how many 1★, 2★ and 3★ to leave at least after cooking; a level left empty keeps none, and an ingredient without star levels has a single number. The same row can set the ingredient's star range: turn on some of 1★, 2★ and 3★, and slots with that ingredient chosen use only those levels; with none on, the task's Ingredient stars setting applies. On the tab or in the task's **Reserve**, choose **Add an ingredient to keep** from the ingredients the dishes of the list can use and enter the counts per star level.

In a slot with that ingredient chosen, the task reads the stock of each of its stacks and counts each star level on its own: a level within the star range may give its stock less its reserve, never below 0, and the stacks of that level outside the quality range count toward its stock; a level outside the star range gives none. The ingredient may give the sum over its levels. It fills from the fewest stars up and never goes past the reserve of a level. When the portions need more, the dish is not cooked, and the log gives the stock, the reserve and what may be used of each level (for example: 1★ only, 1★ has 207, keeps 300, 0 usable). When the count of a stack that a level's reserve needs cannot be read, the dish is not cooked either. Portions set to 0 cook until each level is down to its reserve. When one ingredient is chosen for several slots, what may be used is split between them, and together they never go past the reserve. Stacks of an ingredient with star levels that show no stars in the list are not used while it has a star range of its own or a reserve on a star level, because their level cannot be told. A slot the plan leaves to the game is looked at before the first round when it can take an ingredient with a reserve, on the cooking screen without opening it. If it shows that ingredient, the task takes the slot over and refills it under the rules above. If it shows another ingredient, the dish is held to that ingredient's count in the inventory record, so the game never runs short of it and quietly makes it up with one kept back; without a count in the record the slot is taken over to read the list. If the slot cannot be told, the dish is not cooked. A slot still shows one ingredient after the game made one up, so holding the dish this way relies on the record: cooking elsewhere since the inventory scan leaves it too high.

After each round the task takes what each slot used off the account's inventory record. A chosen slot filled from one stack comes off that stack's star level; anything else comes off the lowest levels first. A slot that cannot be told, or a round whose batch did not read, is left out and said in the log.

Each row of the editor shows the stock of each star level and how many can still be used, worked out as you edit from the row's star range and reserve and the counts read into the current account's inventory record; without an inventory record it shows **No inventory record** and estimates nothing. When a level keeps more than its stock, or nothing is left to use, the row turns red and says that a dish with this ingredient chosen will stop. The stock estimate takes the reserve off by the same rule.

A reserve saved in the old format (one number for every star level together) still reads: the agent keeps it as before, and the editor marks the row **Old format** with the total. Changing anything in the row switches it to per star level, and the total is not split between the levels for you. When the task's reserve cannot be read, the task cooks nothing and says so in the log.

### Unlock dishes the game has not learned

A dish the game has not learned yet (selecting it in the game shows the explore button instead of Start Cooking, and the workbench shows Locked or To master) is marked **Unlock first** when you add it to the tab's plan or the task's recipe list. Click the mark to switch it. While it is marked, the portions are what to cook as usual after unlocking, and 0 only unlocks.

When the plan starts, the task first finds the dish in the recipe list:

- It already shows Start Cooking, or the button for missing ingredients: the game knows it, so it is recorded as unlocked and nothing extra is cooked.
- It shows the explore button: the task switches to Free cooking and empties the tray. For each slot it takes the candidate in stock with the lowest quality and the fewest stars (within Ingredient quality and Ingredient stars, or an ingredient's own star range; a slot with a chosen ingredient uses only that one; an ingredient with a reserve gives, star level by star level, only what the list shows beyond it), switches to the dish's cooking tool, checks the tray, the tool and Start Cooking, and cooks once. Only when a result page names the dish, as explored or as made for the first time, is it recorded as unlocked in the current account's cooking record. When the result pages were missed, the dish also counts as unlocked if the recipe list shows Start Cooking for it afterwards.
- It is not in the recipe list (its cooking level is not reached, or the secret recipe is not obtained yet): it is skipped and nothing is spent.

In these cases the dish is skipped, the tray is emptied first, and the summary says why: a slot has no usable ingredient within the ranges; the ingredients it could put together might also make another dish; the dish has four slots (Free cooking takes at most three, so unlock it yourself with the explore button in the recipe list); the game says an ingredient cannot go into that tool. Once Start Cooking has been clicked without a confirmed unlock, the dish is not cooked a second time.

## Deciding what to keep after cooking

On Windows, open **Cooking → Dish sales**. Open the sell screen at Glenn’s Goods with nothing selected. Click **Scan dishes** and keep the game in front. The scan filters to Food and temporarily selects items to read details. It clears these selections before scrolling to the next page.

Each row represents one stack. Expand it to adjust quantities at each price. Non-dishes and unverified stacks are skipped. For example, if two servings each restore 70 Strength and sell for 31 and 53 coins, a threshold of 2 keeps the cheaper serving.

- **Strength / coin** keeps servings at or above the threshold, using the unrounded ratio.
- **Reserve** counts protected and manually retained servings first, then keeps the highest ratios until the target is met. Whole servings can put you over the target.
- Protect buffs or perfect dishes, or edit sale quantities per price. Edits override the policy until reset.

**Select for sale** rechecks the target stacks and selects individual servings. Review the selection and confirm the sale yourself. The tool never sells or eats anything. Check for remaining selections after a stop or error. Rescan after changing accounts, inventory or sort order.
