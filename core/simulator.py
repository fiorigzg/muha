"""Whole-CNS GeNN simulator built entirely from one experiment config."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
from pygenn import GeNNModel, create_neuron_model, init_postsynaptic, init_weight_update

from .connectome import DATA, Connectome
from .model import compile_model

DEGREE_BOUNDS = (64, 128, 256, 512, 1024, 2048, 4096, 8192)  # bounds sparse-row padding


class Simulator:
    def __init__(self, cx: Connectome, config: dict, spec: dict, progress=lambda text: None) -> None:
        self.cx, self.config = cx, config
        sim, syn = config["simulation"], config["synapses"]
        self.dt = float(sim["dt_ms"])
        compiled = compile_model({**spec, "clear_synapse_on_spike": syn.get("clear_on_spike", False)})
        self.compiled = compiled
        self.state_names = compiled["state"]
        n = cx.n

        progress("Считаю веса связей")
        signs = cx.neuron_signs(syn["transmitters"], syn["unresolved"], int(sim["seed"]))
        src, tgt = cx.src, cx.tgt
        if syn.get("shuffle"):
            tgt = np.random.default_rng(int(sim["seed"])).permutation(tgt)
        edge_sign = signs[src]
        weight = cx.contacts.astype(np.float32) * edge_sign * np.float32(syn["mv_per_contact"])
        weight[edge_sign < 0] *= np.float32(syn["inhibitory_gain"])
        for edit in syn.get("edits") or []:
            a = np.zeros(n, bool); a[cx.select(edit["from"])] = True
            b = np.zeros(n, bool); b[cx.select(edit["to"])] = True
            weight[a[src] & b[tgt]] *= np.float32(edit["factor"])

        progress("Раскладываю нейроны по популяциям")
        degree = np.bincount(src, minlength=n)
        group = np.searchsorted(np.asarray(DEGREE_BOUNDS), degree, side="right").astype(np.uint8)
        count = len(DEGREE_BOUNDS) + 1
        members = [np.flatnonzero(group == g).astype(np.uint32) for g in range(count)]
        local = np.empty(n, np.uint32)
        for m in members:
            local[m] = np.arange(m.size, dtype=np.uint32)
        self.group, self.local, self.members = group, local, members

        # A parameter becomes a per-neuron variable only if something overrides it, because
        # shared parameters compile to constants and cost no memory reads.
        overrides = config.get("param_overrides") or []
        per_neuron = {}
        for item in overrides:
            name = item["param"]
            array = per_neuron.setdefault(name, np.full(n, compiled["params"][name], np.float32))
            array[cx.select(item["select"])] = float(item["value"])
        shared = {k: v for k, v in compiled["params"].items() if k not in per_neuron}
        extra_shared = {
            "SynDecay": float(np.exp(-self.dt / float(syn["tau_ms"]))),
            "TauRefrac": max(float(syn["refractory_ms"]) - self.dt, 0.0),
            "NoiseSd": float(sim.get("noise_sd", 0.0)),
        }
        variables = [(name, "scalar") for name in self.state_names]
        variables += [(name, "scalar") for name in per_neuron]
        variables += [(name, "scalar") for name in
                      ("I", "Iext", "Rate", "Silenced", "RefracTime", "SpikeCount")]
        digest = hashlib.sha256(json.dumps(
            [compiled["sim_code"], compiled["threshold_code"], compiled["reset_code"],
             shared, extra_shared, sorted(per_neuron), self.dt, syn["delay_ms"],
             hashlib.sha256(weight.tobytes()).hexdigest(),
             hashlib.sha256(tgt.tobytes()).hexdigest()],
            sort_keys=True).encode()).hexdigest()[:12]
        self.identity = digest
        neuron = create_neuron_model(
            f"N{digest}", params=[*shared, *extra_shared], vars=variables,
            sim_code=compiled["sim_code"], threshold_condition_code=compiled["threshold_code"],
            reset_code=compiled["reset_code"])
        model = GeNNModel("float", f"muha_{digest}", backend="cuda", manual_device_id=0)
        model.dt = self.dt
        model.seed = int(sim["seed"])

        inits = {name: np.full(n, value, np.float32) for name, value in compiled["inits"].items()}
        for item in config.get("initial") or []:
            inits[item["var"]][cx.select(item["select"])] = float(item["value"])
        self.pops = []
        for g, m in enumerate(members):
            values = {name: inits[name][m] for name in self.state_names}
            values.update({name: per_neuron[name][m] for name in per_neuron})
            values.update({name: 0.0 for name in ("I", "Iext", "Rate", "Silenced", "RefracTime", "SpikeCount")})
            self.pops.append(model.add_neuron_population(
                f"pop{g}", int(m.size), neuron, {**shared, **extra_shared}, values))

        progress("Создаю 25 млн связей")
        delay = max(round(float(syn["delay_ms"]) / self.dt) - 1, 0)
        keep = weight != 0
        s_all, t_all, w_all = src[keep], tgt[keep], weight[keep]
        self.edges_built = int(keep.sum())
        for a in range(count):
            pick = group[s_all] == a
            s, t, w = s_all[pick], t_all[pick], w_all[pick]
            for b in range(count):
                hit = group[t] == b
                if not hit.any():
                    continue
                link = model.add_synapse_population(
                    f"e{a}_{b}", "SPARSE", self.pops[a], self.pops[b],
                    init_weight_update("StaticPulse", {}, {"g": w[hit]}),
                    init_postsynaptic("DeltaCurr"))
                link.set_sparse_connections(local[s[hit]], local[t[hit]])
                link.axonal_delay_steps = delay
        path = DATA / "build" / digest
        path.mkdir(parents=True, exist_ok=True)
        progress("Компилирую код для GPU")
        model.build(path_to_model=str(path), always_rebuild=False)
        progress("Загружаю модель в память GPU")
        model.load()
        self.model = model
        self.step = 0
        self.previous = np.zeros(n, np.float64)
        self._events()

    def _events(self) -> None:
        """Collect stimulus and silencing windows. Overlapping windows combine, never cancel."""
        cx, dt = self.cx, self.dt
        self.windows = []
        for item in self.config.get("stimuli") or []:
            var = "Rate" if item.get("kind", "poisson") == "poisson" else "Iext"
            self.windows.append((var, cx.select(item["select"]), round(item["from_ms"] / dt),
                                 round(item["to_ms"] / dt), float(item["value"])))
        for item in self.config.get("silence") or []:
            self.windows.append(("Silenced", cx.select(item["select"]), round(item["from_ms"] / dt),
                                 round(item["to_ms"] / dt), 1.0))
        self.boundaries = {edge for w in self.windows for edge in (w[2], w[3])}

    def _apply(self) -> None:
        """Set every input from the windows active at this step."""
        values = {name: np.zeros(self.cx.n, np.float32) for name in ("Rate", "Iext", "Silenced")}
        for var, neurons, on, off, value in self.windows:
            if on <= self.step < off:
                if var == "Silenced":
                    values[var][neurons] = 1.0
                else:
                    values[var][neurons] += value
        for pop, members in zip(self.pops, self.members):
            for name, array in values.items():
                variable = pop.vars[name]
                np.asarray(variable.view).reshape(-1)[:] = array[members]
                variable.push_to_device()

    def advance(self, steps: int) -> None:
        for _ in range(steps):
            if self.step in self.boundaries:
                self._apply()
            self.model.step_time()
            self.step += 1

    @property
    def t_ms(self) -> float:
        return self.step * self.dt

    def spike_counts(self) -> np.ndarray:
        total = np.empty(self.cx.n, np.float64)
        for pop, m in zip(self.pops, self.members):
            v = pop.vars["SpikeCount"]
            v.pull_from_device()
            total[m] = np.asarray(v.view).reshape(-1)
        delta = total - self.previous
        self.previous = total
        return np.rint(delta).astype(np.int32)

    def read_all(self, var: str) -> np.ndarray:
        """One variable of every neuron, in graph order."""
        out = np.empty(self.cx.n, np.float32)
        for pop, members in zip(self.pops, self.members):
            variable = pop.vars[var]
            variable.pull_from_device()
            out[members] = np.asarray(variable.view).reshape(-1)
        return out

    def read(self, var: str, neurons: np.ndarray) -> np.ndarray:
        out = np.empty(len(neurons), np.float32)
        for g, pop in enumerate(self.pops):
            at = np.flatnonzero(self.group[neurons] == g)
            if at.size:
                v = pop.vars[var]
                v.pull_from_device()
                out[at] = np.asarray(v.view).reshape(-1)[self.local[neurons[at]]]
        return out

    def close(self) -> None:
        self.model.unload()
