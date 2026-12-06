"""One live simulation: a single worker thread owns the GPU, everything else sends it commands."""
from __future__ import annotations

import copy
import json
import math
import queue
import re
import shutil
import struct
import threading
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import yaml

from .connectome import GROUPS, ROOT, Connectome
from .library import LIBRARY, MODEL_FILE, rel, safe, save as save_model
from .model import ModelError, compile_model
from .simulator import Simulator

LIVE = LIBRARY / ".live"
VOLTAGE = "voltage.f32"  # float32, frame-major: frames x neurons, primary state variable
MODELS = ROOT / "models"
HEADER = struct.Struct("<IfIfi")  # frame, t_ms, n_active, watched V, watched index


def load_model(name: str) -> dict:
    if not re.fullmatch(r"[a-z0-9_]+", str(name)):
        raise FileNotFoundError(name)
    return yaml.safe_load((MODELS / f"{name}.yaml").read_text(encoding="utf-8"))


def spec_of(config: dict) -> dict:
    return config.get("model_spec") or load_model(config["model"])


def validate(cx: Connectome, config: dict) -> dict:
    errors, resolved = [], []
    try:
        spec = spec_of(config)
        compiled = compile_model(spec)
    except ModelError as exc:
        return {"ok": False, "errors": [{"field": exc.field, "message": exc.message}], "resolved": []}
    except (KeyError, FileNotFoundError):
        return {"ok": False, "errors": [{"field": "model", "message": "Модель не найдена."}], "resolved": []}
    sim, syn = config["simulation"], config["synapses"]
    def err(field, message): errors.append({"field": field, "message": message})
    if not 0 < float(sim["dt_ms"]) <= 1: err("simulation.dt_ms", "Шаг должен быть от 0,01 до 1 мс.")
    if float(sim["duration_ms"]) <= 0: err("simulation.duration_ms", "Длительность должна быть больше нуля.")
    if float(sim["duration_ms"]) > 120000: err("simulation.duration_ms", "Больше 120 секунд за раз пока нельзя.")
    if float(syn["tau_ms"]) <= 0: err("synapses.tau_ms", "Время затухания должно быть больше нуля.")
    if float(syn["delay_ms"]) < float(sim["dt_ms"]): err("synapses.delay_ms", "Задержка не может быть меньше шага расчёта.")
    if float(syn["refractory_ms"]) < 0: err("synapses.refractory_ms", "Значение не может быть отрицательным.")
    if float(config["record"]["frame_ms"]) < float(sim["dt_ms"]): err("record.frame_ms", "Интервал записи не может быть меньше шага расчёта.")
    for kind, items in (("stimuli", config.get("stimuli") or []), ("silence", config.get("silence") or [])):
        for index, item in enumerate(items):
            n = len(cx.select(item["select"]))
            label = item.get("label") or "без названия"
            resolved.append({"kind": kind, "label": label, "neurons": n})
            if n == 0: err(f"{kind}.{index}", f"«{label}»: не найдено ни одного нейрона.")
            if float(item["to_ms"]) <= float(item["from_ms"]): err(f"{kind}.{index}", f"«{label}»: конец раньше начала.")
            if float(item["from_ms"]) >= float(sim["duration_ms"]): err(f"{kind}.{index}", f"«{label}»: начинается после конца опыта.")
            if float(item.get("value", 0)) < 0 and item.get("kind", "poisson") == "poisson": err(f"{kind}.{index}", f"«{label}»: частота не может быть отрицательной.")
    for index, item in enumerate(config.get("param_overrides") or []):
        if item.get("param") not in compiled["params"]:
            err(f"param_overrides.{index}", f"В модели нет параметра {item.get('param')}.")
    frames = float(sim["duration_ms"]) / max(float(config["record"]["frame_ms"]), float(sim["dt_ms"]))
    size = frames * cx.n * 4
    LIBRARY.mkdir(exist_ok=True)
    if size > shutil.disk_usage(LIBRARY).free - 2 * 2**30:
        err("simulation.duration_ms", f"На диске не хватит места: запись займёт {size / 2**30:.1f} ГБ.")
    return {"ok": not errors, "errors": errors, "resolved": resolved, "latex": compiled["latex"], "size_mb": size / 2**20}


