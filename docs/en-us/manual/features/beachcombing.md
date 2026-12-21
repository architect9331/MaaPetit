# Coastal Patrol Auto-Beachcombing

The patrol catches shrimp, crabs (including hermit crabs), sea urchins, shells, langoustines, spiny lobsters and clawed lobsters. It ignores fish shadows. It follows the outer coastal fishing route and uses tongs throughout the task.

## Start a patrol

1. Stand at the outer edge of the shallows with open water in view. Stay clear of rocks and pier railings. Close the map, dialogs and other overlays.
2. Choose the **Coastal Auto-Beachcombing** preset or add **Coastal Patrol Auto-Beachcombing** to a flow. Make sure the Tab tool wheel contains tongs. Assign food to the quick slot if you want to use auto-eat.
3. **Shoreline Patrol Direction** defaults to automatic detection. A clockwise patrol keeps the sea on the left. A counterclockwise patrol keeps it on the right.
4. Set **Catch Limit** and start the task. The default is 20 confirmed catches. Keep the game window in the foreground.

![Daily totals, species, hourly rate and patrol options in the Chinese desktop client](../../../images/beachcombing/shore-stats.png)

The screenshot shows several sessions combined and a custom catch limit. The hourly rate depends on terrain and target density.

## Finding and following targets

The patrol equips tongs and follows the edge of deep water from above. On open stretches it pauses after about five seconds of travel and scans from straight ahead toward the shallows. It also checks for targets while finding the route again. For large crustaceans, the patrol holds the left mouse button to sneak, pauses for warning poses and waits for the yellow tongs icon before attempting a catch.

- **Detection Confidence** defaults to 25% for new targets.
- **Rechase confidence after a clamp** defaults to 18% for matching a nearby target of the same kind after an attempt. Shrimp, crabs, sea urchins and shells allow up to two consecutive retries. Lobsters and langoustines use a separate stealth strategy. Both fields accept whole numbers from 1 to 100. Lower thresholds can reduce misses but also increase false matches.

Detection continues immediately after each attempt. The count increases only when the reward notification or first-catch dialog confirms the catch. If the limit has not been reached, the patrol scans nearby for more targets before returning to the outer edge in the original direction.

## Results and troubleshooting

Enable **Record Beachcombing Harvest Stats** to switch between the latest session and daily totals. The task panel shows confirmed catches by species, duration and the hourly rate. Rates appear after 30 seconds.

- The log distinguishes attempts, confirmed catches, unconfirmed attempts and pending results. Exported message logs include match scores, retry decisions and the stop reason.
- Each run updates one UID-masked image in `debug/beachcombing/`. Completion, manual stops and interruptions save the last available frame. A forced process exit leaves the most recent checkpoint. The folder retains up to 12 exit images within 5 MiB.
- **Save additional diagnostic screenshots** is off by default. When enabled, up to three additional lost-target images are saved per run at least 60 seconds apart. Review images before sharing them.

If the patrol cannot find the route again, move to the outer edge of the shallows with deep water in view and restart. The patrol does not open the map. Include the time, message log and corresponding exit image when reporting a problem.
