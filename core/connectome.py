"""MaleCNS connectome tables: graph arrays, annotations, neuron selectors, transmitter signs."""
from __future__ import annotations

from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow.feather as feather

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
RAW = DATA / "raw/male-cns-v1.0"
GRAPH = DATA / "derived/male-cns-v1.0/graph"

GROUPS = ["Центральный мозг", "Зрительная система", "Сенсорные", "Нисходящие",
          "Восходящие", "Нервная цепочка", "Моторные", "Прочие"]
EXCITATORY = ("acetylcholine", "dopamine", "octopamine", "serotonin")
INHIBITORY = ("gaba", "glutamate")


def group_of(superclass) -> int:
    s = str(superclass)
    if "sensory" in s: return 2
    if "motor" in s: return 6
    if s in ("descending_neuron", "efferent_descending"): return 3
    if s in ("ascending_neuron", "efferent_ascending"): return 4
    if s.startswith(("ol_", "visual")): return 1
    if s.startswith("vnc"): return 5
    if s.startswith("cb"): return 0
    return 7


@dataclass
class Connectome:
    body: np.ndarray
    src: np.ndarray
    tgt: np.ndarray
    contacts: np.ndarray
    table: pd.DataFrame

    @property
    def n(self) -> int:
        return len(self.body)

    @cached_property
    def group(self) -> np.ndarray:
        return np.array([group_of(s) for s in self.table["superclass"]], np.uint8)

    @cached_property
    def body_index(self) -> dict[int, int]:
        return {int(b): i for i, b in enumerate(self.body)}

    @cached_property
    def order_out(self) -> np.ndarray:
        return np.argsort(self.src, kind="stable")

    @cached_property
    def order_in(self) -> np.ndarray:
        return np.argsort(self.tgt, kind="stable")

    @cached_property
    def ptr_out(self) -> np.ndarray:
        return np.searchsorted(self.src[self.order_out], np.arange(self.n + 1))

    @cached_property
    def ptr_in(self) -> np.ndarray:
        return np.searchsorted(self.tgt[self.order_in], np.arange(self.n + 1))

    def select(self, spec: dict) -> np.ndarray:
        """Neurons matching any listed type, class, subclass, group, superclass or bodyId."""
        t = self.table
        mask = np.zeros(self.n, bool)
        for key, column in (("types", "type"), ("classes", "class"), ("subclasses", "subclass"),
                            ("superclasses", "superclass")):
            if spec.get(key):
                mask |= t[column].isin(spec[key]).values
        if spec.get("groups"):
            mask |= np.isin(self.group, spec["groups"])
        for body in spec.get("bodies") or []:
            index = self.body_index.get(int(body))
            if index is not None:
                mask[index] = True
        return np.flatnonzero(mask)

    def neuron_signs(self, table: dict[str, float], unresolved: str, seed: int) -> np.ndarray:
        labels = self.table["nt"].fillna("unclear").str.lower().values
        signs = np.zeros(self.n, np.float32)
        known = np.zeros(self.n, bool)
        for name, value in table.items():
            hit = labels == name
            signs[hit] = float(value)
            known |= hit
        rest = ~known
        if unresolved == "excitatory":
            signs[rest] = 1.0
        elif unresolved == "inhibitory":
            signs[rest] = -1.0
        elif unresolved == "balanced":
            signs[rest] = np.random.default_rng(seed).choice([-1.0, 1.0], int(rest.sum()))
        return signs


_cache: Connectome | None = None


def load() -> Connectome:
    global _cache
    if _cache is not None:
        return _cache
    body = np.load(GRAPH / "body_ids.npy").astype(np.int64)
    columns = ["bodyId", "type", "instance", "superclass", "class", "subclass", "somaSide",
               "rootSide", "flywireType"]
    a = feather.read_table(RAW / "body-annotations-male-cns-v1.0-minconf-0.5.feather",
                           columns=columns).to_pandas().drop_duplicates("bodyId")
    a = a.set_index("bodyId").reindex(body)
    nt = feather.read_table(RAW / "body-neurotransmitters-male-cns-v1.0.feather",
                            columns=["body", "consensus_nt"]).to_pandas()
    a["nt"] = nt.drop_duplicates("body").set_index("body")["consensus_nt"].reindex(body).values
    _cache = Connectome(body, np.load(GRAPH / "source_indices.npy"),
                        np.load(GRAPH / "target_indices.npy"),
                        np.load(GRAPH / "contact_counts.npy"), a.reset_index())
    return _cache
