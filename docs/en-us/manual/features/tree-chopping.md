# Auto Tree Chopping

Walks along a continuous white line, chops trees on both sides, picks up logs, and stops at the end of the line.

> [!IMPORTANT]
> Row order from left to right: **Shrub → Tree → Chop spot → White line → Chop spot → Tree → Shrub** (one side works too). Keep the white line 1-tile wide and continuous, place trees next to chop spots, and place 3 shrubs or water channels behind each tree.

![Legend for white line, chop spots, trees, shrubs, start, end, and mistakes](../../../images/tree-chopping/legend-en.png)

## Route Layout

![Single row structure](../../../images/tree-chopping/row-en.png)

- **White line**: 1-tile-wide **Plowed Dirt Road** stamped with **Turf Field** on every tile.
- **Chop spots**: **Raw Sand Road** directly next to the white line (leave at least 1 tile between spots on the same side; keep away from corners).
- **Trees**: Directly outside each chop spot (1 tile away from the white line).
- **Shrubs behind trees**: Place 3 shrubs (or water channels) on the 3 tiles directly behind each tree so logs stay on the road side.

![Complete route example](../../../images/tree-chopping/example-en.png)

| Road on the right | Road below |
| --- | --- |
| ![Shrubs in a column on the left of the tree](../../../images/tree-chopping/shrub-column-en.png) | ![Shrubs in a row above the tree](../../../images/tree-chopping/shrub-row.png) |

| Right-angle turn | Z-turn |
| --- | --- |
| ![Right-angle turn](../../../images/tree-chopping/turn-right-angle-en.png) | ![Z-turn](../../../images/tree-chopping/turn-z-en.png) |

## Common Layout Mistakes

| Forked road | Closed loop | Missing white line |
| --- | --- | --- |
| ![Forked road](../../../images/tree-chopping/mistake-fork-en.png) | ![Closed loop](../../../images/tree-chopping/mistake-loop-en.png) | ![Missing white line](../../../images/tree-chopping/mistake-line-gap-en.png) |

| 2-tile-wide road | Adjacent chop spots | Chop spot by a corner |
| --- | --- | --- |
| ![2-tile-wide road](../../../images/tree-chopping/mistake-road-wide-en.png) | ![Adjacent chop spots](../../../images/tree-chopping/mistake-points-adjacent-en.png) | ![Chop spot by a corner](../../../images/tree-chopping/mistake-point-corner-en.png) |

| Gap between tree and spot | White furniture near the road |
| --- | --- |
| ![Gap between tree and spot](../../../images/tree-chopping/mistake-tree-gap-en.png) | ![White furniture near the road](../../../images/tree-chopping/mistake-white-furniture-en.png) |

## How to Run

1. Open **Add Task → Auto Fishing, Cooking & Chopping** and enable **Auto Tree Chopping**.
2. Carry an axe and put food on your quick slot.
3. Stand on the first white-line tile facing down the line, then click **Start** (or press `F10`).

## Options & Troubleshooting

- **Sun hours (default `07:00` / `16:00`)**: Match your in-game Weather Clock settings (server time UTC+8; changes apply next day at `06:00`). Wrong values cause misses at dusk/night.
- **Chop hold (default `3.5s`)**: Increase if trees are left standing; decrease if swinging after felling.
- **Auto eat at 0 hunger**: On by default (`Z`); stops safely if out of food.
- **"White line not found"**: Stand squarely on the first tile and point the camera straight along the line.
