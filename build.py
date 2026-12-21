#!/usr/bin/env python3
"""WebBuddy — autonomous build pipeline.

One command does everything a release needs:

    1. validate manifest.json (MV3, required keys, files it references);
    2. check every HTML script/style reference and reject inline scripts (MV3 CSP);
    3. syntax-check every JavaScript file with Node (module-aware);
    4. run the Node test suite for the pure core modules;
    5. package a clean, deterministic zip named after the manifest version;
    6. print the SHA-256 so the artifact can be verified.

Usage:
    python build.py                 # full pipeline
    python build.py --skip-tests    # package without running tests
    python build.py --skip-lint     # package without the JS syntax pass

Exit code 0 only when every required step passed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"

EXCLUDED_DIRS = {
    "dist",
    ".git",
    ".idea",
    ".vscode",
    ".venv",
    "venv",
    "install",
    "node_modules",
    "__pycache__",
    "tests",
    "raw_images",
    "demo",
    ".pw-profile",
}
EXCLUDED_FILES = {
    "build.py",
    "build.ps1",
    "build.sh",
    ".gitignore",
    ".DS_Store",
    # Repo artwork that is not needed at runtime.
    "logo_1.png",
    "logo_2.png",
    "icon.png",  # source image; the generated icons/ are shipped
    # Agent context documents, not extension runtime files.
    "AGENTS.md",
    "AGENTS.local.md",
    "package.json",
    "package-lock.json",
}
EXCLUDED_SUFFIXES = {".pyc", ".pyo", ".mp4", ".mov", ".webm"}
HTML_FILES = ("popup.html", "options.html", "working-folder.html")


class BuildError(RuntimeError):
    """Fatal build problem."""


# --------------------------------------------------------------------------- #
# output helpers
# --------------------------------------------------------------------------- #

def log(step: int, total: int, title: str, detail: str = "") -> None:
    prefix = f"[{step}/{total}]"
    print(f"{prefix} {title:<16} {detail}".rstrip(), flush=True)


def fail(message: str) -> None:
    print(f"\nBUILD FAILED: {message}", file=sys.stderr, flush=True)
    sys.exit(1)


def warn(message: str) -> None:
    print(f"  warning: {message}", flush=True)


def human_bytes(size: int) -> str:
    if size < 1024:
        return f"{size} B"
    if size < 1024 * 1024:
        return f"{size / 1024:.1f} KiB"
    return f"{size / (1024 * 1024):.2f} MiB"


# --------------------------------------------------------------------------- #
# step 1 — manifest + referenced files
# --------------------------------------------------------------------------- #

def load_manifest() -> dict:
    path = ROOT / "manifest.json"
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        fail("manifest.json is missing")
    except json.JSONDecodeError as error:
        fail(f"manifest.json is not valid JSON: {error}")

    if manifest.get("manifest_version") != 3:
        fail("manifest_version must be 3 (Manifest V3)")

    name = str(manifest.get("name") or "")
    version = str(manifest.get("version") or "")
    if not name:
        fail("manifest.name is required")
    if not re.fullmatch(r"\d+\.\d+\.\d+(\.\d+)?", version):
        fail(f"manifest.version must be numeric (got {version!r})")

    background = manifest.get("background") or {}
    if not background.get("service_worker"):
        fail("manifest.background.service_worker is required for MV3")
    if background.get("type") != "module":
        fail("manifest.background.type must be 'module' (background.js uses ES imports)")

    return manifest


def manifest_references(manifest: dict) -> list[str]:
    refs: list[str] = []

    background = manifest.get("background") or {}
    if background.get("service_worker"):
        refs.append(background["service_worker"])

    action = manifest.get("action") or {}
    if action.get("default_popup"):
        refs.append(action["default_popup"])

    if manifest.get("options_page"):
        refs.append(manifest["options_page"])
    options_ui = manifest.get("options_ui") or {}
    if options_ui.get("page"):
        refs.append(options_ui["page"])

    for entry in manifest.get("content_scripts") or []:
        refs.extend(entry.get("js") or [])
        refs.extend(entry.get("css") or [])

    for icon_path in (manifest.get("icons") or {}).values():
        refs.append(icon_path)

    return refs


def check_references(manifest: dict) -> list[str]:
    missing = []
    for reference in manifest_references(manifest):
        target = ROOT / reference
        if not target.is_file():
            missing.append(reference)
        elif target.stat().st_size == 0:
            missing.append(f"{reference} (empty)")
    if missing:
        fail("manifest references files that do not exist: " + ", ".join(sorted(set(missing))))
    return sorted({Path(reference).as_posix() for reference in manifest_references(manifest)})


# --------------------------------------------------------------------------- #
# step 2 — HTML wiring
# --------------------------------------------------------------------------- #

REF_PATTERN = re.compile(r'(?:src|href)="([^"]+)"')
INLINE_SCRIPT_PATTERN = re.compile(r"<script(?![^>]*\bsrc=)[^>]*>", re.IGNORECASE)
ID_ATTRIBUTE_PATTERN = re.compile(r'id="([^"]+)"')
GET_ELEMENT_BY_ID_PATTERN = re.compile(r'getElementById\("([^"]+)"\)')
IMPORT_PATTERN = re.compile(r'^\s*import\s+(?:[^"\']+?\s+from\s+)?["\'](\.{1,2}/[^"\']+)["\']', re.MULTILINE)

PAGE_SCRIPTS = (
    ("popup.js", "popup.html"),
    ("options.js", "options.html"),
    ("working-folder.js", "working-folder.html"),
)


def check_html() -> int:
    checked = 0
    for name in HTML_FILES:
        path = ROOT / name
        if not path.is_file():
            fail(f"{name} is missing")
        text = path.read_text(encoding="utf-8")

        if INLINE_SCRIPT_PATTERN.search(text):
            fail(f"{name} contains an inline <script> block; MV3 CSP forbids it")

        for reference in REF_PATTERN.findall(text):
            if reference.startswith(("http://", "https://", "data:", "mailto:", "#")):
                continue
            target = (path.parent / reference.split("?")[0]).resolve()
            if not target.is_file():
                fail(f"{name} references a missing file: {reference}")
        checked += 1
    return checked


def check_dom_ids() -> int:
    checked = 0
    for script_name, page_name in PAGE_SCRIPTS:
        script = (ROOT / script_name).read_text(encoding="utf-8")
        page = (ROOT / page_name).read_text(encoding="utf-8")
        ids = set(ID_ATTRIBUTE_PATTERN.findall(page))
        missing = sorted({ref for ref in GET_ELEMENT_BY_ID_PATTERN.findall(script) if ref not in ids})
        if missing:
            fail(f"{script_name} looks up element ids missing from {page_name}: {', '.join(missing)}")
        checked += 1
    return checked


def check_imports() -> int:
    checked = 0
    for path in source_files():
        if path.suffix != ".js":
            continue
        text = path.read_text(encoding="utf-8")
        for specifier in IMPORT_PATTERN.findall(text):
            target = (path.parent / specifier).resolve()
            if not target.is_file():
                fail(f"{path.relative_to(ROOT).as_posix()} imports a missing module: {specifier}")
            checked += 1
    return checked


WORKER_FILES = ("background.js",) + tuple(
    f"lib/{name}.js"
    for name in ("archive", "drivers", "naming", "reconcile", "settings")
)


def strip_js_comments(text: str) -> str:
    """Remove comments so prose like "a document." cannot trip the globals scan."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
    text = re.sub(r"(?m)//\s.*$", "", text)
    return text