def diff(old: dict | None, new: dict, prefix: str = "") -> list[str]:
    if old is None:
        return []
    out = []
    for key in sorted({*old, *new}):
        a, b = old.get(key), new.get(key)
        if a == b:
            continue
        if isinstance(a, dict) and isinstance(b, dict):
            out += diff(a, b, f"{prefix}{key}.")
        else:
            out.append(f"{prefix}{key}")
    return out


def interpret(active: np.ndarray, frame_ms: float, config: dict, vmin: float, vmax: float,
              broken_at: float | None = None, broken_share: float = 0.0, neurons: int = 1) -> list[dict]:
    notes = []
    if broken_at is not None:
        notes.append({"level": "bad", "text": f"Уравнения разошлись: примерно к {broken_at:.0f} мс значения стали бесконечными у {broken_share * 100:.0f}% нейронов. После этого результат не имеет смысла. Проверьте формулу или уменьшите шаг."})
    t0 = (np.arange(active.size) + 1) * frame_ms
    starts = [s["from_ms"] for s in config.get("stimuli") or []]
    early = active[t0 < min(starts)] if starts else active
    if early.size and early.max() > 0.01 * neurons:
        notes.append({"level": "warn", "text": f"Сеть включилась сама ещё до стимула: до {int(early.max())} активных нейронов без всякого входа."})
    if active.size and active.max() >= 0.9 * neurons:
        notes.append({"level": "warn", "text": "Срабатывали почти все нейроны сразу. Это режим насыщения, а не работа сети."})
    if broken_at is not None:
        return notes
    windows = [(s["from_ms"], s["to_ms"]) for s in config.get("stimuli") or []]
    if windows:
        start, end = min(w[0] for w in windows), max(w[1] for w in windows)
        t = (np.arange(active.size) + 1) * frame_ms
        during, after = active[(t > start) & (t <= end)], active[t > end + 50]
        peak = float(during.max()) if during.size else 0.0
        if peak == 0:
            notes.append({"level": "warn", "text": "Стимул не вызвал активности вне стимулируемых нейронов или она не записана."})
        elif after.size == 0:
            notes.append({"level": "info", "text": "Прогон закончился слишком рано после стимула, чтобы судить о затухании."})
        elif after[-max(after.size // 3, 1):].mean() > 0.5 * peak:
            notes.append({"level": "warn", "text": "Активность осталась после стимула: сеть сама себя поддерживает."})
        elif after[-max(after.size // 3, 1):].mean() < 0.05 * peak:
            gone = t[(t > end) & (active < 0.05 * peak)]
            delay = float(gone[0] - end) if gone.size else float("nan")
            notes.append({"level": "good", "text": f"Активность погасла примерно за {delay:.0f} мс после стимула."})
        else:
            notes.append({"level": "info", "text": "После стимула активность снизилась, но не исчезла."})
    if vmin < -120:
        notes.append({"level": "warn", "text": f"Потенциал опускался до {vmin:.0f} мВ. Для настоящей клетки это нереально: похоже, торможение ничем не ограничено."})
    return notes


class Session:
    def __init__(self, cx: Connectome) -> None:
        self.cx = cx
        self.commands: queue.Queue = queue.Queue()
        self.sim: Simulator | None = None
        self.state = "idle"
        self.message = ""
        self.error: str | None = None
        self.config: dict | None = None
        self.built_config: dict | None = None
        self.frames: list[bytes] = []
        self.total = np.zeros(cx.n, np.int64)
        self.speed = 0.0
        self.t_ms = 0.0
        self.last_run: str | None = None
        self.run_token = 0
        self.vfile = None
        self.model_path = ""
        threading.Thread(target=self._worker, daemon=True, name="simulator").start()

    def send(self, name: str, payload=None) -> None:
        self.commands.put((name, payload))

    def voltage_of(self, neuron: int, run_id: str | None) -> list:
        """Recorded voltage of one neuron: the given run, else the run in progress or the last one."""
        if run_id:
            path = safe(run_id) / VOLTAGE
        elif self.vfile:
            path = LIVE / VOLTAGE
        elif self.last_run:
            path = safe(self.last_run) / VOLTAGE
        else:
            return []
        if not path.is_file() or path.stat().st_size < self.cx.n * 4:
            return []
        frames = path.stat().st_size // (self.cx.n * 4)
        data = np.memmap(path, np.float32, "r", shape=(frames, self.cx.n))
        return [float(v) if math.isfinite(v) else None for v in np.array(data[:, neuron])]

    def status(self) -> dict:
        return {"state": self.state, "message": self.message, "error": self.error,
                "t_ms": self.t_ms, "speed": self.speed, "frames": len(self.frames),
                "run_token": self.run_token, "last_run": self.last_run,
                "duration_ms": (self.built_config or {}).get("simulation", {}).get("duration_ms"),
                "name": (self.built_config or {}).get("name"),
                "stimuli": (self.built_config or {}).get("stimuli") or [],
                "model_path": self.model_path}

    def _worker(self) -> None:
        while True:
            if self.state == "running":
                try:
                    name, payload = self.commands.get_nowait()
                    self._handle(name, payload)
                except queue.Empty:
                    self._frame()
            else:
                self._handle(*self.commands.get())

    def _fail(self, exc: Exception) -> None:
        self.state, self.error, self.message = "error", f"{type(exc).__name__}: {exc}", ""

    def _handle(self, name: str, payload) -> None:
        try:
            if name == "build":
                self._build(payload)
            elif name == "start" and self.state in ("ready", "paused"):
                self.state = "running"
                self.wall, self.sim_ms0 = time.perf_counter(), self.t_ms
            elif name == "pause" and self.state == "running":
                self.state = "paused"
            elif name == "step" and self.state in ("ready", "paused"):
                self._frame()
                if self.state == "running": self.state = "paused"
            elif name == "stop" and self.state in ("running", "paused"):
                self._finish()
            elif name == "restart" and self.built_config:
                self._build(self.built_config)
        except Exception as exc:
            self._fail(exc)

    def _build(self, config: dict) -> None:
        self.state, self.error, self.message = "building", None, "Готовлю сборку"
        if self.sim:
            self.sim.close()
            self.sim = None
        spec = spec_of(config)
        self.sim = Simulator(self.cx, config, spec, lambda text: setattr(self, "message", text))
        self.config = self.built_config = copy.deepcopy(config)
        self.spec = spec
        self.frames = []
        self.total[:] = 0
        self.indices, self.counts = [], []
        LIVE.mkdir(parents=True, exist_ok=True)
        if self.vfile:
            self.vfile.close()
        self.vfile = open(LIVE / VOLTAGE, "wb", buffering=0)
        self.model_path = str(config.get("model_path") or "Без названия")
        self.t_ms = 0.0
        self.speed = 0.0
        self.vmin, self.vmax = math.inf, -math.inf
        self.broken_at, self.broken_share = None, 0.0
        self.primary = self.sim.compiled["primary"]
        self.frame_steps = max(round(float(config["record"]["frame_ms"]) / self.sim.dt), 1)
        self.frame_ms = self.frame_steps * self.sim.dt
        self.started = datetime.now()
        self.run_token += 1
        self.state, self.message = "ready", ""

    def _frame(self) -> None:
        sim = self.sim
        total = round(float(self.built_config["simulation"]["duration_ms"]) / sim.dt)
        sim.advance(max(min(self.frame_steps, total - sim.step), 1))
        self.t_ms = sim.t_ms
        counts = sim.spike_counts()
        active = np.flatnonzero(counts).astype("<u4")
        spikes = np.minimum(counts[active], 255).astype(np.uint8)
        self.total += counts
        voltage = sim.read_all(self.primary)
        self.vfile.write(voltage.tobytes())
        good = voltage[np.isfinite(voltage)]
        if good.size:
            self.vmin, self.vmax = min(self.vmin, float(good.min())), max(self.vmax, float(good.max()))
        if good.size < voltage.size and self.broken_at is None:
            self.broken_at, self.broken_share = self.t_ms, 1 - good.size / voltage.size
        self.indices.append(active)
        self.counts.append(spikes)
        self.frames.append(HEADER.pack(len(self.frames), self.t_ms, len(active), math.nan, -1)
                           + active.tobytes() + spikes.tobytes())
        if self.state == "running":
            self.speed = (self.t_ms - self.sim_ms0) / 1000 / max(time.perf_counter() - self.wall, 1e-6)
        if self.t_ms >= float(self.built_config["simulation"]["duration_ms"]):
            self._finish()

    def _finish(self) -> None:
        cfg = {k: v for k, v in self.built_config.items() if k != "model_path"}
        model = safe(self.model_path)
        if not (model / MODEL_FILE).is_file():
            save_model(self.model_path, {**cfg, "model_spec": self.spec})
        path = model / "runs" / f"{self.started:%Y%m%d-%H%M%S}"
        path.mkdir(parents=True, exist_ok=True)
        run_id = rel(path)
        active = np.array([i.size for i in self.indices])
        group = self.cx.group
        by_group = np.zeros((len(self.indices), len(GROUPS)), np.int32)
        for row, i in enumerate(self.indices):
            by_group[row] = np.bincount(group[i], minlength=len(GROUPS))
        offsets = np.concatenate([[0], np.cumsum(active)]).astype(np.int64)
        np.savez_compressed(path / "spikes.npz", offsets=offsets,
                            indices=np.concatenate(self.indices) if self.indices else np.zeros(0, np.uint32),
                            counts=np.concatenate(self.counts) if self.counts else np.zeros(0, np.uint8),
                            body_ids=self.cx.body, frame_ms=self.frame_ms)
        self.vfile.close()
        self.vfile = None
        (LIVE / VOLTAGE).rename(path / VOLTAGE)
        (path / "experiment.yaml").write_text(
            yaml.safe_dump({**cfg, "model_spec": self.spec}, allow_unicode=True, sort_keys=False), encoding="utf-8")
        seconds = max(self.t_ms / 1000, 1e-9)
        summary = {
            "id": run_id, "name": model.name, "note": cfg.get("note"), "model": self.spec.get("title") or self.spec.get("name"),
            "started": self.started.isoformat(timespec="seconds"), "simulated_ms": self.t_ms, "frame_ms": self.frame_ms,
            "speed": self.speed, "spikes": int(self.total.sum()),
            "neurons_ever": int(np.count_nonzero(self.total)), "mean_rate_hz": float(self.total.mean() / seconds),
            "peak_active": int(active.max()) if active.size else 0, "voltage_var": self.primary, "active": active.tolist(),
            "by_group": by_group.tolist(), "groups": GROUPS,
            "v_range": [self.vmin, self.vmax] if math.isfinite(self.vmin) else None, "stimuli": cfg.get("stimuli") or [], "silence": cfg.get("silence") or [],
            "notes": interpret(active, self.frame_ms, cfg, self.vmin, self.vmax, self.broken_at, self.broken_share, self.cx.n), "identity": self.sim.identity,
        }
        (path / "summary.json").write_text(json.dumps(summary, ensure_ascii=False), encoding="utf-8")
        self.last_run = run_id
        self.state = "finished"
