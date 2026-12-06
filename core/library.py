"""Library on disk: folders nest freely, a model is a folder holding model.yaml, runs sit inside it.

    library/
      Папка/Вложенная/Имя модели/
        model.yaml                 everything from the settings panel
        runs/20261105-031805/      experiment.yaml, summary.json, spikes.npz, voltage.f32
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

import yaml

from .connectome import ROOT

LIBRARY = ROOT / "library"
MODEL_FILE = "model.yaml"
BAD_NAME = re.compile(r"[/\\\x00-\x1f]")


class LibraryError(ValueError):
    pass


def safe(path: str) -> Path:
    """Resolve a library-relative path, refusing anything that leaves the library."""
    parts = [p for p in str(path).split("/") if p]
    if not parts:
        return LIBRARY
    for part in parts:
        if part.startswith(".") or BAD_NAME.search(part) or len(part) > 80:
            raise LibraryError(f"Недопустимое имя: {part}")
    full = LIBRARY.joinpath(*parts).resolve()
    if not full.is_relative_to(LIBRARY.resolve()):
        raise LibraryError("Путь вне библиотеки")
    return full


def check_name(path: str) -> None:
    if Path(path).name.lower() == "runs":
        raise LibraryError("Имя runs занято: так называется папка прогонов.")


def rel(path: Path) -> str:
    return path.resolve().relative_to(LIBRARY.resolve()).as_posix()


def is_model(path: Path) -> bool:
    return (path / MODEL_FILE).is_file()


def run_info(path: Path) -> dict | None:
    try:
        summary = json.loads((path / "summary.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    for key in ("active", "by_group", "groups", "stimuli", "silence"):
        summary.pop(key, None)
    size = sum(f.stat().st_size for f in path.iterdir() if f.is_file())
    return {**summary, "id": rel(path), "size_mb": round(size / 2**20, 1),
            "has_voltage": (path / "voltage.f32").is_file()}


def tree(path: Path = LIBRARY) -> list[dict]:
    items = []
    for child in sorted((p for p in path.iterdir() if p.is_dir() and not p.name.startswith(".")),
                        key=lambda p: (is_model(p), p.name.lower())):
        if is_model(child):
            folder = child / "runs"
            runs = [run_info(r) for r in sorted(folder.iterdir(), reverse=True)] if folder.is_dir() else []
            items.append({"type": "model", "name": child.name, "path": rel(child),
                          "runs": [r for r in runs if r]})
        else:
            items.append({"type": "folder", "name": child.name, "path": rel(child),
                          "children": tree(child)})
    return items


def load(path: str) -> dict:
    target = safe(path)
    if not is_model(target):
        raise LibraryError("Такой модели нет")
    return yaml.safe_load((target / MODEL_FILE).read_text(encoding="utf-8"))


def save(path: str, config: dict) -> None:
    check_name(path)
    target = safe(path)
    target.mkdir(parents=True, exist_ok=True)
    clean = {k: v for k, v in config.items() if k not in ("model_path", "name")}
    temporary = target / f".{MODEL_FILE}.tmp"
    temporary.write_text(yaml.safe_dump(clean, allow_unicode=True, sort_keys=False), encoding="utf-8")
    temporary.replace(target / MODEL_FILE)


def make_folder(path: str) -> None:
    check_name(path)
    target = safe(path)
    if target.exists():
        raise LibraryError("Такое имя уже есть")
    parent = target.parent
    if parent != LIBRARY.resolve() and is_model(parent):
        raise LibraryError("Внутри модели папку создать нельзя")
    target.mkdir(parents=True)


def move(source: str, destination: str) -> None:
    check_name(destination)
    a, b = safe(source), safe(destination)
    if not a.exists():
        raise LibraryError("Такого элемента нет")
    if b.exists():
        raise LibraryError("Такое имя уже есть")
    if b.is_relative_to(a):
        raise LibraryError("Нельзя переместить папку внутрь неё самой")
    if any(is_model(p) for p in b.parents if p != LIBRARY.resolve() and p.is_relative_to(LIBRARY.resolve())):
        raise LibraryError("Внутрь модели перемещать нельзя")
    b.parent.mkdir(parents=True, exist_ok=True)
    a.rename(b)


def remove(path: str) -> None:
    target = safe(path)
    if target == LIBRARY.resolve() or not target.exists():
        raise LibraryError("Такого элемента нет")
    shutil.rmtree(target)
