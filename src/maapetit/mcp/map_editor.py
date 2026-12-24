"""Opt-in access to the minimap drawing, independent of account configuration."""
from maapetit.map_editor.workspace import request

ENABLED = False
RECT = {"type": "array", "items": {"type": "integer"}, "minItems": 4, "maxItems": 4,
        "description": "Inclusive [x0,y0,x1,y1], zero-based, north-west origin."}
REV = {"type": "string", "description": "Current revision from map_read."}
OPS = {"type": "array", "minItems": 1, "maxItems": 512, "items": {
    "type": "object", "required": ["tool", "rect"], "additionalProperties": False,
    "properties": {
        "rect": RECT,
        "tool": {"type": "string", "enum": ["raise", "lower", "water", "fill", "road", "unroad",
                                             "flatten", "zone", "reset"]},
        "level": {"type": "integer", "minimum": 0, "maximum": 9},
        "zone": {"type": "string", "enum": ["home", "park", "farm", "reserve", ""]},
    }}}

TOOLS = {
    "map_read": (lambda a: request("read", a),
                 "Read design summary or up to 1024 cells [x,y,designLevel,surface,zone,locked,mask,elevationCm]. "
                 "Mask bits 1/2/4/8/16/32/64: open/beach/sea/riverbank/cliff/fishing/farmland. "
                 "Real island levels are unknown; design starts at relative zero. Respect region.",
                 {"rect": RECT}, []),
    "map_validate": (lambda a: request("validate", a),
                     "Check proposed drawing strokes without saving. flatten sets level. One height per water stroke.",
                     {"revision": REV, "ops": OPS}, ["revision", "ops"]),
    "map_propose": (lambda a: request("propose", a),
                    "Queue one drawing for human preview in the minimap. Cannot control the game. Use a unique id.",
                    {"revision": REV, "id": {"type": "string"}, "ops": OPS}, ["revision", "id", "ops"]),
    "map_diff": (lambda a: request("simulate", a), "Simulate current selection without game input.",
                 {"revision": REV}, ["revision"]),
}