def check_worker_scope() -> int:
    """The service worker and its libraries must not touch page-only globals."""
    forbidden = re.compile(r"\b(document|window|localStorage|MutationObserver)\s*[.(]")
    checked = 0
    for relative in WORKER_FILES:
        path = ROOT / relative
        if not path.is_file():
            fail(f"{relative} is missing")
        source = strip_js_comments(path.read_text(encoding="utf-8"))
        match = forbidden.search(source)
        if match:
            fail(
                f"{relative} uses a page-only global ({match.group(1)}); "
                "the service worker has no DOM access"
            )
        checked += 1
    return checked


# --------------------------------------------------------------------------- #
# step 3 — JavaScript syntax
# --------------------------------------------------------------------------- #

def is_excluded(relative: Path) -> bool:
    if any(part in EXCLUDED_DIRS for part in relative.parts[:-1]):
        return True
    if relative.name in EXCLUDED_FILES:
        return True
    # Local agent context captures (git-ignored) must never reach the zip.
    if relative.name.startswith("last_context_") and relative.suffix.lower() == ".json":
        return True
    # README screenshots are repo artwork, not extension runtime files.
    if relative.name.startswith("snapshot_") and relative.suffix.lower() == ".png":
        return True
    return relative.suffix.lower() in EXCLUDED_SUFFIXES


