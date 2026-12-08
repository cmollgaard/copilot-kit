#!/usr/bin/env python3
"""Multi-profile session knowledge exporter, deterministic Markdown-to-Graphify
compiler, and CLI query wrapper.

Run via:
  uv tool run --from graphifyy python scripts/knowledge_graph.py <command> ...
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

import yaml

VALID_NOTE_TYPES = {"decision", "incident", "topology", "gotcha", "concept"}
VALID_NOTE_STATUSES = {"active", "superseded"}
VALID_CONFIDENCES = {"EXTRACTED", "INFERRED", "AMBIGUOUS"}
VALID_INFERRED_SCORES = {0.55, 0.65, 0.75, 0.85, 0.95}

DEFAULT_CONFIG_PATH = Path.home() / ".copilot" / "knowledge-roots.json"

SECRET_PATTERNS = [
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"),
    re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b"),
    re.compile(r"\bxox[baprs]-[0-9A-Za-z-]{15,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"(?i)(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}"),
    re.compile(r"(?i)((?:api[_-]?key|token|secret|password|passwd|client_secret|access_key)\s*[:=]\s*['\"]?)[^\s'\",;]{8,}"),
    re.compile(r"(?i)([a-z][a-z0-9+.-]*://[^:\s/@]+:)[^@\s/]+(@)"),
]

NOISE_BLOCK_PATTERNS = [
    re.compile(r"<system_notification>[\s\S]*?</system_notification>"),
    re.compile(r"<system_reminder>[\s\S]*?</system_reminder>"),
    re.compile(r"<app_user_message_source_json>[\s\S]*?</app_user_message_source_json>"),
    re.compile(r"<current_datetime>[\s\S]*?</current_datetime>"),
    re.compile(r"<cross_session_message[\s\S]*?</cross_session_message>"),
    re.compile(r"<environment_context>[\s\S]*?</environment_context>"),
]


def normalize_win_path(raw: str | None) -> str:
    if not raw:
        return ""
    s = raw.strip()
    if s.startswith("file:///"):
        parsed = urlparse(s)
        s = unquote(parsed.path)
        if len(s) >= 3 and s[0] == "/" and s[2] == ":":
            s = s[1:]
    if s.startswith("\\\\?\\"):
        s = s[4:]
    return s.replace("/", "\\").rstrip("\\").lower() if os.name == "nt" else s.rstrip("/")


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    return s or "item"


def local_cache_dir(profile_name: str) -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME") or (Path.home() / ".cache"))
    return base / "copilot-knowledge" / slugify(profile_name)


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def atomic_write_json(path: Path, data: Any) -> None:
    atomic_write_text(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def load_config(config_path: Path | None = None) -> tuple[Path, dict[str, Any]]:
    path = config_path or Path(os.environ.get("COPILOT_KNOWLEDGE_CONFIG") or DEFAULT_CONFIG_PATH)
    if not path.is_file():
        raise SystemExit(
            f"Config not found: {path}\n"
            "Create it from config/knowledge-roots.example.json before running."
        )
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data.get("profiles"), dict) or not data["profiles"]:
        raise SystemExit(f"Config {path} must define at least one profile under 'profiles'.")
    return path, data


def detect_git_repo_slug(cwd: Path) -> str | None:
    try:
        out = subprocess.check_output(
            ["git", "-C", str(cwd), "remote", "get-url", "origin"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        ).strip()
    except Exception:
        return None
    m = re.search(r"[:/]([^/:]+/[^/.]+?)(?:\.git)?$", out)
    return m.group(1) if m else None


def resolve_profile(config: dict[str, Any], explicit: str | None = None, cwd: Path | None = None) -> tuple[str, dict[str, Any]]:
    profiles = config["profiles"]
    if explicit:
        if explicit not in profiles:
            raise SystemExit(f"Unknown profile '{explicit}'. Configured: {', '.join(sorted(profiles))}")
        return explicit, profiles[explicit]

    here = normalize_win_path(str((cwd or Path.cwd()).resolve()))
    best_match: tuple[int, str] | None = None
    for pname, pcfg in profiles.items():
        for rcfg in (pcfg.get("repos") or {}).values():
            rpath = normalize_win_path(rcfg.get("path"))
            if rpath and (here == rpath or here.startswith(rpath + ("\\" if os.name == "nt" else "/"))):
                if best_match is None or len(rpath) > best_match[0]:
                    best_match = (len(rpath), pname)
        root_norm = normalize_win_path(pcfg.get("root"))
        if root_norm and (here == root_norm or here.startswith(root_norm + ("\\" if os.name == "nt" else "/"))):
            if best_match is None or len(root_norm) > best_match[0]:
                best_match = (len(root_norm), pname)
    if best_match:
        return best_match[1], profiles[best_match[1]]

    repo_slug = detect_git_repo_slug(cwd or Path.cwd())
    if repo_slug:
        for pname, pcfg in profiles.items():
            for pat in pcfg.get("repo_patterns") or []:
                if fnmatch.fnmatch(repo_slug.lower(), pat.lower()):
                    return pname, pcfg

    default = config.get("default_profile")
    if default and default in profiles:
        return default, profiles[default]
    raise SystemExit("Could not infer profile from cwd. Pass --profile <name>.")


def scrub_secrets(text: str) -> str:
    if not text:
        return ""
    cleaned = text
    for pat in NOISE_BLOCK_PATTERNS:
        cleaned = pat.sub("", cleaned)
    try:
        from graphify.extract import redact_secrets as graphify_redact  # type: ignore

        cleaned = graphify_redact(cleaned)
    except Exception:
        pass
    for pat in SECRET_PATTERNS:
        if pat.groups == 2:
            cleaned = pat.sub(r"\1[REDACTED]\2", cleaned)
        elif pat.groups == 1:
            cleaned = pat.sub(r"\1[REDACTED]", cleaned)
        else:
            cleaned = pat.sub("[REDACTED]", cleaned)
    return cleaned.strip()


def profile_matches_session(
    profile_cfg: dict[str, Any],
    repository: str | None,
    cwd: str | None,
) -> bool:
    repo = (repository or "").strip().lower()
    if repo:
        for pat in profile_cfg.get("repo_patterns") or []:
            if fnmatch.fnmatch(repo, pat.lower()):
                return True
        for rcfg in (profile_cfg.get("repos") or {}).values():
            if repo == (rcfg.get("repo") or "").strip().lower():
                return True

    cwd_norm = normalize_win_path(cwd)
    if cwd_norm:
        sep = "\\" if os.name == "nt" else "/"
        for rcfg in (profile_cfg.get("repos") or {}).values():
            rpath = normalize_win_path(rcfg.get("path"))
            if not rpath:
                continue
            rname = Path(rpath).name.lower()
            if (
                cwd_norm == rpath
                or cwd_norm.startswith(rpath + sep)
                or f"{sep}{rname}.worktrees{sep}" in cwd_norm
                or f"{sep}{rname}-worktrees{sep}" in cwd_norm
            ):
                return True
    return False


def classify_session_profile(
    config: dict[str, Any],
    target_profile: str,
    repository: str | None,
    cwd: str | None,
    include_untagged: bool = False,
) -> bool:
    profiles = config["profiles"]
    for pname, pcfg in profiles.items():
        if pname != target_profile and profile_matches_session(pcfg, repository, cwd):
            return False
    if profile_matches_session(profiles[target_profile], repository, cwd):
        return True
    if include_untagged and not (repository or "").strip():
        return True
    return False


def load_watermarks(profile_root: Path) -> dict[str, Any]:
    wm_path = profile_root / "state" / "watermarks.json"
    if not wm_path.is_file():
        return {"mined_sessions": {}, "skipped_sessions": {}, "updated_at": None}
    data = json.loads(wm_path.read_text(encoding="utf-8-sig"))
    data.setdefault("mined_sessions", {})
    data.setdefault("skipped_sessions", {})
    return data


def save_watermarks(profile_root: Path, wm: dict[str, Any]) -> Path:
    wm["updated_at"] = datetime.now(timezone.utc).isoformat()
    wm_path = profile_root / "state" / "watermarks.json"
    atomic_write_json(wm_path, wm)
    return wm_path


def is_session_watermarked(
    sid: str,
    updated_at: str,
    mined: dict[str, Any],
    skipped: dict[str, Any],
) -> str | None:
    if sid in mined and (mined[sid].get("updated_at") or "") >= updated_at:
        return "mined"
    if sid in skipped and (skipped[sid].get("updated_at") or "") >= updated_at:
        return "skipped"
    return None


def inspect_repo_freshness(repo_path: Path, check_remote: bool = False) -> dict[str, Any]:
    """Read-only git freshness inspection; never mutates the repo or runs git fetch."""
    info: dict[str, Any] = {
        "is_git": False,
        "branch": None,
        "head": None,
        "commit_date": None,
        "dirty_files": 0,
        "ahead": None,
        "behind": None,
        "remote_head": None,
        "warnings": [],
    }
    if not repo_path.is_dir():
        info["warnings"].append("repo path missing on disk")
        return info

    def _git(*git_args: str, timeout: int = 5) -> subprocess.CompletedProcess[str] | None:
        try:
            return subprocess.run(
                ["git", "-C", str(repo_path), *git_args],
                capture_output=True,
                text=True,
                timeout=timeout,
            )
        except Exception:
            return None

    probe = _git("rev-parse", "--is-inside-work-tree")
    if not probe or probe.returncode != 0 or probe.stdout.strip().lower() != "true":
        return info
    info["is_git"] = True

    br = _git("rev-parse", "--abbrev-ref", "HEAD")
    if br and br.returncode == 0:
        info["branch"] = br.stdout.strip()

    head_res = _git("rev-parse", "HEAD")
    head_full = head_res.stdout.strip() if head_res and head_res.returncode == 0 else ""
    info["head"] = head_full[:7] if head_full else None

    date_res = _git("log", "-1", "--format=%cs")
    if date_res and date_res.returncode == 0:
        info["commit_date"] = date_res.stdout.strip() or None

    st = _git("status", "--porcelain")
    if st and st.returncode == 0:
        dirty = [ln for ln in st.stdout.splitlines() if ln.strip()]
        info["dirty_files"] = len(dirty)
        if dirty:
            info["warnings"].append(f"{len(dirty)} uncommitted file(s) on disk")

    upstream_sha = ""
    up = _git("rev-parse", "@{u}")
    if up and up.returncode == 0:
        upstream_sha = up.stdout.strip()
        lr = _git("rev-list", "--left-right", "--count", "HEAD...@{u}")
        if lr and lr.returncode == 0:
            parts = lr.stdout.strip().split()
            if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                ahead, behind = int(parts[0]), int(parts[1])
                info["ahead"] = ahead
                info["behind"] = behind
                if behind > 0:
                    info["warnings"].append(f"behind upstream by {behind} commit(s)")
                if ahead > 0:
                    info["warnings"].append(f"ahead of upstream by {ahead} commit(s)")

    if check_remote and info["branch"] and info["branch"] != "HEAD":
        rem = _git("remote", "get-url", "origin")
        if rem and rem.returncode == 0 and rem.stdout.strip():
            lsr = _git("ls-remote", "--heads", "origin", f"refs/heads/{info['branch']}", timeout=8)
            if lsr and lsr.returncode == 0:
                first = next((ln for ln in lsr.stdout.splitlines() if ln.strip()), "")
                if first:
                    remote_full = first.split()[0]
                    info["remote_head"] = remote_full[:7]
                    if upstream_sha and remote_full != upstream_sha:
                        info["warnings"].append(
                            f"origin/{info['branch']} ({remote_full[:7]}) moved since last git fetch"
                        )
                    elif not upstream_sha and head_full and remote_full != head_full:
                        info["warnings"].append(
                            f"origin/{info['branch']} ({remote_full[:7]}) differs from local HEAD ({info['head']})"
                        )
    return info


def clip_text(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + " [truncated]"


def read_copilot_store_sessions(
    db_path: Path,
    cutoff_iso: str,
    config: dict[str, Any],
    target_profile: str,
    mined: dict[str, Any],
    include_untagged: bool,
    force_all: bool,
    skipped: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    stats = {"watermarked": 0, "empty": 0}
    if not db_path.is_file():
        return [], stats
    skipped_map = skipped or {}
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    sessions_out: list[dict[str, Any]] = []
    try:
        rows = conn.execute(
            """
            SELECT id, cwd, repository, branch, summary, created_at, updated_at
            FROM sessions
            WHERE substr(COALESCE(updated_at, created_at, ''), 1, 10) >= ?
            ORDER BY COALESCE(updated_at, created_at) DESC
            """,
            (cutoff_iso[:10],),
        ).fetchall()
        for row in rows:
            sid = row["id"]
            updated = row["updated_at"] or row["created_at"] or ""
            if not classify_session_profile(config, target_profile, row["repository"], row["cwd"], include_untagged):
                continue
            if not force_all and is_session_watermarked(sid, updated, mined, skipped_map):
                stats["watermarked"] += 1
                continue

            turns_rows = conn.execute(
                """
                SELECT turn_index, user_message, assistant_response, timestamp
                FROM turns
                WHERE session_id = ?
                ORDER BY turn_index ASC
                """,
                (sid,),
            ).fetchall()
            turns = []
            for t in turns_rows:
                u = scrub_secrets(t["user_message"] or "")
                a = scrub_secrets(t["assistant_response"] or "")
                if not u and not a:
                    continue
                turns.append(
                    {
                        "turn": t["turn_index"],
                        "user": clip_text(u, 1200),
                        "assistant": clip_text(a, 1400),
                    }
                )
            if not turns:
                stats["empty"] += 1
                continue

            files_rows = conn.execute(
                "SELECT DISTINCT file_path FROM session_files WHERE session_id = ? LIMIT 40",
                (sid,),
            ).fetchall()
            checkpoints_rows = conn.execute(
                "SELECT title, overview FROM checkpoints WHERE session_id = ? ORDER BY checkpoint_number DESC LIMIT 2",
                (sid,),
            ).fetchall()

            sessions_out.append(
                {
                    "session_id": sid,
                    "source": "copilot_store",
                    "repository": row["repository"],
                    "branch": row["branch"],
                    "updated_at": updated,
                    "summary": clip_text(scrub_secrets(row["summary"] or ""), 240),
                    "files_changed": [r["file_path"] for r in files_rows if r["file_path"]],
                    "checkpoints": [
                        {
                            "title": scrub_secrets(c["title"] or ""),
                            "overview": clip_text(scrub_secrets(c["overview"] or ""), 800),
                        }
                        for c in checkpoints_rows
                    ],
                    "turns": turns[:40],
                }
            )
    finally:
        conn.close()
    return sessions_out, stats


def extract_vscode_response_text(resp: Any) -> str:
    if isinstance(resp, str):
        return resp
    if isinstance(resp, dict):
        val = resp.get("value")
        return val if isinstance(val, str) else ""
    if isinstance(resp, list):
        parts: list[str] = []
        for item in resp:
            if isinstance(item, dict) and item.get("kind") is None and isinstance(item.get("value"), str):
                parts.append(item["value"])
            elif isinstance(item, str):
                parts.append(item)
        return "\n".join(parts)
    return ""


def _make_vscode_slot(req: dict[str, Any], raw_asst_cap: int = 4000) -> dict[str, Any]:
    msg = req.get("message")
    user_text = msg.get("text", "") if isinstance(msg, dict) else (msg if isinstance(msg, str) else "")
    asst_text = extract_vscode_response_text(req.get("response"))
    clipped = asst_text[:raw_asst_cap] if asst_text else ""
    return {
        "user": user_text[:3000],
        "assistant_parts": [clipped] if clipped else [],
        "assistant_len": len(clipped),
    }


def parse_vscode_session_file(path: Path, raw_asst_cap: int = 4000) -> tuple[str, str, list[dict[str, Any]]]:
    title = ""
    session_id = path.stem
    slots: list[dict[str, Any]] = []

    if path.suffix == ".json":
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        session_id = str(data.get("sessionId") or session_id)
        title = str(data.get("customTitle") or "")
        for req in data.get("requests") or []:
            if isinstance(req, dict):
                slots.append(_make_vscode_slot(req, raw_asst_cap))
    else:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if not line.strip():
                    continue
                obj = json.loads(line)
                kind = obj.get("kind")
                if kind == 0 and isinstance(obj.get("v"), dict):
                    v = obj["v"]
                    session_id = str(v.get("sessionId") or session_id)
                    title = str(v.get("customTitle") or title)
                    if isinstance(v.get("requests"), list):
                        slots = [
                            _make_vscode_slot(req, raw_asst_cap)
                            for req in v["requests"]
                            if isinstance(req, dict)
                        ]
                elif kind == 1:
                    k = obj.get("k") or []
                    if k == ["customTitle"] and isinstance(obj.get("v"), str):
                        title = obj["v"]
                    elif len(k) == 3 and k[0] == "requests" and isinstance(k[1], int) and k[2] == "response":
                        if 0 <= k[1] < len(slots):
                            txt = extract_vscode_response_text(obj.get("v"))[:raw_asst_cap]
                            slots[k[1]]["assistant_parts"] = [txt] if txt else []
                            slots[k[1]]["assistant_len"] = len(txt)
                elif kind == 2:
                    k = obj.get("k") or []
                    if k == ["requests"] and isinstance(obj.get("v"), list):
                        for req in obj["v"]:
                            if isinstance(req, dict):
                                slots.append(_make_vscode_slot(req, raw_asst_cap))
                    elif len(k) == 3 and k[0] == "requests" and isinstance(k[1], int) and k[2] == "response":
                        if 0 <= k[1] < len(slots) and slots[k[1]]["assistant_len"] < raw_asst_cap:
                            txt = extract_vscode_response_text(obj.get("v"))
                            if txt:
                                remain = raw_asst_cap - slots[k[1]]["assistant_len"]
                                piece = txt[:remain]
                                slots[k[1]]["assistant_parts"].append(piece)
                                slots[k[1]]["assistant_len"] += len(piece)

    turns: list[dict[str, Any]] = []
    for idx, slot in enumerate(slots):
        u = scrub_secrets(slot["user"])
        a = scrub_secrets("\n".join(slot["assistant_parts"]))
        if not u and not a:
            continue
        turns.append(
            {
                "turn": idx,
                "user": clip_text(u, 1200),
                "assistant": clip_text(a, 1400),
            }
        )
    return session_id, scrub_secrets(title), turns


def read_vscode_sessions(
    cutoff_ts: float,
    config: dict[str, Any],
    target_profile: str,
    mined: dict[str, Any],
    seen_ids: set[str],
    include_untagged: bool,
    force_all: bool,
    skipped: dict[str, Any] | None = None,
    max_json_bytes: int = 25 * 1024 * 1024,
    workspace_roots: list[Path] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    stats: dict[str, Any] = {"watermarked": 0, "empty": 0, "skipped_files": []}
    skipped_map = skipped or {}
    roots: list[Path] = []
    if workspace_roots is not None:
        roots.extend(workspace_roots)
    elif os.name == "nt":
        appdata = Path(os.environ.get("APPDATA") or "")
        roots.extend(
            [
                appdata / "Code" / "User" / "workspaceStorage",
                appdata / "Code - Insiders" / "User" / "workspaceStorage",
            ]
        )
    else:
        home = Path.home()
        roots.extend(
            [
                home / "Library" / "Application Support" / "Code" / "User" / "workspaceStorage",
                home / ".config" / "Code" / "User" / "workspaceStorage",
            ]
        )

    out: list[dict[str, Any]] = []
    for ws_root in roots:
        if not ws_root.is_dir():
            continue
        for ws_dir in ws_root.iterdir():
            chat_dir = ws_dir / "chatSessions"
            if not chat_dir.is_dir():
                continue
            folder = None
            ws_json = ws_dir / "workspace.json"
            if ws_json.is_file():
                try:
                    folder = json.loads(ws_json.read_text(encoding="utf-8")).get("folder")
                except Exception:
                    folder = None
            if not classify_session_profile(config, target_profile, None, folder, include_untagged):
                continue

            for sfile in sorted(
                list(chat_dir.glob("*.json")) + list(chat_dir.glob("*.jsonl")),
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            ):
                st = sfile.stat()
                if st.st_mtime < cutoff_ts:
                    continue
                if sfile.suffix == ".json" and st.st_size > max_json_bytes:
                    stats["skipped_files"].append({"file": sfile.name, "reason": f"json exceeds {max_json_bytes} bytes"})
                    continue
                updated_iso = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat()
                try:
                    sid, title, turns = parse_vscode_session_file(sfile)
                except Exception as exc:
                    stats["skipped_files"].append({"file": sfile.name, "reason": f"parse error: {exc}"})
                    continue
                if not turns:
                    stats["empty"] += 1
                    continue
                if sid in seen_ids:
                    continue
                if not force_all and is_session_watermarked(sid, updated_iso, mined, skipped_map):
                    stats["watermarked"] += 1
                    continue
                seen_ids.add(sid)
                out.append(
                    {
                        "session_id": sid,
                        "source": "vscode",
                        "repository": None,
                        "branch": None,
                        "updated_at": updated_iso,
                        "summary": clip_text(title, 240),
                        "files_changed": [],
                        "checkpoints": [],
                        "turns": turns[:40],
                    }
                )
    return out, stats


def parse_note_file(path: Path, notes_root: Path) -> tuple[dict[str, Any] | None, list[str]]:
    errors: list[str] = []
    raw = path.read_text(encoding="utf-8-sig")
    m = re.match(r"^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$", raw)
    if not m:
        return None, [f"{path.relative_to(notes_root)}: missing YAML frontmatter"]
    try:
        fm = yaml.safe_load(m.group(1)) or {}
    except Exception as exc:
        return None, [f"{path.relative_to(notes_root)}: invalid YAML ({exc})"]
    if not isinstance(fm, dict):
        return None, [f"{path.relative_to(notes_root)}: frontmatter must be a mapping"]

    body = m.group(2).strip()
    nid = str(fm.get("id") or "").strip()
    title = str(fm.get("title") or "").strip()
    ntype = str(fm.get("type") or "").strip().lower()
    status = str(fm.get("status") or "active").strip().lower()

    if not nid or not re.match(r"^[a-z0-9_]+$", nid):
        errors.append(f"{path.relative_to(notes_root)}: 'id' must match ^[a-z0-9_]+$")
    if not title:
        errors.append(f"{path.relative_to(notes_root)}: missing 'title'")
    if ntype not in VALID_NOTE_TYPES:
        errors.append(f"{path.relative_to(notes_root)}: invalid type '{ntype}'")
    if status not in VALID_NOTE_STATUSES:
        errors.append(f"{path.relative_to(notes_root)}: invalid status '{status}'")

    relations = fm.get("relations") or []
    if not isinstance(relations, list):
        errors.append(f"{path.relative_to(notes_root)}: 'relations' must be a list")
        relations = []
    for idx, rel in enumerate(relations):
        if not isinstance(rel, dict):
            errors.append(f"{path.relative_to(notes_root)}: relation[{idx}] must be a mapping")
            continue
        conf = str(rel.get("confidence") or "EXTRACTED").upper()
        score = rel.get("confidence_score")
        if conf not in VALID_CONFIDENCES:
            errors.append(f"{path.relative_to(notes_root)}: relation[{idx}] invalid confidence '{conf}'")
        if conf == "EXTRACTED":
            rel["confidence_score"] = 1.0
        elif conf == "INFERRED":
            if score is None or float(score) not in VALID_INFERRED_SCORES:
                errors.append(
                    f"{path.relative_to(notes_root)}: relation[{idx}] INFERRED confidence_score must be one of {sorted(VALID_INFERRED_SCORES)}"
                )
        elif conf == "AMBIGUOUS":
            if score is None or not (0.1 <= float(score) <= 0.3):
                errors.append(f"{path.relative_to(notes_root)}: relation[{idx}] AMBIGUOUS score must be 0.1..0.3")
        rel["confidence"] = conf

    if errors:
        return None, errors

    rel_path = path.relative_to(notes_root).as_posix()
    first_para = next((p.strip() for p in re.split(r"\r?\n\s*\r?\n", body) if p.strip()), "")
    return (
        {
            "id": nid,
            "title": title,
            "type": ntype,
            "status": status,
            "superseded_by": fm.get("superseded_by"),
            "captured_at": str(fm.get("captured_at") or ""),
            "repos": [str(x) for x in (fm.get("repos") or [])],
            "sessions": [str(x) for x in (fm.get("sessions") or [])],
            "code_refs": [str(x) for x in (fm.get("code_refs") or [])],
            "entities": fm.get("entities") or [],
            "relations": relations,
            "source_file": f"notes/{rel_path}",
            "summary": clip_text(re.sub(r"\s+", " ", first_para), 400),
            "body": body,
        },
        [],
    )


def find_graphify_bin() -> str:
    scripts_dir = Path(sys.executable).parent
    for name in ("graphify.exe", "graphify"):
        cand = scripts_dir / name
        if cand.is_file():
            return str(cand)
    found = shutil.which("graphify")
    if found:
        return found
    raise SystemExit("graphify CLI not found. Install via: uv tool install \"graphifyy[leiden]\"")


def extract_repo_ast(repo_tag: str, repo_path: Path, cache_base: Path) -> dict[str, Any]:
    out_dir = cache_base / "repos" / slugify(repo_tag)
    out_dir.mkdir(parents=True, exist_ok=True)
    graphify_bin = find_graphify_bin()
    cmd = [
        graphify_bin,
        "extract",
        str(repo_path),
        "--code-only",
        "--no-cluster",
        "--out",
        str(out_dir),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"graphify extract failed for {repo_tag}: {res.stderr.strip() or res.stdout.strip()}")
    raw_path = out_dir / "graphify-out" / "graph.json"
    if not raw_path.is_file():
        return {"nodes": [], "edges": [], "hyperedges": []}
    return json.loads(raw_path.read_text(encoding="utf-8"))


def prefix_repo_extraction(repo_tag: str, raw: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    prefix = f"{slugify(repo_tag)}__"
    nodes: list[dict[str, Any]] = []
    id_set: set[str] = set()
    for n in raw.get("nodes", []):
        nn = dict(n)
        nn["id"] = f"{prefix}{n['id']}"
        sf = (n.get("source_file") or "").replace("\\", "/").lstrip("/")
        nn["source_file"] = f"{repo_tag}/{sf}" if sf else repo_tag
        nn["repo"] = repo_tag
        nn.setdefault("_origin", "ast")
        nodes.append(nn)
        id_set.add(nn["id"])

    edges: list[dict[str, Any]] = []
    for e in raw.get("edges", []):
        src = f"{prefix}{e['source']}"
        tgt = f"{prefix}{e['target']}"
        if src not in id_set or tgt not in id_set or src == tgt:
            continue
        ee = dict(e)
        ee["source"] = src
        ee["target"] = tgt
        sf = (e.get("source_file") or "").replace("\\", "/").lstrip("/")
        ee["source_file"] = f"{repo_tag}/{sf}" if sf else repo_tag
        ee.setdefault("_origin", "ast")
        edges.append(ee)

    hyperedges: list[dict[str, Any]] = []
    for h in raw.get("hyperedges", []):
        hh = dict(h)
        hh["id"] = f"{prefix}{h['id']}"
        hh["nodes"] = [f"{prefix}{nid}" for nid in h.get("nodes", []) if f"{prefix}{nid}" in id_set]
        if len(hh["nodes"]) >= 3:
            hyperedges.append(hh)
    return nodes, edges, hyperedges


def compile_knowledge_notes(
    notes: list[dict[str, Any]],
    repos_cfg: dict[str, Any],
    repo_nodes_by_file: dict[str, list[dict[str, Any]]],
    existing_node_ids: set[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, str]]]:
    out_nodes: list[dict[str, Any]] = []
    out_edges: list[dict[str, Any]] = []
    stale_refs: list[dict[str, str]] = []
    added_ids: set[str] = set(existing_node_ids)

    note_id_map: dict[str, str] = {n["id"]: f"note__{n['id']}" for n in notes}
    concept_id_map: dict[str, str] = {}

    for note in notes:
        nid = note_id_map[note["id"]]
        label = f"[SUPERSEDED] {note['title']}" if note["status"] == "superseded" else note["title"]
        file_type = "rationale" if note["type"] in {"decision", "incident", "gotcha"} else "concept"
        out_nodes.append(
            {
                "id": nid,
                "label": label,
                "file_type": file_type,
                "source_file": note["source_file"],
                "source_location": "frontmatter",
                "captured_at": note["captured_at"] or None,
                "note_type": note["type"],
                "note_status": note["status"],
                "repos": note["repos"],
                "sessions": note["sessions"],
                "rationale": note["summary"],
                "_origin": "semantic",
            }
        )
        added_ids.add(nid)

        for ent in note["entities"]:
            if not isinstance(ent, dict) or not ent.get("id"):
                continue
            eid_raw = slugify(str(ent["id"]))
            cid = f"concept__{eid_raw}"
            concept_id_map[eid_raw] = cid
            if cid not in added_ids:
                out_nodes.append(
                    {
                        "id": cid,
                        "label": str(ent.get("label") or ent["id"]),
                        "file_type": "concept",
                        "source_file": note["source_file"],
                        "source_location": "frontmatter",
                        "_origin": "semantic",
                    }
                )
                added_ids.add(cid)

    for note in notes:
        nid = note_id_map[note["id"]]

        if note["superseded_by"]:
            sup_key = str(note["superseded_by"]).strip()
            sup_target = note_id_map.get(sup_key)
            if sup_target and sup_target != nid:
                out_edges.append(
                    {
                        "source": nid,
                        "target": sup_target,
                        "relation": "superseded_by",
                        "confidence": "EXTRACTED",
                        "confidence_score": 1.0,
                        "source_file": note["source_file"],
                        "weight": 1.0,
                        "_origin": "semantic",
                    }
                )

        for ref in note["code_refs"]:
            if ":" not in ref:
                stale_refs.append({"note": note["source_file"], "code_ref": ref, "reason": "expected repo_tag:relative/path"})
                continue
            repo_tag, rest = ref.split(":", 1)
            rel_path, sym = (rest.split("#", 1) + [None])[:2]
            rel_path = rel_path.replace("\\", "/").lstrip("/")
            full_key = f"{repo_tag}/{rel_path}"

            target_id: str | None = None
            candidates = repo_nodes_by_file.get(full_key) or []
            if candidates:
                if sym:
                    sym_l = sym.lower()
                    for c in candidates:
                        if sym_l in str(c.get("label", "")).lower() or sym_l in str(c.get("id", "")).lower():
                            target_id = c["id"]
                            break
                if not target_id:
                    target_id = candidates[0]["id"]
            else:
                rcfg = repos_cfg.get(repo_tag)
                if rcfg and rcfg.get("path"):
                    disk_path = Path(rcfg["path"]) / rel_path
                    if disk_path.is_file():
                        anchor_id = f"{slugify(repo_tag)}__doc__{slugify(rel_path)}"
                        if anchor_id not in added_ids:
                            out_nodes.append(
                                {
                                    "id": anchor_id,
                                    "label": f"{repo_tag}:{rel_path}",
                                    "file_type": "document",
                                    "source_file": full_key,
                                    "source_location": "L1",
                                    "repo": repo_tag,
                                    "_origin": "semantic",
                                }
                            )
                            added_ids.add(anchor_id)
                        target_id = anchor_id
                    else:
                        stale_refs.append(
                            {"note": note["source_file"], "code_ref": ref, "reason": "file not found in configured repo"}
                        )
                else:
                    stale_refs.append(
                        {"note": note["source_file"], "code_ref": ref, "reason": f"repo '{repo_tag}' not configured in profile"}
                    )

            if target_id and target_id != nid:
                rel_name = "rationale_for" if note["type"] in {"decision", "incident", "gotcha"} else "references"
                out_edges.append(
                    {
                        "source": nid,
                        "target": target_id,
                        "relation": rel_name,
                        "confidence": "EXTRACTED",
                        "confidence_score": 1.0,
                        "source_file": note["source_file"],
                        "weight": 1.0,
                        "_origin": "semantic",
                    }
                )

        for rel in note["relations"]:
            raw_target = str(rel.get("target") or "").strip()
            if not raw_target:
                continue
            target_id = (
                note_id_map.get(raw_target)
                or concept_id_map.get(slugify(raw_target))
                or (raw_target if raw_target in added_ids else None)
            )
            if not target_id:
                cid = f"concept__{slugify(raw_target)}"
                if cid not in added_ids:
                    out_nodes.append(
                        {
                            "id": cid,
                            "label": raw_target,
                            "file_type": "concept",
                            "source_file": note["source_file"],
                            "source_location": "frontmatter",
                            "_origin": "semantic",
                        }
                    )
                    added_ids.add(cid)
                target_id = cid
            if target_id == nid:
                continue
            out_edges.append(
                {
                    "source": nid,
                    "target": target_id,
                    "relation": str(rel.get("relation") or "conceptually_related_to"),
                    "confidence": rel["confidence"],
                    "confidence_score": float(rel["confidence_score"]),
                    "source_file": note["source_file"],
                    "weight": 1.0,
                    "_origin": "semantic",
                }
            )

    return out_nodes, out_edges, stale_refs


def cmd_profiles(args: argparse.Namespace) -> int:
    cfg_path, config = load_config(args.config)
    print(f"Config: {cfg_path}")
    print(f"Default profile: {config.get('default_profile')}")
    for pname, pcfg in config["profiles"].items():
        root = Path(pcfg["root"])
        notes_dir = root / "notes"
        note_count = len(list(notes_dir.rglob("*.md"))) if notes_dir.is_dir() else 0
        graph_file = root / "graph" / "graph.json"
        graph_status = f"{graph_file.stat().st_size:,} bytes" if graph_file.is_file() else "not built"
        print(f"\n[{pname}]")
        print(f"  root: {root} ({'exists' if root.exists() else 'missing'})")
        print(f"  repo_patterns: {', '.join(pcfg.get('repo_patterns') or [])}")
        print(f"  repos: {', '.join(sorted((pcfg.get('repos') or {}).keys()))}")
        print(f"  notes: {note_count}")
        print(f"  graph: {graph_status}")
    return 0


def format_session_blocks(sess: dict[str, Any], max_chars: int) -> list[str]:
    """Render one session into one or more readable multi-line Markdown blocks <= max_chars."""
    sid = sess.get("session_id", "unknown")
    meta_lines = [
        f"- source: `{sess.get('source') or 'unknown'}` | repo: `{sess.get('repository') or '(none)'}` | updated: `{sess.get('updated_at') or ''}`",
    ]
    if sess.get("branch"):
        meta_lines.append(f"- branch: `{sess['branch']}`")
    if sess.get("summary"):
        meta_lines.append(f"- summary: {sess['summary']}")
    if sess.get("files_changed"):
        meta_lines.append(f"- files_changed: {', '.join(sess['files_changed'][:25])}")
    meta_block = "\n".join(meta_lines) + "\n"

    pieces: list[str] = []
    if sess.get("checkpoints"):
        cp_lines = ["### Checkpoints"]
        for cp in sess["checkpoints"]:
            cp_lines.append(f"- **{cp.get('title', '')}**: {cp.get('overview', '')}")
        pieces.append("\n".join(cp_lines) + "\n")

    for t in sess.get("turns") or []:
        t_lines = [f"### Turn {t.get('turn', 0)}"]
        if t.get("user"):
            t_lines.append(f"**User:**\n{t['user']}")
        if t.get("assistant"):
            t_lines.append(f"**Assistant:**\n{t['assistant']}")
        pieces.append("\n".join(t_lines) + "\n")

    if not pieces:
        pieces.append("_(no turns recorded)_\n")

    header_overhead = len(f"## Session {sid} (part 99/99)\n") + len(meta_block) + 4
    body_budget = max(2000, max_chars - header_overhead)

    expanded: list[str] = []
    for piece in pieces:
        if len(piece) <= body_budget:
            expanded.append(piece)
        else:
            start = 0
            while start < len(piece):
                expanded.append(piece[start : start + body_budget])
                start += body_budget

    parts: list[str] = []
    cur: list[str] = []
    cur_len = 0
    for item in expanded:
        if cur and cur_len + len(item) + 1 > body_budget:
            parts.append("\n".join(cur))
            cur = [item]
            cur_len = len(item)
        else:
            cur.append(item)
            cur_len += len(item) + 1
    if cur:
        parts.append("\n".join(cur))

    total = len(parts)
    blocks: list[str] = []
    for i, part_body in enumerate(parts, 1):
        suffix = f" (part {i}/{total})" if total > 1 else ""
        header = f"## Session {sid}{suffix}\n"
        if i == 1:
            blocks.append(f"{header}{meta_block}\n{part_body}\n")
        else:
            blocks.append(f"{header}- repo: `{sess.get('repository') or '(none)'}` (continued)\n\n{part_body}\n")
    return blocks


def write_session_chunks(
    export_dir: Path,
    sessions: list[dict[str, Any]],
    max_chunk_chars: int = 15000,
    max_sessions_per_chunk: int = 8,
) -> list[str]:
    chunk_files: list[str] = []
    buf: list[str] = []
    buf_chars = 0
    buf_sessions = 0

    def flush() -> None:
        nonlocal buf, buf_chars, buf_sessions
        if not buf:
            return
        idx = len(chunk_files) + 1
        out_file = export_dir / f"chunk_{idx:02d}.md"
        out_file.write_text("\n---\n\n".join(buf).rstrip() + "\n", encoding="utf-8")
        chunk_files.append(str(out_file))
        buf = []
        buf_chars = 0
        buf_sessions = 0

    for sess in sessions:
        blocks = format_session_blocks(sess, max_chunk_chars)
        for block in blocks:
            if buf and (buf_chars + len(block) + 6 > max_chunk_chars or buf_sessions >= max_sessions_per_chunk):
                flush()
            buf.append(block)
            buf_chars += len(block) + 6
        buf_sessions += 1
    flush()
    return chunk_files


def cmd_export_sessions(args: argparse.Namespace) -> int:
    _, config = load_config(args.config)
    pname, pcfg = resolve_profile(config, args.profile)
    root = Path(pcfg["root"])
    wm = load_watermarks(root)
    mined = wm.get("mined_sessions") or {}
    skipped = wm.get("skipped_sessions") or {}

    now = datetime.now(timezone.utc)
    cutoff_dt = now - timedelta(days=args.days)
    cutoff_iso = cutoff_dt.isoformat()
    cutoff_ts = cutoff_dt.timestamp()

    db_path = Path(args.db) if args.db else (Path.home() / ".copilot" / "session-store.db")
    copilot_sessions, copilot_stats = read_copilot_store_sessions(
        db_path=db_path,
        cutoff_iso=cutoff_iso,
        config=config,
        target_profile=pname,
        mined=mined,
        skipped=skipped,
        include_untagged=args.include_untagged,
        force_all=args.all,
    )
    seen = {s["session_id"] for s in copilot_sessions}
    if args.no_vscode:
        vscode_sessions, vscode_stats = [], {"watermarked": 0, "empty": 0, "skipped_files": []}
    else:
        vscode_sessions, vscode_stats = read_vscode_sessions(
            cutoff_ts=cutoff_ts,
            config=config,
            target_profile=pname,
            mined=mined,
            skipped=skipped,
            seen_ids=seen,
            include_untagged=args.include_untagged,
            force_all=args.all,
        )
    all_sessions = sorted(
        copilot_sessions + vscode_sessions,
        key=lambda s: s.get("updated_at") or "",
        reverse=True,
    )

    export_dir = local_cache_dir(pname) / "session-export"
    if export_dir.exists():
        shutil.rmtree(export_dir)
    export_dir.mkdir(parents=True, exist_ok=True)

    chunk_files = write_session_chunks(
        export_dir,
        all_sessions,
        max_chunk_chars=args.chunk_chars,
        max_sessions_per_chunk=args.chunk_size,
    )

    skipped_summary = {
        "watermarked": copilot_stats["watermarked"] + vscode_stats["watermarked"],
        "empty": copilot_stats["empty"] + vscode_stats["empty"],
        "vscode_files": vscode_stats["skipped_files"],
    }
    manifest = {
        "profile": pname,
        "exported_at": now.isoformat(),
        "days": args.days,
        "session_count": len(all_sessions),
        "copilot_store_count": len(copilot_sessions),
        "vscode_count": len(vscode_sessions),
        "skipped": skipped_summary,
        "chunks": chunk_files,
        "sessions": [
            {
                "session_id": s["session_id"],
                "source": s["source"],
                "repository": s["repository"],
                "updated_at": s["updated_at"],
                "turns": len(s["turns"]),
                "summary": s["summary"],
            }
            for s in all_sessions
        ],
    }
    manifest_path = export_dir / "manifest.json"
    atomic_write_json(manifest_path, manifest)

    print(
        json.dumps(
            {
                "profile": pname,
                "export_dir": str(export_dir),
                "manifest": str(manifest_path),
                "sessions": len(all_sessions),
                "copilot_store": len(copilot_sessions),
                "vscode": len(vscode_sessions),
                "skipped": skipped_summary,
                "chunks": chunk_files,
            },
            indent=2,
        )
    )
    return 0


def _load_manifest_updated_map(profile_name: str) -> dict[str, str]:
    manifest_map: dict[str, str] = {}
    manifest_path = local_cache_dir(profile_name) / "session-export" / "manifest.json"
    if manifest_path.is_file():
        mdata = json.loads(manifest_path.read_text(encoding="utf-8"))
        for s in mdata.get("sessions", []):
            manifest_map[s["session_id"]] = s.get("updated_at") or ""
    return manifest_map


def cmd_mark_mined(args: argparse.Namespace) -> int:
    _, config = load_config(args.config)
    pname, pcfg = resolve_profile(config, args.profile)
    root = Path(pcfg["root"])
    wm = load_watermarks(root)
    mined = wm.setdefault("mined_sessions", {})
    skipped = wm.setdefault("skipped_sessions", {})
    manifest_map = _load_manifest_updated_map(pname)

    now_iso = datetime.now(timezone.utc).isoformat()
    for sid in args.session_ids:
        skipped.pop(sid, None)
        mined[sid] = {
            "mined_at": now_iso,
            "updated_at": manifest_map.get(sid) or now_iso,
        }
    saved = save_watermarks(root, wm)
    print(f"Updated watermark for {len(args.session_ids)} mined session(s): {saved}")
    return 0


def cmd_mark_skipped(args: argparse.Namespace) -> int:
    _, config = load_config(args.config)
    pname, pcfg = resolve_profile(config, args.profile)
    root = Path(pcfg["root"])
    wm = load_watermarks(root)
    skipped = wm.setdefault("skipped_sessions", {})
    manifest_map = _load_manifest_updated_map(pname)

    now_iso = datetime.now(timezone.utc).isoformat()
    for sid in args.session_ids:
        skipped[sid] = {
            "skipped_at": now_iso,
            "updated_at": manifest_map.get(sid) or now_iso,
            "reason": args.reason,
        }
    saved = save_watermarks(root, wm)
    print(f"Marked {len(args.session_ids)} session(s) skipped ({args.reason}): {saved}")
    return 0


def cmd_compile(args: argparse.Namespace) -> int:
    from graphify.analyze import god_nodes, suggest_questions, surprising_connections
    from graphify.build import build_from_json
    from graphify.cluster import cluster, label_communities_by_hub, score_all
    from graphify.diagnostics import diagnose_extraction
    from graphify.export import to_html, to_json
    from graphify.report import generate

    _, config = load_config(args.config)
    pname, pcfg = resolve_profile(config, args.profile)
    root = Path(pcfg["root"])
    notes_dir = root / "notes"
    graph_dir = root / "graph"
    notes_dir.mkdir(parents=True, exist_ok=True)
    graph_dir.mkdir(parents=True, exist_ok=True)
    cache_base = local_cache_dir(pname)
    cache_base.mkdir(parents=True, exist_ok=True)

    # 1. Load and validate Markdown notes
    notes: list[dict[str, Any]] = []
    parse_errors: list[str] = []
    for md in sorted(notes_dir.rglob("*.md")):
        parsed, errs = parse_note_file(md, notes_dir)
        parse_errors.extend(errs)
        if parsed:
            notes.append(parsed)
    if parse_errors:
        print("Note validation errors:", file=sys.stderr)
        for err in parse_errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    # 2. Extract configured repo AST graphs (read-only on repo working trees)
    all_nodes: list[dict[str, Any]] = []
    all_edges: list[dict[str, Any]] = []
    all_hyperedges: list[dict[str, Any]] = []
    repo_stats: dict[str, dict[str, Any]] = {}
    repo_freshness: dict[str, dict[str, Any]] = {}
    repos_cfg = pcfg.get("repos") or {}

    if not args.notes_only:
        for repo_tag, rcfg in sorted(repos_cfg.items()):
            rpath = Path(rcfg["path"])
            fresh = inspect_repo_freshness(rpath, check_remote=not args.offline)
            repo_freshness[repo_tag] = fresh
            if not rpath.is_dir():
                print(f"WARNING: repo '{repo_tag}' path missing: {rpath}", file=sys.stderr)
                continue
            raw = extract_repo_ast(repo_tag, rpath, cache_base)
            rnodes, redges, rhyper = prefix_repo_extraction(repo_tag, raw)
            all_nodes.extend(rnodes)
            all_edges.extend(redges)
            all_hyperedges.extend(rhyper)
            if len(rnodes) == 0:
                fresh["warnings"].append("0 code nodes extracted (unsupported language or empty)")
            for warn in fresh["warnings"]:
                print(f"WARNING [{repo_tag}]: {warn}", file=sys.stderr)
            repo_stats[repo_tag] = {
                "nodes": len(rnodes),
                "edges": len(redges),
                "branch": fresh["branch"],
                "head": fresh["head"],
                "commit_date": fresh["commit_date"],
                "dirty_files": fresh["dirty_files"],
                "ahead": fresh["ahead"],
                "behind": fresh["behind"],
                "remote_head": fresh["remote_head"],
                "warnings": fresh["warnings"],
            }

    # Index repo AST nodes by repo/rel_path for deterministic code_refs resolution
    repo_nodes_by_file: dict[str, list[dict[str, Any]]] = {}
    for n in all_nodes:
        sf = n.get("source_file")
        if sf:
            repo_nodes_by_file.setdefault(sf, []).append(n)
    existing_ids = {n["id"] for n in all_nodes}

    # 3. Compile Markdown knowledge notes and cross-link to repo nodes
    knodes, kedges, stale_refs = compile_knowledge_notes(notes, repos_cfg, repo_nodes_by_file, existing_ids)
    all_nodes.extend(knodes)
    all_edges.extend(kedges)

    if not all_nodes:
        print("Nothing to compile: zero repo nodes and zero notes found.", file=sys.stderr)
        return 1

    merged = {
        "nodes": all_nodes,
        "edges": all_edges,
        "hyperedges": all_hyperedges,
        "input_tokens": 0,
        "output_tokens": 0,
    }

    # 4. Build graph, health check, cluster, and write derived artifacts into OneDrive root/graph
    G = build_from_json(merged, directed=False, dedup=False)
    diag = diagnose_extraction(merged, directed=False)
    communities = cluster(G)
    cohesion = score_all(G, communities)
    labels = label_communities_by_hub(G, communities)
    gods = god_nodes(G)
    surprises = surprising_connections(G, communities)
    questions = suggest_questions(G, communities, labels)

    graph_json_path = graph_dir / "graph.json"
    to_json(G, communities, str(graph_json_path), force=True, community_labels=labels)
    atomic_write_text(graph_dir / ".graphify_root", str(root))

    detection = {
        "total_files": len(repo_nodes_by_file) + len(notes),
        "total_words": sum(len(n["body"].split()) for n in notes),
        "files": {
            "code": sorted(repo_nodes_by_file.keys()),
            "document": [n["source_file"] for n in notes],
        },
    }
    report = generate(
        G,
        communities,
        cohesion,
        labels,
        gods,
        surprises,
        detection,
        {"input": 0, "output": 0},
        str(root),
        suggested_questions=questions,
    )

    active_notes = [n for n in notes if n["status"] == "active"]
    superseded_notes = [n for n in notes if n["status"] == "superseded"]
    repo_summary = ", ".join(
        f"`{k}` ({v['nodes']} nodes, {v['edges']} edges)" for k, v in repo_stats.items()
    ) or "none"
    audit_lines = [
        "",
        "## Knowledge Notes Audit",
        "",
        f"- Profile: `{pname}`",
        f"- Repos compiled: {repo_summary}",
        f"- Active notes: {len(active_notes)}",
        f"- Superseded notes: {len(superseded_notes)}",
        f"- Dangling or missing edges: {diag.get('dangling_endpoint_edges', 0) + diag.get('missing_endpoint_edges', 0)}",
    ]
    if repo_freshness:
        audit_lines.append("")
        audit_lines.append("### Repo freshness")
        for rtag, f in repo_freshness.items():
            if not f["is_git"]:
                audit_lines.append(f"- `{rtag}`: non-git directory")
                continue
            status_bits = [f"branch `{f['branch']}`", f"HEAD `{f['head']}`"]
            if f["commit_date"]:
                status_bits.append(f"last commit {f['commit_date']}")
            if f["dirty_files"]:
                status_bits.append(f"{f['dirty_files']} dirty")
            if f["ahead"] or f["behind"]:
                status_bits.append(f"ahead {f['ahead'] or 0}, behind {f['behind'] or 0}")
            if f["remote_head"] and f["remote_head"] != f["head"]:
                status_bits.append(f"origin `{f['remote_head']}`")
            warn_suffix = f" [WARN: {'; '.join(f['warnings'])}]" if f["warnings"] else " [clean]"
            audit_lines.append(f"- `{rtag}`: {', '.join(status_bits)}{warn_suffix}")
    if active_notes:
        audit_lines.append("")
        audit_lines.append("### Active notes")
        for n in active_notes:
            refs = ", ".join(n["code_refs"]) if n["code_refs"] else "none"
            audit_lines.append(f"- `{n['id']}` [{n['type']}]: {n['title']} (refs: {refs})")
    if stale_refs:
        audit_lines.append("")
        audit_lines.append("### Stale code_refs warnings")
        for s in stale_refs:
            audit_lines.append(f"- `{s['note']}` -> `{s['code_ref']}`: {s['reason']}")

    atomic_write_text(graph_dir / "GRAPH_REPORT.md", report.rstrip() + "\n" + "\n".join(audit_lines) + "\n")

    html_written = False
    if not args.no_viz:
        html_path = graph_dir / "graph.html"
        html_written = bool(to_html(G, communities, str(html_path), community_labels=labels))

    summary = {
        "profile": pname,
        "graph_json": str(graph_json_path),
        "report": str(graph_dir / "GRAPH_REPORT.md"),
        "html": str(graph_dir / "graph.html") if html_written else None,
        "nodes": G.number_of_nodes(),
        "edges": G.number_of_edges(),
        "communities": len(communities),
        "repos": repo_stats,
        "active_notes": len(active_notes),
        "superseded_notes": len(superseded_notes),
        "stale_code_refs": stale_refs,
        "health": {
            "dangling": diag.get("dangling_endpoint_edges", 0),
            "missing": diag.get("missing_endpoint_edges", 0),
            "self_loops": diag.get("self_loop_edges", 0),
        },
    }
    print(json.dumps(summary, indent=2))
    return 0


def cmd_notes(args: argparse.Namespace) -> int:
    _, config = load_config(args.config)
    pname, pcfg = resolve_profile(config, args.profile)
    notes_dir = Path(pcfg["root"]) / "notes"
    if not notes_dir.is_dir():
        print(f"No notes directory yet under {notes_dir}")
        return 0
    rows = []
    for md in sorted(notes_dir.rglob("*.md")):
        parsed, errs = parse_note_file(md, notes_dir)
        if errs:
            print("ERROR:", "; ".join(errs), file=sys.stderr)
            continue
        if not parsed:
            continue
        if args.status and parsed["status"] != args.status:
            continue
        if args.repo and args.repo not in parsed["repos"]:
            continue
        rows.append(parsed)
    for n in rows:
        print(f"{n['id']} | {n['type']} | {n['status']} | repos={','.join(n['repos'])} | {n['title']}")
    print(f"Total: {len(rows)} note(s) in profile '{pname}'")
    return 0


DEFAULT_AFFECTED_RELATIONS = (
    "calls",
    "indirect_call",
    "references",
    "imports",
    "imports_from",
    "dynamic_import",
    "re_exports",
    "inherits",
    "extends",
    "implements",
    "uses",
    "mixes_in",
    "embeds",
    "defines",
    "requires",
    "rationale_for",
    "documents_gotcha",
    "documents_incident",
    "superseded_by",
)


def cmd_passthrough(subcmd: str, args: argparse.Namespace) -> int:
    _, config = load_config(args.config)
    extra = list(args.extra)
    profile_arg = args.profile
    cleaned_extra: list[str] = []
    i = 0
    while i < len(extra):
        tok = extra[i]
        if tok == "--profile" and i + 1 < len(extra):
            profile_arg = extra[i + 1]
            i += 2
            continue
        if tok.startswith("--profile="):
            profile_arg = tok.split("=", 1)[1]
            i += 1
            continue
        cleaned_extra.append(tok)
        i += 1
    _, pcfg = resolve_profile(config, profile_arg)
    graph_json = Path(pcfg["root"]) / "graph" / "graph.json"
    if not graph_json.is_file():
        raise SystemExit(f"Central graph not built yet: {graph_json}. Run 'compile' first.")
    graphify_bin = find_graphify_bin()
    if subcmd == "affected" and not any(t == "--relation" or t.startswith("--relation=") for t in cleaned_extra):
        for rel in DEFAULT_AFFECTED_RELATIONS:
            cleaned_extra.extend(["--relation", rel])
    cmd = [graphify_bin, subcmd, *cleaned_extra, "--graph", str(graph_json)]
    res = subprocess.run(cmd)
    return res.returncode


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Multi-profile OneDrive knowledge graph CLI backed by Graphify.")
    p.add_argument("--config", type=Path, default=None, help="Path to knowledge-roots.json")
    sub = p.add_subparsers(dest="command", required=True)

    sp = sub.add_parser("profiles", help="List configured profiles and graph status")
    sp.set_defaults(func=cmd_profiles)

    sp = sub.add_parser("export-sessions", help="Export unmined sessions for one profile to local cache")
    sp.add_argument("--profile", default=None)
    sp.add_argument("--days", type=int, default=30)
    sp.add_argument("--all", action="store_true", help="Ignore watermarks and re-export window")
    sp.add_argument("--include-untagged", action="store_true", help="Include chats with no repo metadata")
    sp.add_argument("--no-vscode", action="store_true", help="Skip VS Code workspace chatSessions")
    sp.add_argument("--db", default=None, help="Override session-store.db path")
    sp.add_argument("--chunk-chars", type=int, default=15000)
    sp.add_argument("--chunk-size", type=int, default=8)
    sp.set_defaults(func=cmd_export_sessions)

    sp = sub.add_parser("mark-mined", help="Record mined session IDs in profile watermarks")
    sp.add_argument("--profile", default=None)
    sp.add_argument("session_ids", nargs="+")
    sp.set_defaults(func=cmd_mark_mined)

    sp = sub.add_parser("mark-skipped", help="Record skipped session IDs so they do not reappear in exports")
    sp.add_argument("--profile", default=None)
    sp.add_argument("--reason", default="no-durable-knowledge", help="Short skip reason (e.g. personal-only, trivial)")
    sp.add_argument("session_ids", nargs="+")
    sp.set_defaults(func=cmd_mark_skipped)

    sp = sub.add_parser("compile", help="Compile Markdown notes and repo ASTs into central Graphify graph")
    sp.add_argument("--profile", default=None)
    sp.add_argument("--notes-only", action="store_true")
    sp.add_argument("--no-viz", action="store_true")
    sp.add_argument("--offline", action="store_true", help="Skip read-only git ls-remote checks during compile")
    sp.set_defaults(func=cmd_compile)

    sp = sub.add_parser("notes", help="List knowledge notes in a profile")
    sp.add_argument("--profile", default=None)
    sp.add_argument("--status", choices=sorted(VALID_NOTE_STATUSES), default=None)
    sp.add_argument("--repo", default=None)
    sp.set_defaults(func=cmd_notes)

    for cmd_name in ("query", "path", "explain", "affected", "god-nodes", "def", "callers", "callees"):
        sp = sub.add_parser(cmd_name, help=f"Run 'graphify {cmd_name}' against the profile central graph")
        sp.add_argument("--profile", default=None)
        sp.add_argument("extra", nargs=argparse.REMAINDER)
        sp.set_defaults(func=lambda a, c=cmd_name: cmd_passthrough(c, a))

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    passthrough_cmds = {"query", "path", "explain", "affected", "god-nodes", "def", "callers", "callees"}
    args, unknown = parser.parse_known_args(argv)
    if args.command in passthrough_cmds:
        args.extra = [*unknown, *getattr(args, "extra", [])]
    elif unknown:
        parser.error(f"unrecognized arguments: {' '.join(unknown)}")
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
