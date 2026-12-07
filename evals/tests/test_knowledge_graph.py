#!/usr/bin/env python3
"""Focused unit tests for scripts/knowledge_graph.py.

Run via:
  uv tool run --from graphifyy python evals/tests/test_knowledge_graph.py
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import knowledge_graph as kg  # noqa: E402


class KnowledgeGraphTests(unittest.TestCase):
    def test_profile_isolation_blocks_cross_profile_leakage(self) -> None:
        cfg = {
            "default_profile": "personal",
            "profiles": {
                "personal": {
                    "root": "C:\\Users\\demo\\OneDrive\\copilot-knowledge",
                    "repo_patterns": ["alice/*"],
                    "repos": {"home": {"repo": "alice/home", "path": "C:\\Users\\demo\\Projects\\home"}},
                },
                "work": {
                    "root": "C:\\Users\\demo\\OneDrive - Contoso\\copilot-knowledge",
                    "repo_patterns": ["contoso/*"],
                    "repos": {"svc": {"repo": "contoso/svc", "path": "C:\\Users\\demo\\Work\\svc"}},
                },
            },
        }
        self.assertTrue(kg.classify_session_profile(cfg, "personal", "alice/home", None))
        self.assertFalse(kg.classify_session_profile(cfg, "personal", "contoso/svc", None))
        self.assertFalse(kg.classify_session_profile(cfg, "personal", None, "C:\\Users\\demo\\Work\\svc\\sub", include_untagged=True))
        self.assertTrue(kg.classify_session_profile(cfg, "work", "contoso/svc", None))
        self.assertFalse(kg.classify_session_profile(cfg, "work", "alice/home", None))
        self.assertTrue(kg.classify_session_profile(cfg, "personal", None, "C:\\Users\\demo\\Chats\\x", include_untagged=True))
        self.assertFalse(kg.classify_session_profile(cfg, "personal", None, "C:\\Users\\demo\\Chats\\x", include_untagged=False))

    def test_secret_scrubbing_redacts_tokens_and_system_wrappers(self) -> None:
        raw = (
            "<system_notification>internal noise</system_notification>\n"
            "token=supersecretvalue12345 "
            "ghp_abcdefghijklmnopqrstuvwxyz123456 "
            "postgres://admin:mySecretPass@db.internal:5432/app"
        )
        cleaned = kg.scrub_secrets(raw)
        self.assertNotIn("internal noise", cleaned)
        self.assertNotIn("supersecretvalue12345", cleaned)
        self.assertNotIn("ghp_abcdefghijklmnopqrstuvwxyz123456", cleaned)
        self.assertNotIn("mySecretPass", cleaned)
        self.assertIn("[REDACTED]", cleaned)

    def test_note_validation_rejects_bad_inferred_score(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            notes_dir = Path(td)
            bad = notes_dir / "bad.md"
            bad.write_text(
                "---\n"
                "id: bad_note\n"
                "title: Bad note\n"
                "type: decision\n"
                "status: active\n"
                "relations:\n"
                "  - target: foo\n"
                "    relation: relates_to\n"
                "    confidence: INFERRED\n"
                "    confidence_score: 0.5\n"
                "---\nBody.\n",
                encoding="utf-8",
            )
            parsed, errs = kg.parse_note_file(bad, notes_dir)
            self.assertIsNone(parsed)
            self.assertTrue(any("INFERRED" in e for e in errs))

    def test_end_to_end_compile_links_notes_to_repo_ast_and_detects_stale_refs(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            repo_dir = base / "sample_repo"
            repo_dir.mkdir()
            (repo_dir / "app.py").write_text(
                "def greet(name: str) -> str:\n    return f'hi {name}'\n",
                encoding="utf-8",
            )
            (repo_dir / "GUIDE.md").write_text("# Guide\nHello.\n", encoding="utf-8")

            profile_root = base / "onedrive_personal"
            notes_dir = profile_root / "notes" / "decision"
            notes_dir.mkdir(parents=True)
            (notes_dir / "old_choice.md").write_text(
                "---\n"
                "id: old_choice\n"
                "title: Old greeting format\n"
                "type: decision\n"
                "status: superseded\n"
                "superseded_by: new_choice\n"
                "captured_at: '2026-12-01'\n"
                "repos:\n"
                "  - sample\n"
                "---\nSuperseded greeting rule.\n",
                encoding="utf-8",
            )
            (notes_dir / "new_choice.md").write_text(
                "---\n"
                "id: new_choice\n"
                "title: Keep greet pure\n"
                "type: decision\n"
                "status: active\n"
                "captured_at: '2026-12-07'\n"
                "repos:\n"
                "  - sample\n"
                "code_refs:\n"
                "  - 'sample:app.py#greet'\n"
                "  - 'sample:GUIDE.md'\n"
                "  - 'sample:deleted_file.py'\n"
                "entities:\n"
                "  - id: greeting_contract\n"
                "    label: Greeting Contract\n"
                "relations:\n"
                "  - target: greeting_contract\n"
                "    relation: enforces\n"
                "    confidence: EXTRACTED\n"
                "    confidence_score: 1.0\n"
                "---\nKeep greet side-effect free.\n",
                encoding="utf-8",
            )

            cfg_path = base / "knowledge-roots.json"
            cfg_path.write_text(
                json.dumps(
                    {
                        "default_profile": "personal",
                        "profiles": {
                            "personal": {
                                "root": str(profile_root),
                                "repo_patterns": ["demo/*"],
                                "repos": {"sample": {"repo": "demo/sample", "path": str(repo_dir)}},
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )

            rc = kg.main(["--config", str(cfg_path), "compile", "--profile", "personal", "--no-viz"])
            self.assertEqual(rc, 0)

            graph_data = json.loads((profile_root / "graph" / "graph.json").read_text(encoding="utf-8"))
            node_map = {n["id"]: n for n in graph_data["nodes"]}
            links = graph_data.get("links") or graph_data.get("edges") or []

            self.assertIn("note__new_choice", node_map)
            self.assertIn("note__old_choice", node_map)
            self.assertTrue(node_map["note__old_choice"]["label"].startswith("[SUPERSEDED] "))
            self.assertIn("concept__greeting_contract", node_map)
            self.assertIn("sample__doc__guide_md", node_map)
            self.assertTrue(any(l["source"] == "note__old_choice" and l["target"] == "note__new_choice" and l["relation"] == "superseded_by" for l in links))
            self.assertTrue(any(l["source"] == "note__new_choice" and l["relation"] == "rationale_for" and l["target"].startswith("sample__") for l in links))

            report = (profile_root / "graph" / "GRAPH_REPORT.md").read_text(encoding="utf-8")
            self.assertIn("deleted_file.py", report)
            self.assertFalse((repo_dir / "graphify-out").exists(), "Repo working tree must remain untouched")

    def test_markdown_session_chunks_split_large_sessions_within_budget(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            export_dir = Path(td)
            big_session = {
                "session_id": "big-session-1",
                "source": "copilot_store",
                "repository": "demo/sample",
                "updated_at": "2026-12-07T00:00:00Z",
                "summary": "Oversized session",
                "files_changed": [],
                "checkpoints": [],
                "turns": [
                    {"turn": i, "user": f"question {i} " + ("x" * 1800), "assistant": f"answer {i} " + ("y" * 1800)}
                    for i in range(6)
                ],
            }
            files = kg.write_session_chunks(export_dir, [big_session], max_chunk_chars=8000, max_sessions_per_chunk=4)
            self.assertGreaterEqual(len(files), 3)
            for fp in files:
                p = Path(fp)
                self.assertEqual(p.suffix, ".md")
                text = p.read_text(encoding="utf-8")
                self.assertLessEqual(len(text), 8500)
                self.assertIn("## Session big-session-1 (part ", text)


if __name__ == "__main__":
    unittest.main()
