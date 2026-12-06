"""Downloads the MaleCNS v1.0 connectome and builds the graph the simulator loads.

    python scripts/get_data.py

Data: Janelia FlyEM, https://male-cns.janelia.org/download/, CC-BY. About 1.1 GB is downloaded.
Files already in data/raw are checked by SHA-256 and not downloaded again.

The graph is built the same way as in Fly.exe: neurons whose annotation status is Traced, sorted
by body ID, and every published edge between two of them, in file order. No threshold, no merging,
contact counts as published.
"""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
import urllib.request
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.feather as feather
import pyarrow.ipc as ipc

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/male-cns-v1.0"
GRAPH = ROOT / "data/derived/male-cns-v1.0/graph"
BASE = "https://storage.googleapis.com/flyem-male-cns/v1.0/connectome-data/flat-connectome/"

ANNOTATIONS = "body-annotations-male-cns-v1.0-minconf-0.5.feather"
TRANSMITTERS = "body-neurotransmitters-male-cns-v1.0.feather"
WEIGHTS = "connectome-weights-male-cns-v1.0-minconf-0.5.feather"
FILES = {  # name: (bytes, sha256)
    ANNOTATIONS: (14483314, "2177e246113e4cfbf1e7772ec37c6da1955ff22e8063d0b1f833101f99a9a3b2"),
    TRANSMITTERS: (43282834, "95c9289220663abeb3409f3ad9e5a7f8a53f8093f5139d15502cd08da8879621"),
    WEIGHTS: (1051241946, "e35da783d1c686b2b58b3b87cd6a403ae43bfcfba8bff28e08ef752c1a56afc1"),
}
STATUSES = {"Traced"}
EXPECTED = (165122, 25563197)  # neurons, edges in the author's build
CHUNK = 1 << 20


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(CHUNK):
            h.update(chunk)
    return h.hexdigest()


def fetch(name: str, size: int, digest: str) -> None:
    path = RAW / name
    if path.is_file():
        print(f"{name}: уже есть, сверяю SHA-256", flush=True)
        if sha256(path) != digest:
            sys.exit(f"{name}: файл не совпадает с опубликованным. Удалите его и запустите скрипт снова.")
        return
    part = path.with_name(name + ".part")
    h, done, shown = hashlib.sha256(), 0, -1
    with urllib.request.urlopen(BASE + name, timeout=60) as response, part.open("wb") as out:
        while chunk := response.read(CHUNK):
            out.write(chunk)
            h.update(chunk)
            done += len(chunk)
            percent = done * 100 // size
            if percent != shown:
                print(f"\r{name}: {percent}% из {size / 1e6:.0f} МБ", end="", flush=True)
                shown = percent
    print()
    if done != size or h.hexdigest() != digest:
        part.unlink()
        sys.exit(f"{name}: скачался не тот файл (размер или SHA-256 не совпали). Запустите скрипт снова.")
    part.replace(path)


def build_graph() -> None:
    if (GRAPH / "manifest.json").is_file():
        print(f"Граф уже собран: {GRAPH.relative_to(ROOT)}")
        return
    if GRAPH.exists():
        sys.exit(f"{GRAPH.relative_to(ROOT)} есть, но без manifest.json. Удалите папку и запустите скрипт снова.")
    print("Собираю граф", flush=True)

    annotations = feather.read_table(RAW / ANNOTATIONS, columns=["bodyId", "status"])
    if annotations.column("bodyId").null_count:
        sys.exit("В аннотациях есть нейроны без bodyId")
    ids = annotations.column("bodyId").to_numpy()
    traced = np.fromiter((s in STATUSES for s in annotations.column("status").to_pylist()), bool, len(ids))
    body = np.unique(ids[traced]).astype(np.uint64)

    def dense(values: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Index of each body ID in `body`, and whether it is there at all."""
        index = np.searchsorted(body, values)
        index[index == len(body)] = 0
        return index, body[index] == values

    sources, targets, counts = [], [], []
    reader = ipc.open_file(pa.memory_map(str(RAW / WEIGHTS), "r"))
    for i in range(reader.num_record_batches):
        batch = reader.get_batch(i).select(["body_pre", "body_post", "weight"])
        if any(column.null_count for column in batch.columns):
            sys.exit("В таблице связей есть пустые значения")
        pre, post, weight = (column.to_numpy() for column in batch.columns)
        if np.any(pre < 0) or np.any(post < 0) or np.any(weight <= 0) or np.any(weight > np.iinfo(np.uint32).max):
            sys.exit("В таблице связей есть недопустимые значения")
        pre_index, pre_ok = dense(pre.astype(np.uint64))
        post_index, post_ok = dense(post.astype(np.uint64))
        keep = pre_ok & post_ok
        sources.append(pre_index[keep].astype(np.uint32))
        targets.append(post_index[keep].astype(np.uint32))
        counts.append(weight[keep].astype(np.uint32))
        print(f"\rСвязи: {(i + 1) * 100 // reader.num_record_batches}%", end="", flush=True)
    print()

    arrays = {"body_ids": body, "source_indices": np.concatenate(sources),
              "target_indices": np.concatenate(targets), "contact_counts": np.concatenate(counts)}
    part = GRAPH.with_name(GRAPH.name + ".part")
    shutil.rmtree(part, ignore_errors=True)
    part.mkdir(parents=True)
    for name, array in arrays.items():
        np.save(part / f"{name}.npy", array, allow_pickle=False)
    manifest = {
        "source_release": "male-cns:v1.0",
        "source_sha256": FILES[WEIGHTS][1],
        "body_ids_source_sha256": FILES[ANNOTATIONS][1],
        "body_statuses": sorted(STATUSES),
        "threshold_applied": False,
        "neuron_count": int(len(body)),
        "edge_count": int(len(arrays["source_indices"])),
        "array_sha256": {f"{name}.npy": sha256(part / f"{name}.npy") for name in arrays},
    }
    (part / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    part.replace(GRAPH)

    found = (manifest["neuron_count"], manifest["edge_count"])
    num = lambda n: f"{n:,}".replace(",", " ")
    print(f"Граф: {num(found[0])} нейронов, {num(found[1])} связей")
    if found != EXPECTED:
        print(f"Внимание: у автора было {num(EXPECTED[0])} нейронов и {num(EXPECTED[1])} связей")


def main() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    for name, (size, digest) in FILES.items():
        fetch(name, size, digest)
    build_graph()
    print("Готово. Запуск: python web/server.py")


if __name__ == "__main__":
    main()
