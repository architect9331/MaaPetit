"""Import rules of the refactored edition (``maapetit.agent.next``), draft v1.2.

- Existing code never imports the new package; ``main`` imports only the wiring entries.
- Inside the new package each layer imports only itself and the layer directly below;
  no layer imports ``wiring``.
- The L1 adapter's construction module is imported only by ``wiring`` and is not
  re-exported from the L1 package. L1's inputs borrowed from stable-edition action
  modules are an explicit exception list.
- Wiring imports only construction interfaces: the layers, the host registration and
  parameter decoding, and resource loaders. It never reaches ``Runtime`` directly.
- L2 to L4 never reach ``Runtime``; side services never import a behaviour layer.
- Nothing in the new package takes a ``Command``'s truth value: callers decide on its state.
"""

import ast
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "src" / "maapetit" / "agent"
NEXT = AGENT / "next"
LAYERS = ("l1", "l2", "l3", "l4")
ADAPTER = "maapetit.agent.next.l1.runtime_adapter"
RUNTIME = "maapetit.agent.daily.runtime"

# Stable-edition action modules L1 borrows inputs from, with the reason. Growing this list needs one.
L1_BORROWED_ACTIONS = {
    "maapetit.agent.action.recipe_explore": "native_inventory_input: foreground retry for missed list input",
}
# What a wiring module may import besides the new package and the standard library.
WIRING_ALLOWED = {
    "maa.custom_action",
    "maapetit.agent.registration",
    "maapetit.agent.client_config",
    "maapetit.agent.recipe_vision",
    "maapetit.paths",
}
STDLIB = {"__future__", "dataclasses", "pathlib", "typing", "collections.abc"}


def _parse(path: Path) -> tuple[ast.AST, str]:
    package = ".".join(path.relative_to(ROOT / "src").with_suffix("").parts[:-1])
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


def _part(module: str) -> str | None:
    parts = module.split(".")
    if parts[:3] == ["maapetit", "agent", "next"] and len(parts) > 3:
        return parts[3]
    return None


def _own(path: Path) -> str:
    return path.relative_to(NEXT).parts[0]


# L1's commands (``BasicOps``); functions annotated to return a Command are added from the source.
L1_COMMANDS = {"click", "click_panel", "press", "native_click", "wheel", "native_wheel", "drag", "move"}


def _returns_command(node: ast.AST) -> bool:
    returns = getattr(node, "returns", None)
    return returns is not None and "Command" in ast.unparse(returns)


def _command_names() -> set[str]:
    names = set(L1_COMMANDS)
    for path in NEXT.rglob("*.py"):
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
    def test_existing_code_does_not_import_the_new_package(self):
        offenders = []
        for path in (ROOT / "src" / "maapetit").rglob("*.py"):
            if NEXT in path.parents or path == AGENT / "main.py":
                continue
            if any(name.startswith("maapetit.agent.next") for name in _imports(path)):
                offenders.append(str(path.relative_to(ROOT)))
        self.assertEqual(offenders, [])

    def test_main_only_imports_the_wiring_entries(self):
        imported = {name for name in _imports(AGENT / "main.py") if name.startswith("maapetit.agent.next")}
        self.assertTrue(imported)
        self.assertTrue(all(_part(name) == "wiring" and name.count(".") == 4 for name in imported), imported)

    def test_each_layer_imports_only_the_layer_below(self):
        problems = []
        for path in NEXT.rglob("*.py"):
            own = _own(path)
            if own not in LAYERS:
                continue
            allowed = {own, LAYERS[LAYERS.index(own) - 1]} if own != "l1" else {"l1"}
            for name in _imports(path):
                part = _part(name)
                if part == "wiring" or (part in LAYERS and part not in allowed):
                    problems.append(f"{path.relative_to(ROOT)} imports {name}")
        self.assertEqual(problems, [])

    def test_only_wiring_constructs_the_l1_adapter(self):
        problems = []
        for path in (ROOT / "src" / "maapetit").rglob("*.py"):
            if path == NEXT / "l1" / "runtime_adapter.py" or (NEXT in path.parents and _own(path) == "wiring"):
                continue
            if ADAPTER in _targets(path):
                problems.append(str(path.relative_to(ROOT)))
        self.assertEqual(problems, [])

    def test_the_l1_package_does_not_re_export_the_adapter(self):
        import maapetit.agent.next.l1 as l1

        self.assertNotIn("RuntimeOps", getattr(l1, "__all__", ()))
        self.assertNotIn(ADAPTER, _targets(NEXT / "l1" / "__init__.py"))

    def test_l1_borrows_inputs_only_from_listed_action_modules(self):
        borrowed: set[str] = set()
        for path in (NEXT / "l1").rglob("*.py"):
            borrowed |= {name for name in _imports(path) if name.startswith("maapetit.agent.action")}
        self.assertLessEqual(borrowed, set(L1_BORROWED_ACTIONS))

    def test_wiring_imports_only_construction_interfaces(self):
        problems = []
        for path in (NEXT / "wiring").rglob("*.py"):
            for name in _imports(path):
                if name.startswith("maapetit.agent.next") or name in WIRING_ALLOWED or name in STDLIB:
                    continue
                problems.append(f"{path.relative_to(ROOT)} imports {name}")
        self.assertEqual(problems, [])

    def test_upper_layers_never_reach_runtime(self):
        for layer in ("l2", "l3", "l4"):
            for path in (NEXT / layer).rglob("*.py"):
                self.assertNotIn(RUNTIME, _imports(path), path)

    def test_no_layer_takes_the_truth_value_of_a_command(self):
        # Command.__bool__ raises: "uncertain" is neither yes nor no, so callers read the state.
        commands = _command_names()
        self.assertIn("toggle_mode", commands)
        problems = []
        for path in NEXT.rglob("*.py"):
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
        )
        self.assertEqual(_truth_tests(ast.parse(source), {"click", "drag", "press", "native_click", "move"}), [2, 5, 6])

    def test_side_services_do_not_import_behaviour(self):
        for name in _imports(AGENT / "cuisine_record.py"):
            self.assertFalse(name.startswith("maapetit.agent.next"), name)
            self.assertFalse(name.startswith("maapetit.agent.action"), name)
            self.assertNotEqual(name, RUNTIME)


if __name__ == "__main__":
    unittest.main()
