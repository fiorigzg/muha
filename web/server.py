"""Panel server. It listens on localhost only: model formulas are compiled to GPU code."""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import socket
import sys
import tempfile
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import numpy as np
import uvicorn
import yaml
from fastapi import Body, Depends, FastAPI, Header, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from core import connectome
from core.connectome import GROUPS
from core.model import ModelError, compile_model
from core import library
from core.library import LibraryError
from core.session import HEADER, MODELS, Session, diff, validate

STATIC = Path(__file__).parent / "static"
print("Загружаю коннектом", flush=True)
cx = connectome.load()
_ = cx.ptr_in, cx.ptr_out
signs_default = cx.neuron_signs({k: 1 for k in connectome.EXCITATORY} | {k: -1 for k in connectome.INHIBITORY}, "zero", 1)
degree_in = np.bincount(cx.tgt, minlength=cx.n)
degree_out = np.bincount(cx.src, minlength=cx.n)
t = cx.table
by_type: dict[str, np.ndarray] = {str(k): v.values for k, v in t.groupby("type").groups.items()}
type_keys = sorted(by_type, key=str.lower)
session = Session(cx)
app = FastAPI(title="Муха")


class Seat:
    """One computer controls the simulator at a time; everyone else only watches.

    A browser identifies itself by a token it keeps in localStorage. The seat passes on when the
    owner's tabs have all been closed for GRACE seconds (a reload or a dropped websocket must not
    lose it), or the owner sat idle for IDLE seconds with nothing running, or someone takes it."""
    IDLE, GRACE = 300, 20

    def __init__(self) -> None:
        self.owner: str | None = None
        self.active = 0.0
        self.gone_at: float | None = None
        self.sockets: dict[str, int] = {}

    def free(self) -> bool:
        if self.owner is None:
            return True
        if self.sockets.get(self.owner, 0) == 0:
            return self.gone_at is not None and time.time() - self.gone_at > self.GRACE
        return time.time() - self.active > self.IDLE and session.state not in ("running", "building")

    def claim(self, token: str, force: bool = False) -> bool:
        if not token:
            return False
        if force or self.owner == token or self.free():
            if self.owner != token:
                self.owner, self.active = token, time.time()
            self.gone_at = None
            return True
        return False

    def attach(self, token: str) -> None:
        self.sockets[token] = self.sockets.get(token, 0) + 1
        if token == self.owner:
            self.gone_at = None

    def detach(self, token: str) -> None:
        self.sockets[token] -= 1
        if token == self.owner and self.sockets[token] == 0:
            self.gone_at = time.time()

    def view(self, token: str) -> dict:
        watching = sum(1 for t, c in self.sockets.items() if c > 0 and t != self.owner)
        return {"mine": self.owner == token, "free": self.free(), "watching": watching}


seat = Seat()


def control(x_seat: str = Header("")) -> str:
    """Dependency for everything that changes state: only the seat owner may call it."""
    if not seat.claim(x_seat):
        raise HTTPException(423, "Управляет другой компьютер")
    seat.active = time.time()
    return x_seat


@app.post("/api/seat/take")
def seat_take(x_seat: str = Header("")) -> dict:
    seat.claim(x_seat, force=True)
    return {"ok": True}

PRESETS = [
    ("Механорецепторы антенн JO-F", {"types": ["JO-FV", "JO-FD1", "JO-FD2"]}, "Чувствуют движение антенн. Запускают чистку."),
    ("Вкусовые нейроны лабеллума", {"subclasses": ["labellar bristle"]}, "Вкусовые щетинки на хоботке. Какой вкус какой клетке соответствует, в данных не размечено."),
    ("Обонятельные нейроны ORN", {"classes": ["olfactory"]}, "Запахи от антенн и щупиков."),
    ("Ламина L1", {"types": ["L1"]}, "Первый зрительный слой, канал светлых изменений."),
    ("Ламина L2", {"types": ["L2"]}, "Первый зрительный слой, канал тёмных изменений."),
    ("Гигантские волокна DNp01", {"types": ["DNp01"]}, "Команда на побег."),
    ("Нисходящие нейроны", {"groups": [3]}, "Весь канал из мозга в нервную цепочку."),
    ("Моторные нейроны", {"groups": [6]}, "Выход на мышцы."),
]


