"""Import rules of the layered framework (``maapetit.agent.next``) and of the packages on it.

- ``next`` has what is general. ``cooking`` and ``handbook`` keep their layers (``l2``, ``l3``, ``l4``,
  ``wiring``) beside their own data and records. They use each other one way only (``USES``).
- Existing code never imports a layer; ``main`` imports only the wiring entries.
- Each layer imports only itself and the layer directly below; no layer imports ``wiring``.
- The L1 adapter's construction module is imported only by ``wiring`` and is not
  re-exported from the L1 package.
- The layers and their tests never reach the old cooking modules, not even through a
  shared module, so those can be deleted as they are.
- Wiring imports only construction interfaces: the layers, the host registration and
  parameter decoding, and resource loaders. It never reaches ``Runtime`` directly.
- L2 to L4 never reach ``Runtime``; side services never import a behaviour layer.
- No layer takes a ``Command``'s truth value: callers decide on its state.
- Every input L2 aims at a place names the observation it was aimed from (``basis=``), so L1
  can refuse it once that picture is out of date.
- Picture atlases are opened only by a package's ``l2.resources``, once per process. The pictures a
  scan keeps for a later task change between tasks, so ``handbook.l2.item_pictures`` reads them per task.
"""

import ast
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "src" / "maapetit" / "agent"
NEXT = AGENT / "next"
LAYERS = ("l1", "l2", "l3", "l4")
# The framework and the packages on it -> the ones each may use besides itself.
USES = {"next": (), "cooking": ("next",), "handbook": ("cooking", "next")}
ADAPTER = "maapetit.agent.next.l1.runtime_adapter"
RUNTIME = "maapetit.agent.daily.runtime"

# The stable edition's cooking modules, which the refactored tasks replace (``recipe_hint`` and
# ``recipe_survey`` stay for the hint overlay until that is retired). ``cooking.vision`` and
# ``recipe_hint_window`` are not among them: shops, crafting and the resident assist use them too.
OLD_COOKING = {
    "maapetit.agent.action.cooking",
    "maapetit.agent.action.recipe_explore",
    "maapetit.agent.action.recipe_hint",
    "maapetit.agent.recipe_history",
    "maapetit.agent.recipe_inventory",
    "maapetit.agent.recipe_result",
    "maapetit.agent.recipe_survey",
    "maapetit.agent.recipe_vision",
}
# Tests of the layers, which stay when the old cooking modules and their own tests go.
NEW_TESTS = ("cooking_stove_screens.py", "test_cooking_stove_replay.py", "test_cooking_inventory_scan.py",
             "test_cooking_recipe_scan.py", "test_next_*.py", "test_cooking_*_next.py")
OLD_TESTS = {"tests.test_cooking_vision", "tests.test_recipe_hint"}
# What a wiring module may import besides the layers and the standard library.
# Resources are loaded through ``l2.resources`` (once per process), not opened here.
WIRING_ALLOWED = {
    "maa.custom_action",
    "maapetit.agent.registration",
    "maapetit.agent.client_config",
    "maapetit.agent.cooking.groups",  # a side service, handed to the task that uses it
}
STDLIB = {"__future__", "dataclasses", "pathlib", "typing", "collections.abc"}


def _parse(path: Path) -> tuple[ast.AST, str]:
    base = ROOT / "src" if path.is_relative_to(ROOT / "src") else ROOT
    package = ".".join(path.relative_to(base).with_suffix("").parts[:-1])
    return ast.parse(path.read_text(encoding="utf-8")), package


def _from_module(node: ast.ImportFrom, package: str) -> str:
    module = node.module or ""
    if node.level:
        base = package.split(".")
        base = base[: len(base) - node.level + 1]
        module = ".".join([*base, module] if module else base)
    return module


def _imports(path: Path) -> set[str]:
    """Imported modules only (``from a import b`` gives ``a``)."""
    tree, package = _parse(path)
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            names.add(_from_module(node, package))
    return names


def _targets(path: Path) -> set[str]:
    """Every name a file imports, with ``from a import b`` also giving ``a.b`` (a submodule or not)."""
    tree, package = _parse(path)
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            module = _from_module(node, package)
            names.add(module)
            names.update(f"{module}.{alias.name}" for alias in node.names)
    return names


def _module_file(module: str) -> Path | None:
    base = ROOT / "src" / Path(*module.split("."))
    return next((path for path in (base.with_suffix(".py"), base / "__init__.py") if path.is_file()), None)


