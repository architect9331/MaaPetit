# Auto-Cooking

Continuously cooks the selected recipe on a stove while guarding high-quality ingredients.

## How to Run

1. Add **Auto-Cooking** under **Add Task → Auto Fishing, Cooking & Chopping**.
2. Open the stove cooking UI in-game and select your target recipe.
3. Choose the **Max Ingredient Quality** (default **Blue & Below**), then click **Start** (or press `F10`).

## Quality Guards & Options

- **Dual-frame slot check**: Verifies every ingredient slot before clicking Cook; stops immediately if quality exceeds the limit or a popup blocks view.
- **High-quality prompt**: Auto-cancels and stops for White/Blue limits; auto-confirms for Purple/Gold limits.
- **Single-batch safe**: Keeps the quantity slider untouched so odd remainders (1-4 items) finish cleanly without pulling in higher-tier substitutes.
- **Miracle Feast screenshot (off by default)**: Uses OCR to detect Miracle Feast and saves a native-resolution PNG (`config/cooking_screenshots/miracle_feast/`, bottom-right UID masked by default); may slightly slow results.
- **Max rounds**: Unlimited by default, or `5` / `10` / `20` / `50`.

> [!TIP]
> For manual cooking where you only want cutscene skipping, use **Cooking Assist** in [Resident Assist](resident-assist.md) instead.

## Shop Bulk Buy

Open the **Grocery** tab in the shop and run `shop_bulk_buy` before **Auto-Cooking**:

- Select **Meat**, **Eggs**, and/or **Milk** plus loop count (maxes the 10-item slider each loop).
- Validates dialog title, item name, and coin bar; aborts safely if the wrong tab or insufficient coins appear.
