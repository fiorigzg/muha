"""Turn a neuron model written as equations into GeNN code, with human-readable errors."""
from __future__ import annotations

import re

import sympy as sp
from sympy.parsing.sympy_parser import parse_expr

FUNCTIONS = {"exp": sp.exp, "log": sp.log, "sqrt": sp.sqrt, "tanh": sp.tanh, "sin": sp.sin,
             "cos": sp.cos, "abs": sp.Abs, "max": sp.Max, "min": sp.Min}
RESERVED = {"I", "dt", "Isyn", "Iext", "Rate", "Silenced", "RefracTime", "SpikeCount", "t",
            "id", "batch", *FUNCTIONS}
NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
SAFE = re.compile(r"[A-Za-z0-9_+\-*/^().,<>=\s]+")
IDENTIFIER = re.compile(r"(?<![\w.])[A-Za-z_][A-Za-z0-9_]*")
ATTRIBUTE = re.compile(r"[A-Za-z_)\]]\s*\.|\.\s*[A-Za-z_]")
POWER_TOWER = re.compile(r"\*\*[^+\-/()]*\*\*|\*\*\s*\d{3,}")


class ModelError(ValueError):
    def __init__(self, field: str, message: str) -> None:
        super().__init__(message)
        self.field = field
        self.message = message


def _expression(text: str, names: set[str], field: str) -> sp.Expr:
    if not str(text).strip():
        raise ModelError(field, "Поле пустое.")
    source = str(text)
    # parse_expr evaluates Python, so only plain arithmetic over known names may reach it.
    if len(source) > 400 or not SAFE.fullmatch(source):
        raise ModelError(field, "Можно использовать только числа, имена, скобки и знаки + - * / ^ < > =.")
    if ATTRIBUTE.search(source) or POWER_TOWER.search(source.replace("^", "**")):
        raise ModelError(field, "Такое выражение не поддерживается.")
    unknown = sorted({w for w in IDENTIFIER.findall(source) if w not in names and w not in FUNCTIONS})
    if unknown:
        raise ModelError(field, f"Неизвестное имя: {', '.join(unknown)}. Добавьте его в параметры или переменные.")
    local = {**FUNCTIONS, **{name: sp.Symbol(name, real=True) for name in names}}
    try:
        value = parse_expr(str(text).replace("^", "**"), local_dict=local, evaluate=True)
    except Exception:
        raise ModelError(field, f"Не получается разобрать выражение «{text}». Проверьте скобки и знаки.") from None
    unknown = sorted(s.name for s in value.free_symbols if s.name not in names)
    if unknown:
        raise ModelError(field, f"Неизвестное имя: {', '.join(unknown)}. Добавьте его в параметры или переменные.")
    return value