def row(i: int) -> dict:
    r = t.iloc[i]
    clean = lambda v: None if v is None or v != v else v
    return {"idx": int(i), "body": int(cx.body[i]), "type": clean(r["type"]), "group": int(cx.group[i]),
            "nt": clean(r["nt"]), "side": clean(r["somaSide"]), "in": int(degree_in[i]), "out": int(degree_out[i])}


@app.get("/api/meta")
def meta() -> dict:
    models = [{"id": p.stem, **yaml.safe_load(p.read_text(encoding="utf-8"))} for p in sorted(MODELS.glob("*.yaml"))]
    return {"groups": GROUPS, "models": models, "n": cx.n, "edges": int(len(cx.src)),
            "presets": [{"label": a, "select": b, "hint": c, "neurons": int(len(cx.select(b)))} for a, b, c in PRESETS],
            "transmitters": sorted({*connectome.EXCITATORY, *connectome.INHIBITORY}),
            "nt_counts": {str(k): int(v) for k, v in t["nt"].fillna("unclear").str.lower().value_counts().items()},
            "default": yaml.safe_load((ROOT / "experiments/baseline.yaml").read_text(encoding="utf-8"))}


@app.post("/api/model/check")
def model_check(spec: dict = Body(...)) -> dict:
    try:
        c = compile_model(spec)
        return {"ok": True, "latex": c["latex"], "code": c["sim_code"]}
    except ModelError as exc:
        return {"ok": False, "field": exc.field, "message": exc.message}


@app.post("/api/validate")
def api_validate(config: dict = Body(...)) -> dict:
    result = validate(cx, config)
    result["changes"] = diff(session.built_config, config)
    result["built"] = session.built_config is not None
    return result


@app.post("/api/build")
def build(config: dict = Body(...), _: str = Depends(control)) -> dict:
    result = validate(cx, config)
    if result["ok"]:
        session.state, session.message = "building", "В очереди на сборку"
        session.send("build", config)
    return result


@app.post("/api/command/{name}")
def command(name: str, _: str = Depends(control)) -> dict:
    if name not in {"start", "pause", "step", "stop", "restart"}:
        raise HTTPException(404)
    session.send(name)
    return {"ok": True}


@app.post("/api/experiment/parse")
async def parse(file: UploadFile) -> dict:
    try:
        data = yaml.safe_load(await file.read())
        if not isinstance(data, dict) or "simulation" not in data:
            raise ValueError
    except (yaml.YAMLError, ValueError):
        raise HTTPException(422, "Это не файл эксперимента: нужен YAML с разделом simulation.")
    return data


@app.post("/api/experiment/yaml")
def to_yaml(config: dict = Body(...)) -> Response:
    text = yaml.safe_dump(config, allow_unicode=True, sort_keys=False)
    return Response(text, media_type="text/yaml; charset=utf-8")


@app.get("/api/neurons")
def neurons(q: str = "", group: int = -1, nt: str = "", sort: str = "rate", offset: int = 0, limit: int = 50) -> dict:
    mask = np.ones(cx.n, bool)
    text = q.strip()
    if text:
        if text.isdigit():
            mask &= np.char.startswith(cx.body.astype(str), text)
        else:
            mask &= t["type"].fillna("").str.contains(text, case=False, regex=False).values
    if group >= 0:
        mask &= cx.group == group
    if nt:
        mask &= (t["nt"] == nt).values
    hit = np.flatnonzero(mask)
    seconds = max(session.t_ms / 1000, 1e-9)
    key = {"rate": -session.total[hit], "in": -degree_in[hit], "out": -degree_out[hit]}.get(sort)
    if key is not None:
        hit = hit[np.argsort(key, kind="stable")]
    rows = [{**row(int(i)), "rate": float(session.total[i] / seconds)} for i in hit[offset:offset + limit]]
    return {"total": int(hit.size), "rows": rows}


