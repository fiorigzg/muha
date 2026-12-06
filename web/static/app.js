"use strict";
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nf = new Intl.NumberFormat("ru-RU"), num = (v, d = 0) => (v == null || !isFinite(v) ? "—" : new Intl.NumberFormat("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d }).format(v));
const SEAT = (() => { try { let t = localStorage.getItem("muha-seat"); if (!t) { t = crypto.randomUUID(); localStorage.setItem("muha-seat", t); } return t; } catch { return crypto.randomUUID(); } })();
let locked = false;
const api = async (p, b) => { const r = await fetch(p, b === undefined ? { headers: { "X-Seat": SEAT } } : { method: "POST", headers: { "Content-Type": "application/json", "X-Seat": SEAT }, body: JSON.stringify(b) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail ?? `Ошибка ${r.status}`); return r.json(); };
const get = (o, p) => p.split(".").reduce((a, k) => a?.[k], o), put = (o, p, v) => { const k = p.split("."), l = k.pop(); k.reduce((a, x) => a[x], o)[l] = v; };
function toast(t) { const e = $("#toast"); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (e.hidden = true), 3500); }
function fit(c) { const d = Math.min(devicePixelRatio || 1, 2), w = Math.max(1, Math.round(c.clientWidth * d)), h = Math.max(1, Math.round(c.clientHeight * d)); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return d; }
const GROUP_DARK = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300", "#9085e9", "#e66767"], GROUP_LIGHT = GROUP_DARK;
const SIGN = { 1: ["+", "exc-t", "возбуждает"], "-1": ["−", "inh-t", "тормозит"], 0: ["?", "unk-t", "знак неизвестен"] };
const SHORT = ["мозг", "зрение", "сенсорные", "нисходящие", "восходящие", "цепочка", "моторные", "прочие"];
const STATE = { idle: "Не собрано", building: "Сборка", ready: "Готово", running: "Считается", paused: "Пауза", finished: "Завершено", error: "Ошибка" };
const TABS = [["lib", "модели"], ["set", "настройки"], ["stim", "стимулы"]];
const LABELS = { "simulation.duration_ms": "длительность", "simulation.dt_ms": "шаг", "simulation.seed": "зерно", "simulation.noise_sd": "шум", "synapses.mv_per_contact": "сила контакта", "synapses.tau_ms": "затухание", "synapses.delay_ms": "задержка", "synapses.refractory_ms": "рефрактерность", "synapses.inhibitory_gain": "торможение", "synapses.unresolved": "неизвестный медиатор", "synapses.shuffle": "перемешивание", "synapses.clear_on_spike": "сброс тока", "synapses.edits": "правки связей", stimuli: "стимулы", silence: "выключения", param_overrides: "значения нейронов", "record.frame_ms": "интервал записи", "record.watch": "запись потенциала", "record.watch_select": "запись потенциала" };
const human = (keys) => [...new Set(keys.filter((k) => !/^(name|note)$/.test(k)).map((k) => (k.startsWith("model") ? "модель" : k.startsWith("synapses.transmitters") ? "медиаторы" : LABELS[k] ?? k)))];

let meta, info, pos, group, names = { type: [], body: [] }, est, draft, tab = "lib", status = { state: "idle" }, token = -1;
let wantStart = false;
let validation = { ok: true, errors: [], resolved: [], changes: [], built: false }, runs = [], replay = null;
const frames = []; let viewAt = null, selected = null, detail = null, highlight = new Set(), voltage = [], listTab = "inputs", wide = false;
const mark = { brain: true, info: true, time: true };

/* draft and validation */
function ganttRows() { const D = Number(draft.simulation.duration_ms) || 1, row = (s, off) => { const a = Math.max(0, Math.min(100, Number(s.from_ms) / D * 100)), b = Math.max(a, Math.min(100, Number(s.to_ms) / D * 100)); return `<div class="bar"><span title="${esc(s.label)}">${esc(s.label)}</span><div class="trk"><i class="${off ? "off" : ""}" style="left:${a}%;width:${Math.max(.6, b - a)}%"></i></div></div>`; }; return draft.stimuli.map((s) => row(s)).join("") + draft.silence.map((s) => row(s, true)).join("") || '<div class="sub" style="padding:0 4px">пусто</div>'; }
let repainting = false, current = "", saveT, tree = [], openDirs = new Set(), renaming = null;
try { openDirs = new Set(JSON.parse(localStorage.getItem("muha-open") ?? "[]")); } catch {}
const q = encodeURIComponent, base = (p) => p.split("/").pop();
const payload = () => ({ ...draft, name: base(current), model_path: current });
async function saveNow() { clearTimeout(saveT); if (!current || locked) return; await api(`/api/library/model?path=${q(current)}`, draft).catch((e) => toast(e.message)); }
function save() { clearTimeout(saveT); if (locked) return; saveT = setTimeout(saveNow, 500); }
function touch() { save(); if (tab === "set") drawPsp(); const g = $("#gantt"); if (g) g.innerHTML = ganttRows(); const pd = $("#plan-d"); if (pd) pd.textContent = `${nf.format(Number(draft.simulation.duration_ms) || 0)} мс`; mark.time = true; renderBar(); clearTimeout(touch.t); touch.t = setTimeout(check, 220); }
async function check() { try { validation = await api("/api/validate", payload()); } catch { return; } renderFoot(); paintErrors(); renderTex(); paintCounts(); }
function paintCounts() { for (const k of ["stimuli", "silence"]) { const r = (validation.resolved ?? []).filter((x) => x.kind === k); $$(`[data-count^="${k}."]`).forEach((e) => { const n = r[+e.dataset.count.split(".")[1]]?.neurons; e.textContent = n == null ? "" : nf.format(n); }); } }
const errorFor = (p) => validation.errors.find((e) => e.field === p || e.field.startsWith(p + "."));
function paintErrors() { $$("[data-field]").forEach((f) => { const e = errorFor(f.dataset.field), t = $(".err-t", f), i = $(".input", f); if (t) { t.hidden = !e; t.textContent = e?.message ?? ""; } i?.classList.toggle("err", !!e); }); }
function normalise(c) { c.model_spec ??= structuredClone(meta.models.find((m) => m.id === c.model) ?? meta.models[0]); c.stimuli ??= []; c.silence ??= []; c.param_overrides ??= []; c.initial ??= []; c.synapses.edits ??= []; c.record ??= { frame_ms: 15 }; c.record.watch_select ??= { types: c.record.watch ?? [] }; return c; }

/* settings panel */
function field(path, label, o = {}) {
  const v = get(draft, path) ?? "", type = o.type ?? "number";
  const ctl = type === "select" ? `<select id="f-${path}" data-bind="${path}">${o.options.map(([a, b]) => `<option value="${esc(a)}" ${a === v ? "selected" : ""}>${esc(b)}</option>`).join("")}</select>`
    : type === "area" ? `<textarea id="f-${path}" data-bind="${path}" rows="2">${esc(v)}</textarea>`
    : `<input id="f-${path}" data-bind="${path}" type="${type}" value="${esc(v)}" step="any" ${o.code ? 'spellcheck="false"' : ""}>`;
  return `<div class="field ${o.full ? "full" : ""}" data-field="${path}"><label for="f-${path}">${label}</label><div class="input ${o.code ? "code" : ""}">${ctl}${o.unit ? `<em>${o.unit}</em>` : ""}</div>${o.hint ? `<small>${o.hint}</small>` : ""}<div class="err-t" hidden></div></div>`;
}
const toggle = (p, l, h) => `<label class="check"><input type="checkbox" data-bind="${p}" ${get(draft, p) ? "checked" : ""}><span>${l}${h ? `<br><span class="sub">${h}</span>` : ""}</span></label>`;
function selector(path) {
  const s = get(draft, path) ?? {}, chips = [...(s.types ?? []).map((v) => ["types", v, v]), ...(s.classes ?? []).map((v) => ["classes", v, v]), ...(s.subclasses ?? []).map((v) => ["subclasses", v, v]), ...(s.groups ?? []).map((v) => ["groups", v, meta.groups[v]]), ...(s.bodies ?? []).map((v) => ["bodies", v, `#${v}`])];
  return `<div class="chips">${chips.map(([k, v, l]) => `<span class="chip">${esc(l)}<button data-unchip="${path}|${k}|${esc(v)}" aria-label="Убрать">×</button></span>`).join("")}<div class="picker"><input data-picker="${path}" placeholder="Тип или bodyId" autocomplete="off"><div class="pick-list" hidden></div></div></div>`;
}
const TABVIEW = {
  exp: () => `<div class="sec"><div class="input"><input id="m-name" value="${esc(base(current))}" aria-label="Имя модели" spellcheck="false"></div>${field("note", "заметка", { type: "area", full: true })}</div>
    <div class="sec"><h2>расчёт</h2><div class="fields">${field("simulation.duration_ms", "длительность", { unit: "мс" })}${field("simulation.dt_ms", "шаг времени", { unit: "мс" })}${field("simulation.seed", "зерно случайности")}${field("simulation.noise_sd", "шум мембраны", { unit: "мВ/√мс" })}${field("record.frame_ms", "интервал записи", { unit: "мс" })}</div></div>`,
  file: () => `<div class="sec"><h2>файл настроек</h2><div class="row"><label class="btn" style="cursor:pointer">загрузить<input type="file" id="upload" accept=".yaml,.yml" hidden></label><button class="btn" id="download">скачать</button><button class="btn" id="defaults">сбросить</button></div></div>`,
  set: () => `${TABVIEW.exp()}<div class="sec part"><h2>нейрон</h2></div>${TABVIEW.model()}<div class="sec part"><h2>синапсы</h2></div>${TABVIEW.syn()}${TABVIEW.file()}`,
  model() { const s = draft.model_spec; return `<div class="sec"><div class="field"><label for="m-pick">модель</label><div class="input"><select id="m-pick">${meta.models.map((m) => `<option value="${m.id}" ${m.id === draft.model ? "selected" : ""}>${esc(m.title)}</option>`).join("")}</select></div></div><div class="sub">${esc(s.description ?? "")}</div><div class="tex" id="tex"></div><div class="err-t" id="tex-err" hidden></div></div>
    <div class="sec"><h2>уравнения <button class="btn sm" id="add-state">+</button></h2>${s.state.map((v, i) => `<div class="tile"><div class="tile-head"><span>d${esc(v.name)}/dt</span>${s.state.length > 1 ? `<button class="btn sm red" data-del-state="${i}">Удалить</button>` : ""}</div><div class="field" data-field="equations.${esc(v.name)}"><div class="input code" style="background:var(--panel)"><input data-eq="${esc(v.name)}" value="${esc(s.equations[v.name] ?? "")}" spellcheck="false"></div><div class="err-t" hidden></div></div><div class="fields">${field(`model_spec.state.${i}.name`, "Имя", { type: "text", code: true })}${field(`model_spec.state.${i}.init`, "Старт", { type: "text", code: true })}</div></div>`).join("")}<div class="sub">I это входной ток от синапсов.</div></div>
    <div class="sec"><h2>спайк</h2>${field("model_spec.threshold", "Условие", { type: "text", code: true })}${Object.keys(s.reset ?? {}).map((k) => `<div class="field"><label>После спайка ${esc(k)} =</label><div class="input code"><input data-reset="${esc(k)}" value="${esc(s.reset[k])}" spellcheck="false"></div></div>`).join("")}${s.state.filter((v) => !(v.name in (s.reset ?? {}))).map((v) => `<button class="btn sm" data-add-reset="${esc(v.name)}">+ сброс ${esc(v.name)}</button>`).join("")}${field("model_spec.method", "Метод расчёта", { type: "select", options: [["euler", "Эйлер: быстрый"], ["rk4", "Рунге-Кутта 4: точнее"]] })}</div>
    <div class="sec"><h2>параметры <button class="btn sm" id="add-param">+</button></h2><div class="fields">${s.params.map((p, i) => `<div class="field"><div class="input"><input class="pname" data-bind="model_spec.params.${i}.name" value="${esc(p.name)}" aria-label="Имя параметра" title="${esc(p.label)}" spellcheck="false"><button class="btn sm red" data-del-param="${i}" aria-label="Удалить">×</button></div><div class="input"><input id="p-${i}" data-bind="model_spec.params.${i}.value" type="number" step="any" value="${p.value}">${p.unit ? `<em>${esc(p.unit)}</em>` : ""}</div></div>`).join("")}</div></div>
    <div class="sec"><h2>исключения по нейронам <button class="btn sm" data-add="param_overrides">+</button></h2>${draft.param_overrides.map((o, i) => `<div class="tile"><div class="fields">${field(`param_overrides.${i}.param`, "Параметр", { type: "select", options: s.params.map((p) => [p.name, p.label || p.name]) })}${field(`param_overrides.${i}.value`, "Значение")}</div>${selector(`param_overrides.${i}.select`)}<button class="btn sm red" data-del="param_overrides|${i}">Удалить</button></div>`).join("")}</div>`; },
  syn() { const t = draft.synapses.transmitters, c = meta.nt_counts ?? {}, m = Math.max(1, ...meta.transmitters.map((n) => c[n] ?? 0)), col = (v) => (v > 0 ? "var(--fire)" : v < 0 ? "var(--cool)" : "var(--ink-3)"); return `<div class="sec"><h2>ответ на один контакт</h2><canvas class="cv h60" id="psp"></canvas></div><div class="sec"><div class="fields">${field("synapses.mv_per_contact", "сила контакта", { unit: "мВ" })}${field("synapses.tau_ms", "затухание", { unit: "мс" })}${field("synapses.delay_ms", "задержка", { unit: "мс" })}${field("synapses.refractory_ms", "рефрактерность", { unit: "мс" })}${field("synapses.inhibitory_gain", "усиление торможения", { unit: "×" })}${field("synapses.unresolved", "неизвестный медиатор", { type: "select", options: [["zero", "обнулить"], ["excitatory", "возбуждает"], ["inhibitory", "тормозит"], ["balanced", "случайно"]] })}</div>${toggle("synapses.clear_on_spike", "сбрасывать ток при спайке")}${toggle("synapses.shuffle", "перемешать связи (контроль)")}</div>
    <div class="sec"><h2>медиаторы <span class="sub">нейронов</span></h2>${meta.transmitters.map((n) => `<div class="ntb"><span>${n}</span><div class="b"><u style="width:${(c[n] ?? 0) / m * 100}%;background:${col(t[n])}"></u></div><div class="seg">${[[1, "+"], [0, "0"], [-1, "−"]].map(([v, l]) => `<button data-nt="${n}|${v}" class="${t[n] === v ? "on" : ""}">${l}</button>`).join("")}</div></div>`).join("")}</div>
    <div class="sec"><h2>правки связей <button class="btn sm" data-add="synapses.edits">+</button></h2>${draft.synapses.edits.map((e, i) => `<div class="tile"><span class="sub">от</span>${selector(`synapses.edits.${i}.from`)}<span class="sub">к</span>${selector(`synapses.edits.${i}.to`)}${field(`synapses.edits.${i}.factor`, "множитель", { unit: "×" })}<button class="btn sm red" data-del="synapses.edits|${i}">удалить</button></div>`).join("")}</div>`; },
  stim: () => { const D = Number(draft.simulation.duration_ms) || 1;
    return `<div class="sec"><h2>план опыта <span class="sub" id="plan-d">${nf.format(D)} мс</span></h2><div class="gantt" id="gantt">${ganttRows()}</div></div>
    <div class="sec"><h2>стимулы <button class="btn sm" data-add="stimuli">+</button></h2>${draft.stimuli.map((s, i) => item("stimuli", s, i)).join("")}</div>
    <div class="sec"><h2>выключения <button class="btn sm" data-add="silence">+</button></h2>${draft.silence.map((s, i) => item("silence", s, i)).join("")}</div>
    <div class="sec"><h2>готовые группы</h2><div class="plist2">${meta.presets.map((p, i) => `<button class="prow2" data-preset="${i}" title="${esc(p.hint)}"><span>+ ${esc(p.label)}</span><em>${nf.format(p.neurons)}</em></button>`).join("")}</div></div>`; },
  lib: () => `<div class="sec"><h2>библиотека <span class="row"><button class="btn sm" data-new-folder="">+ папка</button><button class="btn sm" data-new-model="">+ модель</button></span></h2><div class="lib lroot" data-drop="">${libRows(tree, 0)}</div></div><div class="hint">Настройки сохраняются в открытую модель сами. Перетаскивайте модели и папки мышью.</div>`,
};
function item(k, s, i) {
  const n = validation.resolved?.filter((r) => r.kind === k)[i]?.neurons;
  return `<div class="tile" data-field="${k}.${i}"><div class="tile-head"><input class="name" data-bind="${k}.${i}.label" value="${esc(s.label)}" aria-label="Название" placeholder="без названия"><span class="row"><span class="sub" data-count="${k}.${i}">${n == null ? "" : nf.format(n)}</span><button class="btn sm red" data-del="${k}|${i}" aria-label="Удалить">×</button></span></div><div class="err-t" hidden></div>${selector(`${k}.${i}.select`)}<div class="fields">${field(`${k}.${i}.from_ms`, "начало", { unit: "мс" })}${field(`${k}.${i}.to_ms`, "конец", { unit: "мс" })}${k === "stimuli" ? field(`${k}.${i}.kind`, "вид", { type: "select", options: [["poisson", "спайки"], ["current", "ток"]] }) + field(`${k}.${i}.value`, s.kind === "current" ? "ток" : "частота", { unit: s.kind === "current" ? "мВ" : "Гц" }) : ""}</div></div>`;
}
function libRows(items, depth) {
  const pad = (d) => `padding-left:${d * 12}px`, name = (n) => (renaming === n.path ? `<input class="ren" data-ren="${esc(n.path)}" value="${esc(n.name)}">` : `<span class="nm" title="${esc(n.path)}">${esc(n.name)}</span>`);
  const acts = (n, extra = "") => `<span class="acts">${extra}<button data-rename="${esc(n.path)}">имя</button><button class="red" data-del-lib="${esc(n.path)}">удалить</button></span>`;
  return items.map((n) => { const opened = openDirs.has(n.path);
    if (n.type === "folder") return `<div class="lrow folder" draggable="true" data-drag="${esc(n.path)}" data-drop="${esc(n.path)}" data-toggle="${esc(n.path)}" style="${pad(depth)}"><span class="car">${opened ? "▾" : "▸"}</span>${name(n)}<span class="meta">${n.children.length || ""}</span>${acts(n, `<button data-new-folder="${esc(n.path)}">+папка</button><button data-new-model="${esc(n.path)}">+модель</button>`)}</div>${opened ? libRows(n.children, depth + 1) : ""}`;
    const runsHtml = opened ? n.runs.map((r) => `<div class="lrow run ${replay?.id === r.id ? "on" : ""}" data-replay="${esc(r.id)}" style="${pad(depth + 2)}" title="${esc(r.notes?.[0]?.text ?? "")}"><span class="nm">${esc(r.id.split("/").pop().replace(/^\d{4}(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d).*/, "$2.$1 $3:$4:$5"))}</span><span class="meta">${nf.format(Math.round(r.simulated_ms))} мс, ${num(r.size_mb, r.size_mb < 10 ? 1 : 0)} МБ</span><span class="acts"><button class="red" data-rm="${esc(r.id)}">удалить</button></span></div>`).join("") || `<div class="sub" style="${pad(depth + 2)}">прогонов нет</div>` : "";
    return `<div class="lrow model ${n.path === current ? "cur" : ""}" draggable="true" data-drag="${esc(n.path)}" data-open-model="${esc(n.path)}" style="${pad(depth)}"><span class="car" data-toggle="${esc(n.path)}">${opened ? "▾" : "▸"}</span>${name(n)}<span class="meta">${n.runs.length || ""}</span>${acts(n)}</div>${runsHtml}`; }).join("");
}
function flatRuns(items) { return items.flatMap((n) => (n.type === "folder" ? flatRuns(n.children) : n.runs)); }
function firstModel(items) { for (const n of items) { if (n.type === "model") return n.path; const f = firstModel(n.children); if (f) return f; } return ""; }
function exists(items, path) { return items.some((n) => n.path === path || (n.type === "folder" && exists(n.children, path))); }
function keepOpen() { try { localStorage.setItem("muha-open", JSON.stringify([...openDirs])); localStorage.setItem("muha-model", current); } catch {} }
function showOpenPath() { const p = current.split("/"); for (let i = 1; i < p.length; i++) openDirs.add(p.slice(0, i).join("/")); }
function renderCrumb() { const p = current.split("/"), last = p.pop(); $("#crumb").innerHTML = `${p.length ? `<span>${esc(p.join(" / "))} / </span>` : ""}${esc(last)}`; }
async function refreshLib() { tree = await api("/api/library"); runs = flatRuns(tree); if (tab === "lib") renderSettings(); mark.info = true; }
async function openModel(path) { await saveNow(); draft = normalise(await api(`/api/library/model?path=${q(path)}`)); current = path; openDirs.add(path); showOpenPath(); keepOpen(); renderCrumb(); renderSettings(); await check(); mark.time = true; renderBar(); }
function uniqueName(parent, stem) { const kids = parent ? (function find(items) { for (const n of items) { if (n.path === parent) return n.children; if (n.type === "folder") { const f = find(n.children); if (f) return f; } } return null; })(tree) ?? [] : tree, used = new Set(kids.map((n) => n.name)); let name = stem, i = 2; while (used.has(name)) name = `${stem} ${i++}`; return (parent ? parent + "/" : "") + name; }
function repath(old, fresh) { if (current === old || current.startsWith(old + "/")) current = fresh + current.slice(old.length); if (openDirs.delete(old)) openDirs.add(fresh); if (replay?.id.startsWith(old + "/")) replay.id = fresh + replay.id.slice(old.length); keepOpen(); renderCrumb(); }
async function moveItem(from, to) { if (from === to) return; await saveNow(); try { await api(`/api/library/move?source=${q(from)}&destination=${q(to)}`, {}); repath(from, to); await check(); } catch (e) { toast(e.message); } await refreshLib(); }
async function commitRename(input) { const old = input.dataset.ren, name = input.value.trim(); renaming = null; if (name && name !== base(old)) { const parent = old.split("/").slice(0, -1).join("/"); await moveItem(old, (parent ? parent + "/" : "") + name); } else renderSettings(); }
function renderTabs() { $("#tabs").innerHTML = TABS.map(([id, l]) => `<button data-tab-id="${id}" class="${id === tab ? "on" : ""}">${l}</button>`).join("") + `<button class="x" id="expand" title="${wide ? "Свернуть настройки" : "Развернуть настройки"}" aria-label="${wide ? "Свернуть настройки" : "Развернуть настройки"}">${wide ? "«" : "»"}</button>`; $("#expand").onclick = () => { wide = !wide; $("#app").classList.toggle("wide", wide); renderTabs(); renderSettings(); setTimeout(() => { mark.brain = mark.time = mark.info = true; }, 60); }; }
function renderSettings() {
  const b = $("#s-body"), y = b.scrollTop; repainting = true; b.innerHTML = TABVIEW[tab](); repainting = false; b.scrollTop = y; paintErrors(); renderTex();
  if ($("#m-pick")) $("#m-pick").onchange = (e) => { const m = meta.models.find((x) => x.id === e.target.value); draft.model = m.id; draft.model_spec = structuredClone(m); draft.param_overrides = []; touch(); renderSettings(); };
  if ($("#add-state")) { const s = draft.model_spec; $("#add-state").onclick = () => { const n = `x${s.state.length}`; s.state.push({ name: n, init: 0, unit: "", label: "" }); s.equations[n] = `-${n}`; touch(); renderSettings(); }; $("#add-param").onclick = () => { s.params.push({ name: `p${s.params.length}`, value: 1, unit: "", label: "" }); touch(); renderSettings(); }; }
  if ($("#m-name")) $("#m-name").onchange = (e) => { const name = e.target.value.trim(), parent = current.split("/").slice(0, -1).join("/"); if (name) moveItem(current, (parent ? parent + "/" : "") + name); else e.target.value = base(current); };
  if ($("#upload")) { $("#upload").onchange = async (e) => { const f = new FormData(); f.append("file", e.target.files[0]); const r = await fetch("/api/experiment/parse", { method: "POST", body: f }); if (!r.ok) { toast((await r.json()).detail); return; } draft = normalise(await r.json()); e.target.value = ""; touch(); renderSettings(); toast("Файл загружен"); };
    $("#download").onclick = async () => { const r = await fetch("/api/experiment/yaml", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) }); const a = document.createElement("a"); a.href = URL.createObjectURL(await r.blob()); a.download = `${base(current) || "model"}.yaml`; a.click(); };
    $("#defaults").onclick = () => { draft = normalise(structuredClone(meta.default)); touch(); renderSettings(); }; }
  if (tab === "set") drawPsp(); const ren = $("input.ren"); if (ren) { ren.focus(); ren.select(); }
}
function stale() { return !validation.built || human(validation.changes ?? []).length > 0 || ["idle", "error"].includes(status.state); }
function renderFoot() {
  const v = validation, err = v.errors[0], s = status.state, busy = s === "building" || wantStart, label = locked ? "управляет другой компьютер" : busy ? esc(status.message || "сборка") : s === "running" ? "считаю" : s === "paused" ? "пауза" : "запустить";
  $("#s-foot").innerHTML = `${err ? `<div class="msg bad">${esc(err.message)}</div>` : s === "error" ? `<div class="msg bad">${esc(status.error)}</div>` : v.size_mb ? `<div class="msg">запись на диск: ${v.size_mb < 1024 ? `${num(v.size_mb)} МБ` : `${num(v.size_mb / 1024, 1)} ГБ`}</div>` : ""}<button class="btn go big" data-go ${v.ok && !busy && !locked && !["running", "paused"].includes(s) ? "" : "disabled"}>${label}</button>`;
}
async function go() {
  goLive(); clearTimeout(touch.t); await saveNow(); await check(); if (!validation.ok) return; if (stale()) { const r = await api("/api/build", payload()); if (!r.ok) { validation = { ...validation, ...r }; renderFoot(); paintErrors(); return; } wantStart = true; renderFoot(); return; }
  if (status.state === "ready") await api("/api/command/start", {}); else { wantStart = true; renderFoot(); await api("/api/command/restart", {}); }
}
function renderBar() {
  if (document.activeElement?.id === "t-go") return;
  const s = status.state, a = [], f = frames[cur()], t = f ? f.t : 0, D = replay ? frames[frames.length - 1]?.t : (frames.length ? status.duration_ms : draft.simulation.duration_ms);
  if (s === "running") a.push(`<button class="btn" data-cmd="pause">пауза</button>`, `<button class="btn" data-cmd="stop">стоп</button>`);
  if (s === "paused") a.push(`<button class="btn" data-cmd="start">дальше</button>`, `<button class="btn" data-cmd="step">шаг</button>`, `<button class="btn" data-cmd="stop">стоп</button>`);
  const by = f?.byGroup ?? new Int32Array(8), state = replay ? "сохранённый прогон" : s === "running" ? `${num(status.speed, 2)}× реального` : { finished: "завершён", building: "сборка", paused: "пауза", ready: "готов", idle: "не запускали", error: "ошибка" }[s] ?? s;
  const watching = status.seat?.watching ?? 0, bar = $("#t-bar");
  // The bar is rebuilt only when its structure changes: rebuilding on every websocket tick would
  // swap the buttons out between mousedown and mouseup, and the click would be lost.
  const key = [locked, watching, a.join(""), hidden.join("")].join("|");
  if (bar._key !== key) {
    bar._key = key;
    bar.innerHTML = `<span class="time"><input id="t-go" inputmode="numeric" spellcheck="false" title="Введите время в мс и нажмите Enter"> / <span id="t-dur"></span> мс</span><span class="state" id="t-state"></span>${locked ? `<span class="seat">управляет другой компьютер</span><button class="btn" data-take>забрать управление</button>` : watching ? `<span class="state">${watching === 1 ? "смотрит ещё 1" : `смотрят ещё ${watching}`}</span>` : ""}${a.join("")}<span class="spacer"></span>${info.groups.map((n, g) => `<button class="tag ${hidden[g] ? "off" : ""}" data-g="${g}" style="--c:${GROUP_DARK[g]}" title="Скрыть или показать на карте">${SHORT[g]} <i></i></button>`).join("")}`;
    const tg = $("#t-go"); tg.onblur = () => renderBar();
    tg.onkeydown = (e) => { if (e.key === "Escape") { tg.blur(); return; } if (e.key !== "Enter") return; e.preventDefault(); const v = Number(tg.value.replace(/[^\d.]/g, "")); tg.blur(); if (!frames.length || !Number.isFinite(v)) return; if (v >= frames[frames.length - 1].t) { viewAt = null; showAt(frames.length - 1); renderBar(); caption(); mark.time = mark.info = true; return; } let i = frames.findIndex((f) => f.t >= v); if (i > 0 && v - frames[i - 1].t < frames[i].t - v) i--; if (status.state === "running") api("/api/command/pause", {}); seek(i); };
  }
  $("#t-go").value = nf.format(Math.round(Math.min(t, D || t))); $("#t-dur").textContent = nf.format(Math.round(D || 0)); $("#t-state").textContent = state;
  $$("#t-bar .tag i").forEach((el, g) => (el.textContent = nf.format(by[g])));
}
function drawPsp() { const c = $("#psp"); if (!c) return; const y = [], x = [], ts = Number(draft.synapses.tau_ms) || 5, tm = Number(draft.model_spec.params.find((p) => p.name === "tau_m")?.value) || 20, w = Number(draft.synapses.mv_per_contact) || 0; let v = 0, g = w; for (let t = 0; t <= 100; t += .5) { x.push(t); y.push(v); v += .5 * (g - v) / tm; g *= Math.exp(-.5 / ts); } line(c, [{ color: "#e8934a", x, y }], { zero: true, left: 34, dec: 2 }); }
function renderTex() { const el = $("#tex"); if (!el) return; clearTimeout(renderTex.t); renderTex.t = setTimeout(async () => { const r = await api("/api/model/check", draft.model_spec), e = $("#tex-err"); if (!$("#tex")) return; e.hidden = r.ok; if (r.ok) el.innerHTML = r.latex.map((t) => katex.renderToString(t, { displayMode: true, throwOnError: false })).join(""); else e.textContent = r.message; }, 160); }

