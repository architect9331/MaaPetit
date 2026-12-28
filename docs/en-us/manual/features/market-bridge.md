# Star Friends Market Import

The community market's "Publish Glenn Shop Items" and "Report Crop Prices" forms support three data sources: manual input, reading from the game (OCR), and Star Friends Market import. The third option lets you copy shop items and daily crop prices from the official Star Friends Market event page in one click, then auto-fill the publish form back in MaaPetit — no retyping, no in-game recognition needed.

## How It Works and Privacy Boundary

The bridge is a userscript that runs in your own browser: it reads the shop items and crop prices already rendered on the market page and writes them to the clipboard as JSON. Your login session never leaves the browser. The MaaPetit client only receives item names, prices, and the star code from your clipboard; it never touches cookies, tokens, authkeys, or any other credentials, and no new network recipient is introduced. Publishing still follows the existing "review before publish" flow with unchanged authorization boundaries.

## Installing the Script

1. Install the Tampermonkey extension in your browser (Chrome, Edge, or Firefox).
2. Open `https://raw.githubusercontent.com/architect9331/MaaPetit/main/client/public/market-bridge.user.js`; Tampermonkey pops up an install page — confirm it. You can also add it from the Tampermonkey dashboard via "Create new script → Import from URL".
3. The client package ships the same `market-bridge.user.js` inside its frontend static assets (mirroring `client/public/` in the repository), so you can import it from the local file instead.

The script only activates on the Star Friends Market event page at `act.mihoyo.com` and does nothing on other sites.

## Usage

1. Open the Star Friends Market page in your browser (entered from the Fanxing Archive) and make sure shop items and today's crop prices are loaded.
2. Click "Copy market data to clipboard (MaaPetit)" in the Tampermonkey menu. The popup shows how many shop items and price entries were copied.
3. Back in MaaPetit's community market, click "Import from Star Friends Market" in the "Publish Glenn Shop Items" or "Report Crop Prices" dialog.
4. The data fills the item list or the price rows automatically; an empty star code, nickname, or UID is completed for you. Review the content and publish as usual.

## Fallback

- If you have no browser extension installed or clipboard reading is blocked, the import button expands a paste box; paste the JSON copied by the script and click "Import".
- Crop prices still accept the existing `crop:price` text format and manual entry; the import feature does not change those inputs.

## Limitations

- This feature is available on the CN server only (aggregator source: Starlight Station). International servers use gameta.gg with a different data source and are out of scope. Crop prices are validated against the 17 crops in the official price range table, and seeds or unknown crops are skipped.
- At most 50 entries per category are imported; anything beyond is truncated with a notice. Shop item names longer than 15 characters are rejected and skipped.
- Out-of-range prices and duplicate items are skipped without affecting the remaining entries.
- If the data is past the market refresh time (crop prices expire and refresh daily at 06:00 / 12:00 / 20:00 China time; shop refreshes daily at 06:00) you get a stale-data warning, but the import still proceeds — verify it yourself. The clipboard payload carries the current expiry and next refresh timestamps, for verification and for future subscription-style features.
- The price multiplier (`pct`) stays in the clipboard payload only; it is never auto-written into notes nor published. Add it to notes manually if you want.

## Troubleshooting

- "Please log in to your HoYoverse account on the market page first": the page is not logged in; log in and copy again.
- "Page state not ready yet": the market data has not finished loading; wait until the page renders fully and retry.
- Nothing happens after clicking Import: make sure the clipboard holds the JSON copied by the script (it starts with `{"source":"hyg_wet_market"`); other sources are rejected.
- "Unsupported data version": update both the bridge script and the MaaPetit client.
