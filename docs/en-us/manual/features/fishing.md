# Auto-Fishing

MaaPetit provides three fishing modes, selectable from the top preset tabs.

![Coastal patrol preset and options](../../../images/fishing-coastal.png)

## Choosing a Mode

| Mode | Where to Use | Preparation |
| --- | --- | --- |
| **Coastal Patrol** | Ocean beaches and shallows | Stand on dry sand or shallows, zoom camera all the way out, disable GPU filters |
| **Galactic Bazaar Bridge** | Bazaar canal arch bridge | Stand near the bridge entrance or any bridge corner |
| **Spot Fishing** | Freshwater ponds, rivers, or fixed spots | Face the water with a fishing rod equipped |

> [!IMPORTANT]
> Do not start **Coastal Patrol** at freshwater spots or inside town; it will detect the location and stop safely.

## Coastal Patrol Highlights

- **Offline vision**: Built-in shoreline segmentation, fish-shadow detection, and reticle classification; works across day/dusk/night and Windows HDR.
- **Navigation & recovery**: Skirts wooden piers, smooth-turns 180° at dead ends, and opens the `M` map to return to shore if pushed inland.
- **Auto recovery (off by default)**: Visits a friend via Friend Call and returns home if shore-finding fails or no-catch timeout triggers (requires a visitable friend; refreshes once per catch).

## Common Options & Tips

- **Target quality**: Spot fishing supports all shadows or gold-priority; Coastal adds gold-only.
- **Avoid competition (Bazaar)**: Skips to the next bridge corner if another player is already fishing there.
- **Auto aim (Spot)**: Tracks shadows automatically by default; switch to fixed cast hold on tight pools.
- **Auto eat**: On by default (`Z` when hunger hits 0); stops safely if out of food.
- **Stop limits & timeout**: Supports max catches, max active minutes (excluding focus-lost pauses), and coastal no-catch stop (default 5 min, `0` to disable).
- **Radiant screenshots (experimental)**: Coastal only; saves a PNG on radiant catches with bottom-right UID masked by default (`config/fishing_screenshots/`).

| Light theme | Dark theme |
| --- | --- |
| ![Radiant catch aurora light](../../../images/radiant-catch-aurora-light.png) | ![Radiant catch aurora dark](../../../images/radiant-catch-aurora-dark.png) |

Click the top-right stats icon to inspect daily `06:00`-grouped catch logs.