/* events */
document.addEventListener("input", (e) => {
  const d = e.target.dataset ?? {};
  if (d.bind) { const el = e.target; let v = el.type === "checkbox" ? el.checked : el.value; if (el.type === "number") { if (v === "") return; v = Number(v); } put(draft, d.bind, v); touch(); }
  if (d.eq) { draft.model_spec.equations[d.eq] = e.target.value; touch(); } if (d.reset) { draft.model_spec.reset[d.reset] = e.target.value; touch(); }
  if (d.picker) { clearTimeout(pickT); const q = e.target.value.trim(), list = e.target.nextElementSibling; if (!q) { list.hidden = true; return; } pickT = setTimeout(async () => { const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`); list.hidden = false; list.innerHTML = results.map((r) => `<button data-pick="${d.picker}|${r.body ? "bodies" : "types"}|${esc(r.body ?? r.type)}"><span>${esc(r.type)}${r.body ? ` <em>#${r.body}</em>` : ""}</span><small>${r.body ? "" : nf.format(r.count)}</small></button>`).join("") || '<div class="empty" style="padding:8px">Ничего нет</div>'; }, 130); }
});
let pickT;
document.addEventListener("change", (e) => {
  const b = e.target.dataset?.bind;
  if (!b) return; const m = /^model_spec\.state\.\d+\.name$/.test(b);
  if (m) { const s = draft.model_spec, nm = s.state.map((v) => v.name); for (const k of Object.keys(s.equations)) if (!nm.includes(k)) { const fresh = nm.find((n) => !(n in s.equations)); if (fresh) { s.equations[fresh] = s.equations[k]; if (k in (s.reset ?? {})) { s.reset[fresh] = s.reset[k]; delete s.reset[k]; } delete s.equations[k]; } } touch(); renderSettings(); }
  if (/\.kind$/.test(b)) renderSettings();
});
document.addEventListener("keydown", (e) => { if (e.target.dataset?.ren !== undefined) { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") { renaming = null; renderSettings(); } } });
document.addEventListener("focusout", (e) => { if (e.target.dataset?.ren !== undefined && renaming && !repainting) commitRename(e.target); });
document.addEventListener("dragstart", (e) => { const r = e.target.closest?.("[data-drag]"); if (r) e.dataTransfer.setData("text/plain", r.dataset.drag); });
document.addEventListener("dragover", (e) => { const r = e.target.closest?.("[data-drop]"); if (r) { e.preventDefault(); $$(".drop").forEach((x) => x.classList.remove("drop")); r.classList.add("drop"); } });
document.addEventListener("dragend", () => $$(".drop").forEach((x) => x.classList.remove("drop")));
document.addEventListener("drop", (e) => { const r = e.target.closest?.("[data-drop]"), from = e.dataTransfer.getData("text/plain"); $$(".drop").forEach((x) => x.classList.remove("drop")); if (!r || !from) return; e.preventDefault(); const folder = r.dataset.drop; if (folder) openDirs.add(folder); moveItem(from, (folder ? folder + "/" : "") + base(from)); });
document.addEventListener("click", async (e) => {
  const t = (n) => e.target.closest(`[${n}]`); let x;
  if (!e.target.closest(".picker")) $$(".pick-list").forEach((l) => (l.hidden = true));
  if (!e.target.closest(".search")) $("#results").hidden = true;
  if ((x = t("data-new-folder")) !== null && x) { e.stopPropagation(); const p = x.dataset.newFolder, path = uniqueName(p, "Новая папка"); if (p) openDirs.add(p); try { await api(`/api/library/folder?path=${q(path)}`, {}); renaming = path; await refreshLib(); keepOpen(); } catch (err) { toast(err.message); } return; }
  if ((x = t("data-new-model"))) { const p = x.dataset.newModel, path = uniqueName(p, "Новая модель"); if (p) openDirs.add(p); await saveNow(); await api(`/api/library/model?path=${q(path)}`, draft); await refreshLib(); await openModel(path); renaming = path; renderSettings(); return; }
  if ((x = t("data-rename"))) { renaming = x.dataset.rename; renderSettings(); return; }
  if ((x = t("data-del-lib"))) { if (x.dataset.sure) { const p = x.dataset.delLib; const r = await fetch(`/api/library?path=${q(p)}`, { method: "DELETE" }); if (!r.ok) { toast((await r.json()).detail); return; } await refreshLib(); if (!exists(tree, current)) { current = ""; const f = firstModel(tree); if (f) await openModel(f); else await ensureModel(); } } else { x.dataset.sure = 1; x.textContent = "точно?"; setTimeout(() => { if (x.isConnected) { delete x.dataset.sure; x.textContent = "удалить"; } }, 3000); } return; }
  if (e.target.closest("input.ren")) return;
  if ((x = t("data-rm")) || (x = t("data-reuse"))) { /* handled below, must not open the run */ }
  else if ((x = t("data-toggle")) && (e.target.closest(".car") || !t("data-open-model"))) { const p = x.dataset.toggle; openDirs.has(p) ? openDirs.delete(p) : openDirs.add(p); keepOpen(); renderSettings(); return; }
  else if ((x = t("data-open-model"))) { if (x.dataset.openModel !== current) await openModel(x.dataset.openModel); return; }
  if ((x = t("data-tab-id"))) { tab = x.dataset.tabId; renderTabs(); $("#s-body").scrollTop = 0; renderSettings(); }
  if (t("data-take")) { await api("/api/seat/take", {}).catch((e) => toast(e.message)); return; }
  if ((x = t("data-cmd"))) { if (["start", "restart"].includes(x.dataset.cmd)) { goLive(); } await api(`/api/command/${x.dataset.cmd}`, {}); }
  if (t("data-go")) go();
  if ((x = t("data-qstim"))) { const p = meta.presets[+x.dataset.qstim], o = draft.stimuli[0]; draft.stimuli = [{ label: p.label, select: structuredClone(p.select), kind: "poisson", value: o?.value ?? 100, from_ms: o?.from_ms ?? 150, to_ms: o?.to_ms ?? 495 }]; touch(); renderSettings(); }
  if ((x = t("data-qmodel"))) { const m = meta.models.find((y) => y.id === x.dataset.qmodel); draft.model = m.id; draft.model_spec = structuredClone(m); draft.param_overrides = []; touch(); renderSettings(); }
  if ((x = t("data-pick"))) { const [p, k, v] = x.dataset.pick.split("|"), s = get(draft, p); (s[k] ??= []); if (!s[k].some((y) => String(y) === v)) s[k].push(k === "bodies" ? Number(v) : v); touch(); renderSettings(); }
  if ((x = t("data-unchip"))) { const [p, k, v] = x.dataset.unchip.split("|"), s = get(draft, p); s[k] = s[k].filter((y) => String(y) !== v); touch(); renderSettings(); }
  if ((x = t("data-add"))) { const k = x.dataset.add, d = draft.simulation.duration_ms, l = get(draft, k); if (k === "stimuli") l.push({ label: "Новый стимул", select: {}, kind: "poisson", value: 100, from_ms: 100, to_ms: Math.min(d, 400) }); if (k === "silence") l.push({ label: "Выключение", select: {}, from_ms: 0, to_ms: d }); if (k === "synapses.edits") l.push({ from: {}, to: {}, factor: 0 }); if (k === "param_overrides") l.push({ param: draft.model_spec.params[0].name, value: draft.model_spec.params[0].value, select: {} }); touch(); renderSettings(); }
  if ((x = t("data-del"))) { const [k, i] = x.dataset.del.split("|"); get(draft, k).splice(+i, 1); touch(); renderSettings(); }
  if ((x = t("data-nt"))) { const [n, v] = x.dataset.nt.split("|"); draft.synapses.transmitters[n] = +v; touch(); renderSettings(); }
  if ((x = t("data-preset"))) { const p = meta.presets[+x.dataset.preset]; draft.stimuli.push({ label: p.label, select: structuredClone(p.select), kind: "poisson", value: 100, from_ms: 100, to_ms: Math.min(draft.simulation.duration_ms, 400) }); touch(); renderSettings(); }
  if ((x = t("data-del-param"))) { draft.model_spec.params.splice(+x.dataset.delParam, 1); touch(); renderSettings(); }
  if ((x = t("data-add-reset"))) { draft.model_spec.reset[x.dataset.addReset] = x.dataset.addReset; touch(); renderSettings(); }
  if ((x = t("data-del-state"))) { const s = draft.model_spec, v = s.state.splice(+x.dataset.delState, 1)[0]; delete s.equations[v.name]; delete s.reset[v.name]; touch(); renderSettings(); }
  if ((x = t("data-stim"))) fromNeuron(x.dataset.stim, "stimuli"); if ((x = t("data-sil"))) fromNeuron(x.dataset.sil, "silence");
  if ((x = t("data-g"))) { const k = +x.dataset.g; hidden[k] = hidden[k] ? 0 : 1; renderBar(); mark.brain = mark.time = true; } if ((x = t("data-sel"))) select(+x.dataset.sel); if (t("data-close")) select(null);
  if ((x = t("data-list"))) { listTab = x.dataset.list; mark.info = true; }
  if ((x = t("data-reuse"))) { draft = normalise(await api(`/api/run/experiment?id=${q(x.dataset.reuse)}`)); touch(); renderSettings(); toast("Настройки прогона загружены в открытую модель"); return; }
  if ((x = t("data-rm"))) { if (x.dataset.sure) { await fetch(`/api/run?id=${q(x.dataset.rm)}`, { method: "DELETE" }); await refreshLib(); } else { x.dataset.sure = 1; x.textContent = "точно?"; setTimeout(() => { if (x.isConnected) { delete x.dataset.sure; x.textContent = "удалить"; } }, 3000); } return; }
  if ((x = t("data-replay")) && !e.target.closest("a")) openRun(x.dataset.replay);
});
function fromNeuron(scope, kind) { const d = detail, all = scope === "type" && d.type, sel = all ? { types: [d.type] } : { bodies: [d.body] }, label = all ? d.type : `${d.type ?? "нейрон"} #${d.body}`, D = draft.simulation.duration_ms; if (draft[kind].some((s) => JSON.stringify(s.select) === JSON.stringify(sel))) { toast("Уже добавлено"); tab = "stim"; renderTabs(); renderSettings(); return; } draft[kind].push(kind === "stimuli" ? { label, select: sel, kind: "poisson", value: 100, from_ms: 100, to_ms: Math.min(D, 400) } : { label, select: sel, from_ms: 0, to_ms: D }); touch(); tab = "stim"; renderTabs(); renderSettings(); toast("Добавлено. Нажмите «Собрать»"); }
function goLive() { if (replay) { replay = null; frames.length = 0; token = -1; } viewAt = null; }

/* stream */
function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?seat_token=${SEAT}`); ws.binaryType = "arraybuffer"; connect.ws = ws;
  ws.onopen = () => { if (!replay) { frames.length = 0; viewAt = null; act.fill(0); mark.brain = mark.time = mark.info = true; } token = -1; };
  ws.onclose = () => setTimeout(connect, 1200);
  ws.onmessage = ({ data }) => { if (typeof data === "string") onStatus(JSON.parse(data)); else if (!replay) pushFrame(decode(data)); };
}
function decode(b, o = 0, l = b.byteLength) { const d = new DataView(b, o, l), n = d.getUint32(8, true), idx = new Uint32Array(b.slice(o + 20, o + 20 + n * 4)), cnt = new Uint8Array(b.slice(o + 20 + n * 4, o + 20 + n * 5)), byGroup = new Int32Array(8); for (let k = 0; k < n; k++) byGroup[group[idx[k]]]++; return { t: d.getFloat32(4, true), idx, cnt, v: d.getFloat32(12, true), watch: d.getInt32(16, true), byGroup }; }
function pushFrame(f) { frames.push(f); if (viewAt === null) { loadFrame(f); mark.brain = true; } mark.time = mark.info = true; }
function onStatus(s) {
  const before = status.state;
  if (s.run_token !== token) { token = s.run_token; if (!replay) { frames.length = 0; voltage = []; vKey = ""; act.fill(0); viewAt = null; mark.brain = mark.time = true; } }
  status = s; const lock = !!s.seat && !s.seat.mine; if (lock !== locked) { locked = lock; $("#app").classList.toggle("locked", locked); renderFoot(); if (!locked) toast("Управление у вас"); }
  if (s.state !== before) { if (s.state === "finished") refreshLib(); check(); mark.info = true; if (s.state === "error") { wantStart = false; toast(s.error); } if (s.state === "ready" && wantStart) { wantStart = false; api("/api/command/start", {}); } renderFoot(); }
  if (s.state === "building") renderFoot(); renderBar(); caption();
}
async function openRun(id) { const [summary, buf] = await Promise.all([api(`/api/run?id=${q(id)}`), fetch(`/api/run/frames?id=${q(id)}`).then((r) => r.arrayBuffer())]); replay = { id, summary }; voltage = []; vKey = ""; frames.length = 0; let o = 0; const v = new DataView(buf); while (o < buf.byteLength) { const n = v.getUint32(o, true); frames.push(decode(buf, o + 4, n)); o += 4 + n; } viewAt = frames.reduce((m, f, i) => (f.idx.length > frames[m].idx.length ? i : m), 0); showAt(viewAt); renderBar(); if (tab === "lib") renderSettings(); mark.info = mark.time = true; }

/* brain */
const canvas = $("#brain"), overlay = $("#overlay"), octx = overlay.getContext("2d"), gl = canvas.getContext("webgl", { antialias: false, alpha: false, preserveDrawingBuffer: true });
const VS = `attribute vec3 aPos; attribute float aGroup; attribute float aAct; attribute float aMark; uniform mat3 uRot; uniform vec2 uScale; uniform vec2 uPan; uniform float uPx; uniform float uDim; uniform float uHidden[8]; uniform vec3 uPal[8]; uniform float uGroups; varying vec3 vColor; varying float vAlpha;
vec3 fire(float x){ vec3 a=vec3(.85,.22,.06), b=vec3(1.,.55,.16), c=vec3(1.,.9,.62); return x<.5?mix(a,b,x*2.):mix(b,c,(x-.5)*2.); }
void main(){ vec3 p=uRot*aPos; gl_Position=vec4((p.xy+uPan)*uScale,p.z*.4,1.); int gi=int(aGroup+.5); float hidden=0.; vec3 base=vec3(.5); for(int i=0;i<8;i++){ if(i==gi){hidden=uHidden[i]; base=uPal[i];} }
 float depth=.72+.28*clamp(p.z+.5,0.,1.); vec3 calm=mix(vec3(.52,.58,.68),base,uGroups)*depth; float a=clamp(aAct,0.,1.); float on=step(.02,a); float m=step(.5,aMark);
 vColor=mix(calm,fire(a),on); vAlpha=mix(.15*uDim,.55*(.35+.65*a),on); float size=uPx*mix(1.4,2.+4.*a,on);
 if(m>.5){ vColor=aMark>2.5?vec3(1.):(aMark>1.5?vec3(.43,.7,.91):vec3(1.,.55,.24)); if(aMark<.99)vColor=vec3(1.); vAlpha=1.; size=uPx*(aMark>2.5?10.:4.5); } if(hidden>.5&&m<.5){vAlpha=0.;size=0.;} gl_PointSize=size; }`;
const FS = `precision mediump float; varying vec3 vColor; varying float vAlpha; void main(){ vec2 d=gl_PointCoord-.5; float r=dot(d,d); if(r>.25)discard; gl_FragColor=vec4(vColor,vAlpha*exp(-r*11.)); }`;
const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog); gl.useProgram(prog);
const U = (n) => gl.getUniformLocation(prog, n), bufs = {}; function attr(n, d, s, dyn) { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, dyn ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW); const l = gl.getAttribLocation(prog, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, gl.FLOAT, false, 0, 0); bufs[n] = b; }
let act, marks; const hidden = new Float32Array(8), view = { yaw: 0, pitch: Math.PI / 2, zoom: .92, panX: 0, panY: .02 };
const rot = () => { const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch); return [cy, 0, sy, sy * sp, cp, -cy * sp, -sy * cp, sp, cy * cp]; };
const scl = () => { const a = canvas.width / canvas.height; return a > 1 ? [view.zoom / a, view.zoom] : [view.zoom, view.zoom * a]; };
const proj = (i, R, S) => { const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]; return [(((R[0] * x + R[1] * y + R[2] * z + view.panX) * S[0]) * .5 + .5) * overlay.clientWidth, (.5 - ((R[3] * x + R[4] * y + R[5] * z + view.panY) * S[1]) * .5) * overlay.clientHeight]; };
function drawBrain() {
  if (!pos) return; const d = fit(canvas); fit(overlay); gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(.075, .075, .075, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  const R = rot(), S = scl(); gl.uniformMatrix3fv(U("uRot"), false, new Float32Array([R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]])); gl.uniform2f(U("uScale"), S[0], S[1]); gl.uniform2f(U("uPan"), view.panX, view.panY); gl.uniform1f(U("uPx"), d * 1.25 * Math.sqrt(Math.max(view.zoom, .4))); gl.uniform1f(U("uDim"), selected === null ? 1 : .45); gl.uniform1fv(U("uHidden[0]"), hidden); gl.uniform1f(U("uGroups"), 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufs.aAct); gl.bufferSubData(gl.ARRAY_BUFFER, 0, act); gl.bindBuffer(gl.ARRAY_BUFFER, bufs.aMark); gl.bufferSubData(gl.ARRAY_BUFFER, 0, marks); gl.drawArrays(gl.POINTS, 0, info.n);
  octx.setTransform(d, 0, 0, d, 0, 0); octx.clearRect(0, 0, overlay.clientWidth, overlay.clientHeight); if (!detail) return; const a = proj(detail.idx, R, S), col = { 1: "255,139,61", "-1": "109,179,232", 0: "115,120,131" };
  for (const [rows, dash] of [[detail.inputs, true], [detail.outputs, false]]) { octx.setLineDash(dash ? [4, 3] : []); for (const p of rows.slice(0, 40)) { const q = proj(p.idx, R, S); octx.strokeStyle = `rgba(${col[p.sign]},${act[p.idx] > .02 ? .95 : .4})`; octx.lineWidth = Math.min(3, .5 + Math.log10(p.contacts + 1) * .9); octx.beginPath(); octx.moveTo(a[0], a[1]); octx.lineTo(q[0], q[1]); octx.stroke(); } } octx.setLineDash([]);
}
function caption() { const c = $("#caption"), f = frames[cur()]; c.innerHTML = detail ? `<b>${esc(detail.type ?? "нейрон")}</b> сплошная: выходы, пунктир: входы` : f ? `<b>${nf.format(f.idx.length)}</b> нейронов сработало` : `<b>${nf.format(info.n)}</b> нейронов`; }
function pick(cx, cy) { const b = overlay.getBoundingClientRect(), mx = cx - b.left, my = cy - b.top, R = rot(), S = scl(); let best = -1, bd = 100; for (let i = 0; i < info.n; i++) { if (hidden[group[i]]) continue; const q = proj(i, R, S), dx = q[0] - mx, dy = q[1] - my, d = (dx * dx + dy * dy) * (act[i] > .02 ? .5 : 1); if (d < bd) { bd = d; best = i; } } return best; }
function loadFrame(f) { for (let i = 0; i < info.n; i++) act[i] *= .72; for (let k = 0; k < f.idx.length; k++) act[f.idx[k]] = Math.min(1, act[f.idx[k]] + .45 + f.cnt[k] * .14); }
function showAt(at) { act.fill(0); for (let k = Math.max(0, at - 6); k <= at; k++) loadFrame(frames[k]); mark.brain = true; }
const cur = () => (viewAt === null ? frames.length - 1 : viewAt);
function countAt(f, n) { let lo = 0, hi = f.idx.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1, v = f.idx[m]; if (v === n) return f.cnt[m]; if (v < n) lo = m + 1; else hi = m - 1; } return 0; }
const frameS = () => (frames.length > 1 ? (frames[1].t - frames[0].t) / 1000 : .015);
const winFrames = () => Math.max(1, Math.round(.3 / frameS()));
function rateAt(n, at, w = winFrames()) { let s = 0, c = 0; for (let k = Math.max(0, at - w + 1); k <= at; k++) { s += countAt(frames[k], n); c++; } return c ? s / (c * frameS()) : 0; }
function setMarks() { marks.fill(0); for (const i of highlight) marks[i] = .75; if (detail) { for (const p of detail.inputs) marks[p.idx] = 2; for (const p of detail.outputs) marks[p.idx] = 1; marks[detail.idx] = 3; } $("#edge-key").hidden = !detail; mark.brain = true; }
async function select(i) { selected = i; voltage = []; vKey = ""; vDone = ""; vAt = 0; $("#info")._for = null; if (i === null) { detail = null; setMarks(); mark.info = true; return; } const d = await api(`/api/neuron/${i}`); if (selected !== i) return; detail = d; setMarks(); mark.info = true; }
let drag = null, tipT = 0;
canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, m: 0, pan: e.ctrlKey || e.shiftKey }; canvas.setPointerCapture(e.pointerId); canvas.classList.add("drag"); });
canvas.addEventListener("pointermove", (e) => { if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; drag.m += Math.abs(dx) + Math.abs(dy); if (drag.pan) { const S = scl(); view.panX += dx * 2 / canvas.clientWidth / S[0]; view.panY -= dy * 2 / canvas.clientHeight / S[1]; } else { view.yaw += dx * .008; view.pitch += dy * .008; } mark.brain = true; return; } const n = performance.now(); if (n - tipT < 50) return; tipT = n; const i = pick(e.clientX, e.clientY), t = $("#brain-tip"); t.hidden = i < 0; if (i < 0) return; const b = canvas.getBoundingClientRect(); t.textContent = `${names.type[i] ?? "без типа"} · ${names.body[i]}`; t.style.left = `${Math.min(e.clientX - b.left + 12, b.width - 170)}px`; t.style.top = `${e.clientY - b.top + 12}px`; });
canvas.addEventListener("pointerleave", () => ($("#brain-tip").hidden = true));
canvas.addEventListener("pointerup", (e) => { const c = drag && drag.m < 5; drag = null; canvas.classList.remove("drag"); if (c) { const i = pick(e.clientX, e.clientY); if (i >= 0) select(i); } });
canvas.addEventListener("wheel", (e) => { e.preventDefault(); const b = canvas.getBoundingClientRect(), fx = (e.clientX - b.left) / b.width, fy = (e.clientY - b.top) / b.height, S0 = scl(); const wx = (fx - .5) * 2 / S0[0] - view.panX, wy = (.5 - fy) * 2 / S0[1] - view.panY; view.zoom = Math.min(30, Math.max(.4, view.zoom * Math.exp(-e.deltaY * .0012))); const S1 = scl(); view.panX = (fx - .5) * 2 / S1[0] - wx; view.panY = (.5 - fy) * 2 / S1[1] - wy; mark.brain = true; }, { passive: false });

/* timeline */
const tl = $("#chart");
function tlGeom() { const n = frames.length, D = (replay ? frames[n - 1]?.t : n ? status.duration_ms : Number(draft.simulation.duration_ms)) || 1000, W = tl.clientWidth, H = tl.clientHeight, L = 58, R = 4, T = 3, B = 13; return { n, D, W, H, L, R, T, B, X: (t) => L + (t / D) * (W - L - R) }; }
function drawTimeline() {
  const d = fit(tl), x = tl.getContext("2d"); x.setTransform(d, 0, 0, d, 0, 0); const { n, D, W, H, L, R, T, B, X } = tlGeom(); x.clearRect(0, 0, W, H);
  const peak = frames.reduce((m, f) => Math.max(m, f.idx.length), 0), p = peak ? 10 ** Math.floor(Math.log10(peak)) : 100, top = peak ? p * Math.ceil(peak / p) : 1000, Y = (v) => H - B - (v / top) * (H - T - B);
  x.font = "11px 'IBM Plex Mono'"; const stim = replay?.summary.stimuli ?? (n ? status.stimuli ?? [] : draft.stimuli);
  for (const s of stim) { x.fillStyle = stim.length > 2 ? "rgba(255,255,255,.025)" : "rgba(255,255,255,.05)"; x.fillRect(X(s.from_ms), 0, X(Math.min(s.to_ms, D)) - X(s.from_ms), H - B); if (stim.length <= 2) { x.fillStyle = "#6e6e6b"; x.textAlign = "left"; x.textBaseline = "top"; x.fillText(s.label, X(s.from_ms) + 3, 1); } }
  x.textBaseline = "middle"; x.textAlign = "right"; x.fillStyle = "#6e6e6b"; for (const v of [0, top / 2, top]) { x.fillText(nf.format(v), L - 5, Math.max(6, Y(v))); x.strokeStyle = "#2a2a2a"; x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(W - R, Y(v)); x.stroke(); }
  const step = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].find((v) => D / v <= 10) ?? 20000; x.textBaseline = "alphabetic"; for (let t = 0; t <= D; t += step) { x.textAlign = X(t) > W - 24 ? "right" : t ? "center" : "left"; x.fillText(nf.format(t), X(t), H - 1); }
  if (n) { const base = new Float32Array(n); for (let g = 7; g >= 0; g--) { if (hidden[g]) continue; x.beginPath(); frames.forEach((f, i) => { const v = base[i] + f.byGroup[g]; i ? x.lineTo(X(f.t), Y(v)) : x.moveTo(X(f.t), Y(v)); }); for (let i = n - 1; i >= 0; i--) x.lineTo(X(frames[i].t), Y(base[i])); x.closePath(); x.fillStyle = GROUP_DARK[g]; x.fill(); frames.forEach((f, i) => (base[i] += f.byGroup[g])); } const f = frames[cur()]; x.strokeStyle = "#d9d9d6"; x.lineWidth = 1; x.beginPath(); x.moveTo(X(f.t), 0); x.lineTo(X(f.t), H - B); x.stroke(); }
}
const tlAt = (e) => { if (!frames.length) return null; const g = tlGeom(), b = tl.getBoundingClientRect(), t = (e.clientX - b.left - g.L) / (g.W - g.L - g.R) * g.D; let lo = 0, hi = frames.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (frames[m].t < t) lo = m + 1; else hi = m; } return lo; };
function seek(i) { viewAt = i; showAt(i); renderBar(); caption(); mark.time = mark.info = true; }
tl.onpointerdown = (e) => { const i = tlAt(e); if (i === null) return; tl.setPointerCapture(e.pointerId); tl._d = true; if (status.state === "running") api("/api/command/pause", {}); seek(i); };
tl.onpointerup = () => (tl._d = false);
tl.onpointermove = (e) => { const i = tlAt(e), t = $("#chart-tip"); if (i === null) return; if (tl._d) seek(i); const f = frames[i], b = tl.getBoundingClientRect(); t.hidden = false; t.textContent = `${nf.format(Math.round(f.t))} мс: ${nf.format(f.idx.length)} нейронов`; t.style.left = `${Math.min(e.clientX - b.left + 12, b.width - 190)}px`; t.style.top = "4px"; };
tl.onpointerleave = () => ($("#chart-tip").hidden = true);

/* info */
function line(c, series, o = {}) {
  const d = fit(c), x = c.getContext("2d"); x.setTransform(d, 0, 0, d, 0, 0); const W = c.clientWidth, H = c.clientHeight; x.clearRect(0, 0, W, H); const L = o.left ?? 30, R = 4, T = 5, B = 15, all = series.flatMap((s) => s.y.filter(Number.isFinite));
  if (all.length < 2) { x.fillStyle = "#6e6e6b"; x.font = "11px 'IBM Plex Mono'"; x.textAlign = "center"; x.fillText(o.empty ?? "Нет данных", W / 2, H / 2); return; }
  let lo = o.zero ? 0 : Math.min(...all), hi = Math.max(...all, lo + (o.zero && !o.dec ? 1 : 1e-6)); if (!o.zero) { const p = (hi - lo) * .1 || 1; lo -= p; hi += p; } const xs = series.flatMap((s) => [s.x[0], s.x[s.x.length - 1]]), x0 = Math.min(...xs), x1 = Math.max(...xs), X = (v) => L + (v - x0) / (x1 - x0 || 1) * (W - L - R), Y = (v) => H - B - (v - lo) / (hi - lo) * (H - T - B);
  x.font = "11px 'IBM Plex Mono'"; x.textBaseline = "middle"; x.textAlign = "right"; for (const v of [lo, hi]) { x.strokeStyle = "#2a2a2a"; x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(W - R, Y(v)); x.stroke(); x.fillStyle = "#6e6e6b"; x.fillText(o.dec ? num(v, o.dec) : nf.format(Math.round(v)), L - 5, Y(v)); }
  x.textBaseline = "alphabetic"; x.textAlign = "left"; x.fillText(`${nf.format(Math.round(x0))} мс`, L, H - 2); x.textAlign = "right"; x.fillText(`${nf.format(Math.round(x1))} мс`, W - R, H - 2); for (const s of series) { x.strokeStyle = s.color; x.lineWidth = 1.8; x.lineJoin = "round"; x.beginPath(); s.y.forEach((v, i) => (i ? x.lineTo(X(s.x[i]), Y(v)) : x.moveTo(X(s.x[i]), Y(v)))); x.stroke(); }
}
function hist(c, rates, win) { const bins = [1, 5, 10, 20, 50, 100, 200, 1e9], lab = ["1", "5", "10", "20", "50", "100", "200+"], v = new Array(7).fill(0); for (const n of rates.values()) { const hz = n / win; for (let k = 0; k < 7; k++) if (hz >= bins[k] && hz < bins[k + 1]) v[k]++; } const d = fit(c), x = c.getContext("2d"); x.setTransform(d, 0, 0, d, 0, 0); const W = c.clientWidth, H = c.clientHeight, m = Math.max(1, ...v), bw = W / 7; x.clearRect(0, 0, W, H); x.font = "11px 'IBM Plex Mono'"; x.textAlign = "center"; v.forEach((n, k) => { const h = (Math.log1p(n) / Math.log1p(m)) * (H - 26); x.fillStyle = "#e8934a"; x.fillRect(k * bw + 2, H - 13 - h, bw - 4, h); x.fillStyle = "#9b9b97"; if (n) x.fillText(nf.format(n), k * bw + bw / 2, H - 16 - h); x.fillStyle = "#6e6e6b"; x.fillText(lab[k], k * bw + bw / 2, H - 2); }); }
let vKey = "", vDone = "", vBusy = false, vAt = 0;
async function loadVoltage() {
  const run = replay?.id ?? "", key = `${selected}|${run}|${token}|${frames.length}`, now = performance.now(); if (selected === null || key === vKey || vBusy || now - vAt < 700 || !frames.length) return;
  vBusy = true; vAt = now; const who = selected, r = await api(`/api/voltage/${who}?run=${encodeURIComponent(run)}`).catch(() => null); vBusy = false; if (r && who === selected) { voltage = r.values; vKey = key; vDone = `${who}|${run}|${token}`; mark.info = true; }
}
function renderInfo() {
  caption(); const el = $("#info");
  if (!detail) {
    el._for = null; const at = cur(), f = frames[at], run = replay?.summary ?? (status.state === "finished" ? runs.find((r) => r.id === status.last_run) : null), peak = frames.reduce((m, g) => Math.max(m, g.idx.length), 0);
    if (!f) { el.innerHTML = `<div class="note">Настройте опыт слева и нажмите «запустить». Нейрон можно выбрать кликом на карте.</div>`; return; }
    const rates = new Map(), types = new Map(); for (let k = Math.max(0, at - winFrames() + 1); k <= at; k++) { const g = frames[k]; for (let j = 0; j < g.idx.length; j++) { const i = g.idx[j]; rates.set(i, (rates.get(i) ?? 0) + g.cnt[j]); } } for (const [i, c] of rates) { const t = names.type[i] ?? "без типа", r = types.get(t) ?? { c: 0, n: 0, i }; r.c += c; r.n++; types.set(t, r); }
    const win = Math.min(winFrames(), at + 1) * frameS(), top = [...types.entries()].sort((a, b) => b[1].c - a[1].c).slice(0, 12), tm = Math.max(1, ...top.map((t) => t[1].c)), sh = (g) => f.byGroup[g] / info.group_counts[g], sm = Math.max(1e-6, ...[0, 1, 2, 3, 4, 5, 6, 7].map(sh));
    el.innerHTML = `<div class="kv"><div><b>${nf.format(f.idx.length)}</b><span>сейчас</span></div><div><b>${nf.format(peak)}</b><span>пик</span></div><div><b>${nf.format(rates.size)}</b><span>за 300 мс</span></div></div>${(run?.notes ?? []).map((n) => `<div class="note ${n.level}">${esc(n.text)}</div>`).join("")}
    <div><div class="h3">доля активных по группам</div>${info.groups.map((n, g) => `<div class="grow"><span>${SHORT[g]}</span><div class="b"><u style="width:${sh(g) / sm * 100}%;background:${GROUP_DARK[g]}"></u></div><em>${num(sh(g) * 100, 1)}%</em></div>`).join("")}</div>
    <div><div class="h3">распределение частот <span>нейронов по Гц</span></div><canvas class="cv h80" id="hist"></canvas></div>
    <div><div class="h3">активные типы <span>спайков</span></div>${top.map(([t, r]) => `<button class="prow" data-sel="${r.i}"><span>${esc(t)}</span><i style="width:${r.c / tm * 100}%;background:var(--fire)"></i><em>${nf.format(r.c)}</em></button>`).join("")}</div>`; hist($("#hist"), rates, win); return;
  }
  const d = detail, a = d.in_summary, b = d.out_summary, at = cur(), has = at >= 0;
  if (el._for !== d.idx) { el._for = d.idx; const signBar = (x) => { const t = Math.max(1, x.partners); return `<div class="sign"><u style="width:${x.excitatory / t * 100}%;background:var(--fire)"></u><u style="width:${x.inhibitory / t * 100}%;background:var(--cool)"></u><u style="width:${x.unresolved / t * 100}%;background:var(--ink-3)"></u></div>`; }, list = (rows, title) => `<div><div class="h3">${title} <span>контакты</span></div>${rows.slice(0, 10).map((p) => `<button class="prow" data-sel="${p.idx}"><span>${esc(p.type ?? p.body)}</span><i style="width:${Math.max(3, p.contacts / rows[0].contacts * 100)}%;background:${p.sign > 0 ? "var(--fire)" : p.sign < 0 ? "var(--cool)" : "var(--ink-3)"}"></i><em>${nf.format(p.contacts)}</em></button>`).join("")}</div>`;
    el.innerHTML = `<div class="row" style="justify-content:space-between"><span class="ntitle">${esc(d.type ?? "без типа")}</span><button class="btn sm" data-close>×</button></div><div class="row"><span class="tag" style="--c:${GROUP_DARK[d.group]}">${SHORT[d.group]}</span><span class="tag" style="--c:#9b9b97">${esc(d.nt ?? "медиатор ?")}</span><span class="sub">#${d.body}</span></div><div class="row"><button class="btn sm" data-stim="one">стимул на нейрон</button>${d.type ? `<button class="btn sm" data-stim="type">стимул на тип</button>` : ""}<button class="btn sm" data-sil="one">выключить нейрон</button>${d.type ? `<button class="btn sm" data-sil="type">выключить тип</button>` : ""}</div>
    <div class="kv" style="grid-template-columns:1fr 1fr"><div><b>${nf.format(a.partners)}</b><span>входов, ${nf.format(a.contacts)} конт.</span>${signBar(a)}</div><div><b>${nf.format(b.partners)}</b><span>выходов, ${nf.format(b.contacts)} конт.</span>${signBar(b)}</div></div>
    <div><div class="h3">частота <span id="r-now"></span></div><canvas class="cv h46" id="r-c"></canvas></div><div><div class="h3">потенциал <span id="v-now"></span></div><canvas class="cv h46" id="v-c"></canvas></div>${list(d.inputs, "входы")}${list(d.outputs, "выходы")}`; }
  const rs = [], ts = []; if (has) for (let k = Math.max(0, at - 240); k <= at; k++) { rs.push(rateAt(d.idx, k)); ts.push(frames[k].t); } line($("#r-c"), [{ color: "#e8934a", x: ts, y: rs }], { zero: true, empty: "нет данных" }); $("#r-now").textContent = has ? `${Math.round(rs[rs.length - 1] ?? 0)} Гц` : "";
  loadVoltage(); const from = Math.max(0, at - 240), n2 = Math.min(at + 1, voltage.length), vx = [], vy = []; for (let k = from; k < n2; k++) if (voltage[k] !== null) { vx.push(frames[k].t); vy.push(voltage[k]); } line($("#v-c"), [{ color: "#6ea8d8", x: vx, y: vy }], { empty: !frames.length ? "запустите опыт" : vDone === `${selected}|${replay?.id ?? ""}|${token}` ? "в этом прогоне потенциал не записан" : "загружаю потенциал…" }); $("#v-now").textContent = vy.length ? `${num(vy[vy.length - 1], 1)} мВ` : "";
}
let searchT; $("#q").addEventListener("input", (e) => { clearTimeout(searchT); const q = e.target.value.trim(), l = $("#results"); if (!q) { l.hidden = true; highlight = new Set(); setMarks(); return; } searchT = setTimeout(async () => { const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`); l.hidden = false; l.innerHTML = results.map((r, i) => `<button data-r="${i}"><span>${esc(r.type)}${r.body ? ` <em>#${r.body}</em>` : ""}</span><small>${r.body ? "" : nf.format(r.count)}</small></button>`).join("") || '<div class="empty" style="padding:8px 10px">Ничего не найдено</div>'; $$("[data-r]", l).forEach((b) => (b.onclick = () => { const r = results[+b.dataset.r]; highlight = new Set(r.indices); l.hidden = true; select(r.indices[0]); })); }, 130); });

/* loop and boot */
let lastInfo = 0;
function loop(now) { if (mark.brain) { mark.brain = false; drawBrain(); } if (mark.time) { mark.time = false; drawTimeline(); } if (mark.info && now - lastInfo > 280) { mark.info = false; lastInfo = now; renderInfo(); } requestAnimationFrame(loop); }
addEventListener("resize", () => { mark.brain = mark.time = mark.info = true; });
async function boot() {
  const [m, i, p, g, n, e] = await Promise.all([api("/api/meta"), fetch("/static/data/info.json").then((r) => r.json()), fetch("/static/data/pos.bin").then((r) => r.arrayBuffer()), fetch("/static/data/group.bin").then((r) => r.arrayBuffer()), fetch("/static/names.json").then((r) => r.json()), fetch("/static/data/est.bin").then((r) => r.arrayBuffer())]);
  meta = m; info = i; pos = new Float32Array(p); group = new Uint8Array(g); names = n; est = new Uint8Array(e); act = new Float32Array(i.n); marks = new Float32Array(i.n);
  attr("aPos", pos, 3); attr("aGroup", Float32Array.from(group), 1); attr("aAct", act, 1, true); attr("aMark", marks, 1, true);
  const pc = new Float32Array(24); GROUP_DARK.forEach((c, k) => { for (let j = 0; j < 3; j++) pc[k * 3 + j] = parseInt(c.slice(1 + j * 2, 3 + j * 2), 16) / 255; }); gl.uniform3fv(U("uPal[0]"), pc);
    await refreshLib(); let last = ""; try { last = localStorage.getItem("muha-model") ?? ""; } catch {}
  if (exists(tree, last)) await openModel(last); else { const f = firstModel(tree); if (f) await openModel(f); else await ensureModel(); }
  renderTabs(); renderSettings(); renderBar(); caption(); await check(); renderFoot(); connect(); requestAnimationFrame(loop);
}
async function ensureModel() { draft = normalise(structuredClone(meta.default)); current = "Новая модель"; await saveNow(); await refreshLib(); await openModel(current); }
$("#crumb").onclick = () => { tab = "lib"; renderTabs(); renderSettings(); };
boot().catch((e) => { document.body.textContent = `Не удалось запустить панель: ${e.message}`; });