def _reached(start: list[Path]) -> dict[str, str]:
    """Every ``maapetit`` module the files import, directly or through others, with who imports it."""
    seen: dict[str, str] = {}
    queue = list(start)
    while queue:
        path = queue.pop()
        for name in _targets(path):
            if name in seen or not name.startswith("maapetit.") or not (target := _module_file(name)):
                continue
            seen[name] = str(path.relative_to(ROOT))
            queue.append(target)
    return seen


def _part(module: str) -> tuple[str, str] | None:
    """(package, layer or module of its own) for a module of the framework or a package on it."""
    parts = module.split(".")
    if parts[:2] == ["maapetit", "agent"] and len(parts) > 3 and parts[2] in USES:
        return parts[2], parts[3]
    return None


def _own(path: Path) -> tuple[str, str]:
    package, part = path.relative_to(AGENT).parts[:2]
    return package, part.removesuffix(".py")


def _files(*layers: str) -> list[Path]:
    """The modules of these layers, or of all layers and the wiring, in every package."""
    return sorted(path for package in USES for layer in layers or (*LAYERS, "wiring")
                  for path in (AGENT / package / layer).rglob("*.py"))


# L1's commands (``BasicOps``); functions annotated to return a Command are added from the source.
L1_COMMANDS = {"click", "click_repeat", "click_panel", "press", "native_click", "wheel", "native_wheel", "drag", "move"}
# The commands aimed at a place, which take the observation they were aimed from (``basis``).
AIMED = {"click", "click_repeat", "click_panel", "native_click", "wheel", "native_wheel", "drag", "move"}
# Picture resources are opened only here (once per process, read-only arrays).
RESOURCES = (AGENT / "cooking" / "l2" / "resources.py", AGENT / "handbook" / "l2" / "resources.py")
# Pictures one task keeps on this computer for another: read per task, never shipped.
KEPT = AGENT / "handbook" / "l2" / "item_pictures.py"
OPENERS = {"np.load", "numpy.load", "cv2.imread", "IngredientAtlas"}


def _opens_pictures(tree: ast.AST) -> list[int]:
    """Lines that open a picture file or build the ingredient atlas from one."""
    return sorted(node.lineno for node in ast.walk(tree) if isinstance(node, ast.Call)
                  and (ast.unparse(node.func) in OPENERS or ast.unparse(node.func).endswith(".IngredientAtlas")))


def _unaimed(tree: ast.AST) -> list[int]:
    """Lines where an aimed command is called without ``basis=`` (or with ``basis=None``), or
    taken as a value (``send = ops.click``), which would let a later call skip the keyword."""
    called = set()
    lines = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in AIMED:
            called.add(id(node.func))
            basis = next((keyword.value for keyword in node.keywords if keyword.arg == "basis"), None)
            if basis is None or (isinstance(basis, ast.Constant) and basis.value is None):
                lines.append(node.lineno)
    lines += [node.lineno for node in ast.walk(tree)
              if isinstance(node, ast.Attribute) and node.attr in AIMED and id(node) not in called
              and isinstance(node.ctx, ast.Load)]
    return sorted(set(lines))


def _returns_command(node: ast.AST) -> bool:
    returns = getattr(node, "returns", None)
    return returns is not None and "Command" in ast.unparse(returns)


def _command_names() -> set[str]:
    names = set(L1_COMMANDS)
    for path in _files():
        tree, _ = _parse(path)
        names |= {node.name for node in ast.walk(tree)
                  if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and _returns_command(node)}
    return names


def _truth_tests(tree: ast.AST, commands: set[str]) -> list[int]:
    """Lines that take the truth value of a command call, or of a name bound to one in the same function."""
    def is_call(node: ast.AST) -> bool:
        if not isinstance(node, ast.Call):
            return False
        func = node.func
        return (isinstance(func, ast.Attribute) and func.attr in commands) or (
            isinstance(func, ast.Name) and func.id in commands)

    lines = []
    scopes = [node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda))]
    for scope in [tree, *scopes]:
        bound = {target.id for node in ast.walk(scope) if isinstance(node, ast.Assign) and is_call(node.value)
                 for target in node.targets if isinstance(target, ast.Name)}
        tested: list[ast.AST] = []
        for node in ast.walk(scope):
            if isinstance(node, (ast.If, ast.While, ast.IfExp, ast.Assert)):
                tested.append(node.test)
            elif isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
                tested.append(node.operand)
            elif isinstance(node, ast.BoolOp):
                tested.extend(node.values)
            elif isinstance(node, ast.comprehension):
                tested.extend(node.ifs)
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "bool":
                tested.extend(node.args)
        lines += [node.lineno for node in tested
                  if is_call(node) or (isinstance(node, ast.Name) and node.id in bound)]
    return sorted(set(lines))


