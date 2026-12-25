"""Layered agent framework, running alongside the existing agent code.

This package has what every feature shares: the basic operations and the little the upper layers have
in common. A feature is a package of its own with its layers inside: ``maapetit.agent.cooking``, and
``maapetit.agent.handbook`` (album and backpack), which may use cooking but not the other way round.

Layers, each talking only to the one directly below it:

- ``wiring``: assembly entries, one per task. Registers the task and, per callback, only
  constructs and injects: one L1 adapter, the L2 and L3 objects over it, then calls L4.
- ``l4``: features. Task flows and planners. Only sees L3 objects and side services.
- ``l3``: states and macros. Questions asked per action, multi-step procedures
  that return done / failed (with a reason) / interrupted. Only sees L2 objects.
- ``l2``: combinations. Detections within one observation, closed-loop actions
  that watch the screen while they act, multi-frame confirmation. Only sees L1.
- ``l1``: basic operations. One observation (frame, viewport, validity), operators (OCR),
  commands (click, wheel, drag, wait) that report not sent / sent / uncertain. The adapter
  over ``Runtime`` (``l1.runtime_adapter``) is constructed only by ``wiring``.

The existing code is the "stable edition". New code may call shared recognition
(``cooking.vision``), data and ``Runtime``, but not the stable cooking tasks and the
modules only they use, so those can be deleted as they are; it has its own copies of
what it needs from them. Existing code never imports a layer, except
``maapetit.agent.main`` importing the wiring entries.
Side services (game catalog, account records, logging, configuration) are
shared by both editions and never import a behaviour layer.

Each ported function names the stable-edition source it follows and the commit,
so later changes over there can be carried across.
"""
