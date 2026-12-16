from __future__ import annotations

import ast
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class SessionAndFishingRegressionTests(unittest.TestCase):
    def test_inland_fishing_binds_the_player_center_used_by_side_recast(self) -> None:
        source = (ROOT / "src/maapetit/agent/action/inland_lake_fishing.py").read_text("utf-8")
        tree = ast.parse(source)
        imported = {
            alias.asname or alias.name
            for node in ast.walk(tree)
            if isinstance(node, ast.ImportFrom)
            for alias in node.names
        }
        self.assertIn("PLAYER_SCREEN_CENTER", imported)
        side_recast = next(
            node
            for node in tree.body
            if isinstance(node, ast.FunctionDef) and node.name == "_uses_extended_side_recast"
        )
        referenced = {node.id for node in ast.walk(side_recast) if isinstance(node, ast.Name)}
        self.assertIn("PLAYER_SCREEN_CENTER", referenced)

    def test_custom_web_password_is_only_persisted_as_salted_verifier(self) -> None:
        session = (ROOT / "client/src-tauri/crates/maapetit-web/src/session.rs").read_text("utf-8")
        self.assertIn("PASSWORD_MIN_CHARS: usize = 8", session)
        self.assertIn("PASSWORD_MAX_CHARS: usize = 20", session)
        self.assertIn("pbkdf2_hmac::<Sha256>", session)
        self.assertIn("salt: String", session)
        self.assertIn("hash: String", session)
        self.assertIn("sessions.set_password(Some(\"test-password!\"))", session)
        self.assertIn("sessions.redeem(&code, \"pair-code browser\").is_ok()", session)


if __name__ == "__main__":
    unittest.main()