def compile_model(spec: dict) -> dict:
    """Validate a spec and return generated code, LaTeX and the resolved variable lists."""
    state = [s["name"] for s in spec.get("state", [])]
    params = {p["name"]: float(p["value"]) for p in spec.get("params", [])}
    if not state:
        raise ModelError("state", "Нужна хотя бы одна переменная состояния, обычно V.")
    for name in [*state, *params]:
        if not NAME.match(name):
            raise ModelError("state", f"Имя «{name}» не подходит: только латиница, цифры и _.")
        if name in RESERVED:
            raise ModelError("state", f"Имя «{name}» занято системой, выберите другое.")
    if len({*state, *params}) != len(state) + len(params):
        raise ModelError("state", "Имена переменных и параметров повторяются.")
    names = {*state, *params, "I"}
    equations = spec.get("equations", {})
    exprs = {}
    for name in state:
        if name not in equations:
            raise ModelError(f"equations.{name}", f"Нет уравнения для {name}.")
        exprs[name] = _expression(equations[name], names, f"equations.{name}")
    threshold_text = str(spec.get("threshold") or "").strip()
    if not threshold_text:
        raise ModelError("threshold", "Пока поддерживаются только спайковые модели: нужен порог. Непрерывные появятся следующим шагом.")
    condition = _expression(threshold_text, names, "threshold")
    if not isinstance(condition, sp.core.relational.Relational):
        raise ModelError("threshold", "Порог должен быть условием, например V >= Vthresh.")
    reset = {}
    for name, text in (spec.get("reset") or {}).items():
        if name not in state:
            raise ModelError("reset", f"Сброс задан для неизвестной переменной {name}.")
        reset[name] = _expression(text, names, f"reset.{name}")
    if not reset:
        raise ModelError("reset", "Нужен сброс, иначе нейрон будет срабатывать на каждом шаге.")

    def c(expr) -> str:
        code = sp.ccode(expr)
        return re.sub(r"\bI\b", "Itot", code)

    method = spec.get("method", "euler")
    primary = state[0]
    if method == "euler":
        update = [f"const scalar d_{n} = {c(exprs[n])};" for n in state]
        update += [f"{n} += dt * d_{n};" for n in state]
    elif method == "rk4":
        lines, stages = [], []
        for stage, weight in (("k1", 0.0), ("k2", 0.5), ("k3", 0.5), ("k4", 1.0)):
            previous = stages[-1] if stages else None
            subs = {sp.Symbol(n, real=True): sp.Symbol(n + ("" if not previous else f"_{stage}"), real=True) for n in state}
            if previous:
                lines += [f"const scalar {n}_{stage} = {n} + {weight} * dt * {previous}_{n};" for n in state]
            lines += [f"const scalar {stage}_{n} = {c(exprs[n].subs(subs))};" for n in state]
            stages.append(stage)
        lines += [f"{n} += dt / 6.0 * (k1_{n} + 2.0 * k2_{n} + 2.0 * k3_{n} + k4_{n});" for n in state]
        update = lines
    else:
        raise ModelError("method", "Метод интегрирования должен быть euler или rk4.")

    hold = f"{primary} = {c(reset[primary])};" if primary in reset else ""
    sim = "\n".join([
        "const scalar Itot = I + Iext;",
        "if (Silenced > 0.5) { " + hold + " RefracTime = 0.0; }",
        "else if (RefracTime > 0.0) { RefracTime -= dt; " + hold + " }",
        "else {",
        *update,
        "if (NoiseSd > 0.0) { " + f"{primary} += NoiseSd * sqrt(dt) * gennrand_normal();" + " }",
        "I = I * SynDecay + Isyn;",
        "}",
    ])
    threshold = (f"Silenced < 0.5 && ((Rate > 0.0 && gennrand_uniform() < Rate * dt / 1000.0) || "
                 f"(RefracTime <= 0.0 && {sp.ccode(condition)}))")
    # Reset assignments use pre-reset values, so evaluate them all before writing any.
    temps = [f"const scalar r_{n} = {sp.ccode(e)};" for n, e in reset.items()]
    writes = [f"{n} = r_{n};" for n in reset]
    if spec.get("clear_synapse_on_spike"):
        writes.append("I = 0.0;")
    reset_code = " ".join([*temps, *writes, "SpikeCount += 1.0;",
                           "RefracTime = Rate > 0.0 ? 0.0 : TauRefrac;"])

    def tex(expr) -> str:
        return sp.latex(expr, mul_symbol=None)

    latex = [rf"\frac{{d{sp.latex(sp.Symbol(n))}}}{{dt}} = {tex(exprs[n])}" for n in state]
    latex.append(rf"\text{{спайк, если }}\; {tex(condition)}")
    latex.append(r"\text{затем }\; " + r",\;\; ".join(
        rf"{sp.latex(sp.Symbol(n))} \leftarrow {tex(e)}" for n, e in reset.items()))
    inits = {}
    for s in spec["state"]:
        value = _expression(s.get("init", 0), {*params}, f"state.{s['name']}.init")
        inits[s["name"]] = float(value.subs({sp.Symbol(k, real=True): v for k, v in params.items()}))
    return {"state": state, "params": params, "sim_code": sim, "threshold_code": threshold,
            "reset_code": reset_code, "latex": latex, "inits": inits, "primary": primary}