def partners(order, ptr, index, other, limit=60):
    edges = order[ptr[index]:ptr[index + 1]]
    w = cx.contacts[edges]
    s = signs_default[cx.src[edges]]
    top = edges[np.argsort(-w, kind="stable")[:limit]]
    return ([{**row(int(other[e])), "contacts": int(cx.contacts[e]), "sign": int(signs_default[cx.src[e]])} for e in top],
            {"partners": int(edges.size), "contacts": int(w.sum()), "excitatory": int((s > 0).sum()),
             "inhibitory": int((s < 0).sum()), "unresolved": int((s == 0).sum())})


@app.get("/api/neuron/{index}")
def neuron(index: int) -> dict:
    if not 0 <= index < cx.n:
        raise HTTPException(404, "Такого нейрона нет")
    inputs, in_s = partners(cx.order_in, cx.ptr_in, index, cx.src)
    outputs, out_s = partners(cx.order_out, cx.ptr_out, index, cx.tgt)
    r = t.iloc[index]
    clean = lambda v: None if v is None or v != v else v
    return {**row(index), "instance": clean(r["instance"]), "superclass": clean(r["superclass"]),
            "class": clean(r["class"]), "subclass": clean(r["subclass"]), "same_type": int(len(by_type.get(str(r["type"]), []))),
            "inputs": inputs, "outputs": outputs, "in_summary": in_s, "out_summary": out_s}


body_text = cx.body.astype(str)


@app.get("/api/search")
def search(q: str) -> dict:
    """Types by name, or neurons by the start of their bodyId (a leading # is allowed)."""
    text = q.strip().lstrip("#").strip()
    if text.isdigit():
        hit = np.flatnonzero(np.char.startswith(body_text, text))
        exact = cx.body_index.get(int(text))
        if exact is not None:
            hit = np.concatenate([[exact], hit[hit != exact]])
        clean = lambda v: v if isinstance(v, str) else "без типа"
        return {"results": [{"type": clean(t.iloc[i]["type"]), "indices": [int(i)], "body": int(cx.body[i])} for i in hit[:12]],
                "more": int(max(hit.size - 12, 0))}
    low = text.lower()
    names = [k for k in type_keys if k.lower().startswith(low)]
    names += [k for k in type_keys if low in k.lower() and k not in names]
    return {"results": [{"type": k, "indices": by_type[k].tolist()[:2000], "count": int(len(by_type[k]))} for k in names[:12]]}


def run_path(run_id: str) -> Path:
    try:
        path = library.safe(run_id)
    except LibraryError as exc:
        raise HTTPException(404, str(exc))
    if not (path / "summary.json").is_file():
        raise HTTPException(404, "Такого прогона нет")
    return path


def guarded(action, *args):
    try:
        return action(*args)
    except LibraryError as exc:
        raise HTTPException(422, str(exc))


def follow(old: str, new: str) -> None:
    """Keep the running model's destination valid when it, or a folder above it, moves."""
    current = session.model_path
    if current == old or current.startswith(old + "/"):
        session.model_path = new + current[len(old):]
        if session.built_config:
            session.built_config["model_path"] = session.model_path
    if session.last_run and session.last_run.startswith(old + "/"):
        session.last_run = new + session.last_run[len(old):]


def busy_with(path: str) -> bool:
    current = session.model_path
    return session.state in ("building", "running", "paused") and (current == path or current.startswith(path + "/"))


@app.get("/api/library")
def library_tree() -> list:
    library.LIBRARY.mkdir(exist_ok=True)
    return library.tree()


@app.get("/api/library/model")
def library_model(path: str) -> dict:
    return guarded(library.load, path)


@app.post("/api/library/model")
def library_save(path: str, config: dict = Body(...), _: str = Depends(control)) -> dict:
    guarded(library.save, path, config)
    return {"ok": True}


@app.post("/api/library/folder")
def library_folder(path: str, _: str = Depends(control)) -> dict:
    guarded(library.make_folder, path)
    return {"ok": True}


@app.post("/api/library/move")
def library_move(source: str, destination: str, _: str = Depends(control)) -> dict:
    guarded(library.move, source, destination)
    follow(source, destination)
    return {"ok": True}