def source_files() -> list[Path]:
    files = [path for path in ROOT.rglob("*") if path.is_file() and not is_excluded(path.relative_to(ROOT))]
    return sorted(files, key=lambda path: path.relative_to(ROOT).as_posix())


def check_javascript() -> int | None:
    node = shutil.which("node")
    if not node:
        warn("Node.js not found - skipping JS syntax check and tests")
        return None

    js_files = [path for path in source_files() if path.suffix == ".js"]
    if not js_files:
        fail("no JavaScript files found to package")

    # stdin keeps this sandbox- and filesystem-agnostic: no temp files, no
    # extension guessing, and lib/*.js is parsed as ESM exactly as Chrome does.
    for source in js_files:
        result = subprocess.run(
            [node, "--input-type=module", "--check"],
            input=source.read_text(encoding="utf-8"),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if result.returncode != 0:
            detail = (result.stderr or result.stdout or "syntax error").strip()
            fail(f"{source.relative_to(ROOT).as_posix()} failed the syntax check:\n{detail}")
    return len(js_files)


# --------------------------------------------------------------------------- #
# step 4 — tests
# --------------------------------------------------------------------------- #

TEST_FILES = ("tests/run.mjs", "tests/background.test.mjs", "tests/content.test.mjs")


def run_tests() -> str:
    node = shutil.which("node")
    if not node:
        warn("Node.js not found - tests skipped")
        return "skipped (node missing)"

    total = 0
    for relative in TEST_FILES:
        if not (ROOT / relative).is_file():
            fail(f"{relative} is missing")

        result = subprocess.run(
            [node, relative],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if result.returncode != 0:
            print(result.stdout, flush=True)
            print(result.stderr, file=sys.stderr, flush=True)
            fail(f"test suite failed: {relative}")

        match = re.search(r"All (\d+) WebBuddy .*checks passed", result.stdout or "")
        if not match:
            fail(f"test suite produced no success summary: {relative}")
        total += int(match.group(1))

    return f"{total} checks passed"


# --------------------------------------------------------------------------- #
# step 5 — package
# --------------------------------------------------------------------------- #

def build_archive(manifest: dict) -> tuple[Path, str, int, int]:
    files = source_files()
    if not files:
        fail("nothing to package")

    # Rebuild only WebBuddy's own artifacts. Anything else already in dist/
    # (editor temp folders, OS thumbnails) is left untouched: it is excluded
    # from the source tree anyway and may be locked by the environment.
    DIST.mkdir(parents=True, exist_ok=True)
    for stale in DIST.glob("*.zip"):
        stale.unlink(missing_ok=True)
    (DIST / "build.json").unlink(missing_ok=True)

    archive_name = f"WebBuddy-v{manifest['version']}.zip"
    archive_path = DIST / archive_name

    names: set[str] = set()
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for path in files:
            arcname = path.relative_to(ROOT).as_posix()
            if arcname in names:
                fail(f"duplicate archive entry: {arcname}")
            names.add(arcname)
            bundle.write(path, arcname)

    # Re-open: the artifact must be a loadable extension, i.e. manifest at root.
    with zipfile.ZipFile(archive_path) as bundle:
        corrupt = bundle.testzip()
        if corrupt:
            fail(f"corrupt zip entry: {corrupt}")
        entries = bundle.namelist()
        if "manifest.json" not in entries:
            fail("packaged zip has no manifest.json at its root")
        if len(entries) != len(files):
            fail("packaged zip entry count does not match the source tree")

    digest = hashlib.sha256(archive_path.read_bytes()).hexdigest()

    build_info = {
        "name": manifest["name"],
        "version": manifest["version"],
        "builtAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "artifact": archive_name,
        "bytes": archive_path.stat().st_size,
        "files": len(files),
        "sha256": digest,
        "python": sys.version.split()[0],
        "node": shutil.which("node") or None,
    }
    (DIST / "build.json").write_text(json.dumps(build_info, indent=2) + "\n", encoding="utf-8")

    return archive_path, digest, len(files), archive_path.stat().st_size


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def main() -> int:
    parser = argparse.ArgumentParser(description="Build the WebBuddy Chrome extension zip.")
    parser.add_argument("--skip-tests", action="store_true", help="do not run tests/run.mjs")
    parser.add_argument("--skip-lint", action="store_true", help="do not run the Node syntax check")
    args = parser.parse_args()

    total = 6
    print(f"WebBuddy build | {ROOT}\n", flush=True)

    manifest = load_manifest()
    drivers = 0
    drivers_file = ROOT / "lib" / "drivers.js"
    if drivers_file.is_file():
        drivers = len(re.findall(r"^\s{2}([a-z0-9_]+): \{", drivers_file.read_text(encoding="utf-8"), re.MULTILINE))
        catalog_file = ROOT / "lib" / "driver-catalog.js"
        if catalog_file.is_file():
            drivers += len(re.findall(r"^\s{2}([a-z0-9_]+): \{", catalog_file.read_text(encoding="utf-8"), re.MULTILINE))
    log(1, total, "manifest", f"{manifest['name']} v{manifest['version']} | MV3 | {drivers} provider driver(s)")

    references = check_references(manifest)
    log(2, total, "references", f"{len(references)} manifest file(s) present")

    html_count = check_html()
    id_count = check_dom_ids()
    import_count = check_imports()
    worker_count = check_worker_scope()
    log(
        3,
        total,
        "html / wiring",
        f"{html_count} page(s), {id_count} binding(s), {import_count} import(s), {worker_count} worker file(s), no inline scripts",
    )

    js_count = 0 if args.skip_lint else check_javascript()
    log(4, total, "js syntax", "skipped" if args.skip_lint else f"{js_count} file(s) parsed")

    tests = "skipped" if args.skip_tests else run_tests()
    log(5, total, "tests", tests)

    archive_path, digest, file_count, size = build_archive(manifest)
    log(6, total, "package", f"{archive_path.name} | {human_bytes(size)} | {file_count} files")

    print(f"\n  artifact : {archive_path}")
    print(f"  sha256   : {digest}")
    print(f"  load it  : chrome://extensions -> Developer mode -> Load unpacked -> {ROOT}")
    print("\nBuild OK.")

    # Soft consistency checks: UI copy should advertise the packaged version.
    for page in HTML_FILES:
        text = (ROOT / page).read_text(encoding="utf-8")
        if f"v{manifest['version']}" not in text:
            warn(f"{page} does not mention v{manifest['version']}")

    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BuildError as error:  # pragma: no cover - defensive
        fail(str(error))