class NextLayerImportTest(unittest.TestCase):
    def test_existing_code_does_not_import_a_layer(self):
        offenders = []
        for path in (ROOT / "src" / "maapetit").rglob("*.py"):
            if any(AGENT / package in path.parents for package in USES) or path == AGENT / "main.py":
                continue
            if any(name.startswith("maapetit.agent.next") or (_part(name) or ("", ""))[1] in (*LAYERS, "wiring")
                   for name in _targets(path)):
                offenders.append(str(path.relative_to(ROOT)))
        self.assertEqual(offenders, [])

    def test_main_only_imports_the_wiring_entries(self):
        imported = {name: part for name in _imports(AGENT / "main.py") if (part := _part(name))}
        self.assertTrue(imported)
        self.assertTrue(all(part[1] == "wiring" and name.count(".") == 4 for name, part in imported.items()), imported)

    def test_the_packages_use_each_other_one_way(self):
        problems = []
        for package, uses in USES.items():
            for path in (AGENT / package).rglob("*.py"):
                for name in _targets(path):
                    parts = name.split(".")
                    if parts[:2] == ["maapetit", "agent"] and len(parts) > 2 and parts[2] in USES \
                            and parts[2] not in (package, *uses):
                        problems.append(f"{path.relative_to(ROOT)} imports {name}")
        self.assertEqual(problems, [])

    def test_each_layer_imports_only_the_layer_below(self):
        problems = []
        for path in _files(*LAYERS):
            _, own = _own(path)
            allowed = {own, LAYERS[LAYERS.index(own) - 1]} if own != "l1" else {"l1"}
            for name in _imports(path):
                _, part = _part(name) or ("", "")
                if part == "wiring" or (part in LAYERS and part not in allowed):
                    problems.append(f"{path.relative_to(ROOT)} imports {name}")
        self.assertEqual(problems, [])

    def test_only_wiring_constructs_the_l1_adapter(self):
        entries = {NEXT / "l1" / "runtime_adapter.py", *_files("wiring")}
        problems = [str(path.relative_to(ROOT)) for path in (ROOT / "src" / "maapetit").rglob("*.py")
                    if path not in entries and ADAPTER in _targets(path)]
        self.assertEqual(problems, [])

    def test_the_l1_package_does_not_re_export_the_adapter(self):
        import maapetit.agent.next.l1 as l1

        self.assertNotIn("RuntimeOps", getattr(l1, "__all__", ()))
        self.assertNotIn(ADAPTER, _targets(NEXT / "l1" / "__init__.py"))

    def test_no_layer_imports_an_old_action_module(self):
        problems = [f"{path.relative_to(ROOT)} imports {name}" for path in _files()
                    for name in _imports(path) if name.startswith("maapetit.agent.action")]
        self.assertEqual(problems, [])

    def test_the_old_cooking_modules_can_be_deleted_as_they_are(self):
        reached = _reached(_files())
        self.assertIn("maapetit.agent.cooking.vision", reached)  # the walk does follow imports
        self.assertEqual({name: by for name, by in reached.items() if name in OLD_COOKING}, {})
        # Nothing else in the program uses them either: only each other and the registration in main.
        old = {_module_file(name) for name in OLD_COOKING}
        others = {str(path.relative_to(ROOT)) for path in (ROOT / "src").rglob("*.py")
                  if path not in old and path != AGENT / "main.py" and _targets(path) & OLD_COOKING}
        self.assertEqual(others, set())

    def test_the_new_tests_do_not_need_the_old_ones(self):
        problems = []
        for pattern in NEW_TESTS:
            files = sorted((ROOT / "tests").glob(pattern))
            self.assertTrue(files, pattern)
            for path in files:
                problems += [f"{path.name} imports {name}" for name in _targets(path) & (OLD_COOKING | OLD_TESTS)]
        self.assertEqual(problems, [])

    def test_wiring_imports_only_construction_interfaces(self):
        problems = []
        for path in _files("wiring"):
            for name in _imports(path):
                if (_part(name) or ("", ""))[1] in (*LAYERS, "wiring") or name in WIRING_ALLOWED or name in STDLIB:
                    continue
                problems.append(f"{path.relative_to(ROOT)} imports {name}")
        self.assertEqual(problems, [])

    def test_upper_layers_never_reach_runtime(self):
        for path in _files("l2", "l3", "l4"):
            self.assertNotIn(RUNTIME, _imports(path), path)

    def test_no_layer_takes_the_truth_value_of_a_command(self):
        # Command.__bool__ raises: "uncertain" is neither yes nor no, so callers read the state.
        commands = _command_names()
        self.assertIn("toggle_mode", commands)
        problems = []
        for path in _files():
            tree, _ = _parse(path)
            problems += [f"{path.relative_to(ROOT)}:{line}" for line in _truth_tests(tree, commands)]
        self.assertEqual(problems, [])

    def test_the_truth_value_check_finds_the_usual_forms(self):
        source = (
            "def f(ops, move):\n"
            "    if not ops.click(1, 2):\n"
            "        pass\n"
            "    sent = move()\n"
            "    note = '' if sent else 'x'\n"
            "    ok = ops.drag(a, b) and ops.press(1)\n"
            "    command = ops.native_click(1, 2)\n"
            "    if command.not_sent:\n"
            "        pass\n"
            "    if ops.click_repeat(1, 2, times=3):\n"
            "        pass\n"
        )
        commands = {"click", "click_repeat", "drag", "press", "native_click", "move"}
        self.assertEqual(_truth_tests(ast.parse(source), commands), [2, 5, 6, 10])

    def test_l2_aims_every_input_from_an_observation(self):
        # Every L2 module, those of later layers included. L1 can refuse an input whose picture
        # is out of date only when the input names that picture.
        problems = []
        for path in _files("l2"):
            tree, _ = _parse(path)
            problems += [f"{path.relative_to(ROOT)}:{line}" for line in _unaimed(tree)]
        self.assertEqual(problems, [])

    def test_the_aim_check_finds_the_usual_forms(self):
        source = (
            "def f(self, observation, o):\n"
            "    self._ops.click(1, 2)\n"
            "    self._ops.drag(a, b, duration_ms=1, basis=None)\n"
            "    send = self._ops.native_click\n"
            "    self._ops.move(1, 2, basis=observation)\n"
            "    self._ops.press(27)\n"
            "    self._ops.wheel(1, 2, dy=1, ticks=1, **options)\n"
            "    self._ops.click_panel(1, 2, basis=o)\n"
            "    self._ops.click_repeat(1, 2, times=3)\n"
            "    self._ops.click_repeat(1, 2, times=3, basis=o)\n"
            "    tap = self._ops.click_repeat\n"
        )
        self.assertEqual(_unaimed(ast.parse(source)), [2, 3, 4, 7, 9, 11])

    def test_only_the_resource_modules_open_pictures(self):
        # Every layer, later ones included: a picture file opened per construction is read again
        # for every callback, and its arrays could be changed under another task.
        problems = []
        for path in _files():
            if path in (*RESOURCES, KEPT):
                continue
            tree, _ = _parse(path)
            problems += [f"{path.relative_to(ROOT)}:{line}" for line in _opens_pictures(tree)]
        self.assertEqual(problems, [])
        for path in RESOURCES:
            self.assertTrue(_opens_pictures(_parse(path)[0]), path)

    def test_the_aimed_inputs_are_the_ones_l1_lets_aim(self):
        import inspect

        from maapetit.agent.next.l1 import AIMED as L1_AIMED, BasicOps
        from maapetit.agent.next.l1.runtime_adapter import RuntimeOps

        self.assertEqual(set(L1_AIMED), AIMED)
        for kind in (BasicOps, RuntimeOps):
            with self.subTest(kind.__name__):
                takes_basis = {name for name in L1_COMMANDS
                               if "basis" in inspect.signature(getattr(kind, name)).parameters}
                self.assertEqual(takes_basis, AIMED)

    def test_side_services_do_not_import_behaviour(self):
        for service in ("cooking/record.py", "cooking/groups.py"):
            for name in _imports(AGENT / service):
                self.assertFalse(name.startswith("maapetit.agent.next"), name)
                self.assertNotIn((_part(name) or ("", ""))[1], (*LAYERS, "wiring"), name)
                self.assertFalse(name.startswith("maapetit.agent.action"), name)
                self.assertNotEqual(name, RUNTIME)


if __name__ == "__main__":
    unittest.main()