@app.delete("/api/library")
def library_delete(path: str) -> dict:
    if busy_with(path):
        raise HTTPException(422, "Сейчас идёт расчёт этой модели")
    guarded(library.remove, path)
    return {"ok": True}


@app.get("/api/run")
def run(id: str) -> dict:
    return json.loads((run_path(id) / "summary.json").read_text(encoding="utf-8"))


@app.get("/api/run/experiment")
def run_experiment(id: str) -> dict:
    return yaml.safe_load((run_path(id) / "experiment.yaml").read_text(encoding="utf-8"))


@app.get("/api/run/download")
def run_download(id: str) -> FileResponse:
    path = run_path(id)
    handle, name = tempfile.mkstemp(suffix=".zip")
    os.close(handle)
    with zipfile.ZipFile(name, "w", zipfile.ZIP_STORED, allowZip64=True) as z:
        for f in path.iterdir():
            z.write(f, f.name)
    return FileResponse(name, media_type="application/zip", filename="run.zip",
                        background=BackgroundTask(os.unlink, name))


@app.get("/api/voltage/{index}")
def voltage(index: int, run: str = "") -> dict:
    if not 0 <= index < cx.n:
        raise HTTPException(404, "Такого нейрона нет")
    if run:
        run_path(run)
    return {"values": session.voltage_of(index, run or None)}


@app.get("/api/run/frames")
def run_frames(id: str) -> Response:
    """All frames of a saved run in the live stream's layout, each prefixed by its length."""
    d = np.load(run_path(id) / "spikes.npz")
    offsets, indices, counts = d["offsets"], d["indices"], d["counts"]
    frame_ms = float(d["frame_ms"])
    end = json.loads((run_path(id) / "summary.json").read_text(encoding="utf-8"))["simulated_ms"]
    parts = []
    for i in range(len(offsets) - 1):
        a, b = int(offsets[i]), int(offsets[i + 1])
        body = HEADER.pack(i, min((i + 1) * frame_ms, end), b - a, float("nan"), -1) + indices[a:b].astype("<u4").tobytes() + counts[a:b].tobytes()
        parts += [len(body).to_bytes(4, "little"), body]
    return Response(b"".join(parts), media_type="application/octet-stream")


@app.delete("/api/run")
def run_delete(id: str, _: str = Depends(control)) -> dict:
    shutil.rmtree(run_path(id))
    return {"ok": True}


@app.websocket("/ws")
async def stream(socket: WebSocket, seat_token: str = "") -> None:
    await socket.accept()
    sent, token = 0, -1
    seat.attach(seat_token)

    async def receive() -> None:
        while True:
            await socket.receive_text()

    task = asyncio.create_task(receive())
    try:
        while not task.done():
            if session.run_token != token:
                token, sent = session.run_token, 0
            seat.claim(seat_token)  # a free seat goes to whoever is watching
            await socket.send_text(json.dumps({**session.status(), "seat": seat.view(seat_token)}))
            frames = session.frames
            while sent < len(frames):
                await socket.send_bytes(frames[sent])
                sent += 1
            await asyncio.sleep(0.07)
        task.result()
    except WebSocketDisconnect:
        pass
    finally:
        task.cancel()
        seat.detach(seat_token)


@app.get("/")
def index() -> Response:
    """The page names its scripts by modification time, so a browser never runs stale code."""
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    for name in ("app.js", "style.css"):
        html = html.replace(f"/static/{name}", f"/static/{name}?v={int((STATIC / name).stat().st_mtime)}")
    return Response(html, media_type="text/html", headers={"Cache-Control": "no-store"})


app.mount("/static", StaticFiles(directory=STATIC), name="static")

if __name__ == "__main__":
    # The socket is bound here, so "Готово" is printed only once the panel can really be opened.
    sock = socket.socket()
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.bind(("127.0.0.1", 7870))
    except OSError:
        sys.exit("Порт 7870 занят: панель, видимо, уже запущена в другом терминале")
    print("Готово: http://127.0.0.1:7870", flush=True)
    uvicorn.Server(uvicorn.Config(app, log_level="warning")).run(sockets=[sock])
