import * as db from "./db.js?v=4";

const $ = (id) => document.getElementById(id);
const STORAGE_PREFIX = "saa-c03-exam:";
const wordNum = ["zero", "one", "two", "three", "four", "five", "six"];

let user = null;
let pool = [];         // all questions
let byId = new Map();  // question id -> question
let history = [];      // completed exam rows from the database
let exam = null;       // exam in progress / just finished (kept in localStorage)
let shown = null;      // exam currently displayed on the results page
let shownIsLocal = false;
let timerHandle = null;
let missedIds = [];

// ---------- helpers ----------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

function randomInt(max) {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % max;
}

function pickRandom(arr, n) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

function storageKey() {
  return STORAGE_PREFIX + user.id;
}

function saveLocal() {
  if (exam) localStorage.setItem(storageKey(), JSON.stringify(exam));
  else localStorage.removeItem(storageKey());
}

function showView(name) {
  for (const v of ["login", "home", "exam", "results"]) {
    $(`${v}-view`).classList.toggle("hidden", v !== name);
  }
  $("timer").classList.toggle("hidden", name !== "exam");
  $("user-box").classList.toggle("hidden", name === "login");
  window.scrollTo(0, 0);
}

function fmtDate(ms) {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function isCorrect(q, selected) {
  if (!selected || selected.length !== q.answer.length) return false;
  return q.answer.every((k) => selected.includes(k));
}

// Score an exam against the current answer key. Unanswered questions count as wrong.
function summarize(ex) {
  const items = ex.ids.map((id, i) => ({ q: byId.get(id), sel: ex.answers[i] || [] })).filter((x) => x.q);
  const total = items.length;
  const correct = items.filter((x) => isCorrect(x.q, x.sel)).length;
  const unanswered = items.filter((x) => !x.sel.length).length;
  const pct = total ? Math.round((correct / total) * 100) : 0;
  return { total, correct, unanswered, incorrect: total - correct - unanswered, pct, passed: pct >= ex.passPct };
}

function rowToExam(row) {
  return {
    id: row.id,
    ids: row.question_ids,
    answers: row.answers || {},
    flags: row.flags || [],
    durationMin: row.duration_min,
    passPct: row.pass_pct,
    startedAt: Date.parse(row.started_at),
    finishedAt: Date.parse(row.finished_at),
    usedMs: row.time_used_sec != null ? row.time_used_sec * 1000 : null,
    timeUp: row.time_up,
  };
}

// Time actually spent on the exam (excludes pauses). Older exams fall back to wall-clock time.
function usedMs(ex) {
  return ex.usedMs != null ? ex.usedMs : ex.finishedAt - ex.startedAt;
}

// Builds a link that opens a new ChatGPT chat with the question prefilled.
// answerKey is only included on the results page, so it never spoils a running exam.
function chatGptUrl(q, selected, answerKey) {
  const lines = [
    "I'm preparing for the AWS Certified Solutions Architect – Associate (SAA-C03) exam.",
    "",
    q.question,
    "",
    ...q.options.map((o) => `${o.key}. ${o.text}`),
    "",
    selected.length ? `My answer: ${selected.join(", ")}.` : "I did not answer this question.",
  ];
  if (answerKey) lines.push(`The answer key says: ${answerKey.join(", ")}.`);
  lines.push("Is my answer correct? Explain which option(s) are right and why each other option is wrong.");
  return "https://chatgpt.com/?q=" + encodeURIComponent(lines.join("\n"));
}

function openChatGpt(q, selected, answerKey) {
  window.open(chatGptUrl(q, selected, answerKey), "_blank", "noopener");
}

// ---------- auth ----------
async function boot() {
  showView("login");
  if (!db.isConfigured) {
    $("login-error").textContent = "Supabase is not configured yet. Fill in site/config.js (see README.md).";
    $("login-btn").disabled = true;
    return;
  }
  try {
    user = await db.getUser();
  } catch (e) {
    $("login-error").textContent = "Could not reach Supabase: " + e.message;
    return;
  }
  if (user) await enterApp();
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  $("login-btn").disabled = true;
  try {
    user = await db.signIn($("login-email").value.trim(), $("login-password").value);
    $("login-password").value = "";
    await enterApp();
  } catch (err) {
    $("login-error").textContent = err.message || String(err);
  } finally {
    $("login-btn").disabled = false;
  }
});

$("signout-btn").addEventListener("click", async () => {
  if (exam && !exam.submitted && !confirm("Sign out? Your exam is paused and stays saved on this device.")) return;
  if (exam && !exam.submitted) pauseExam();
  await db.signOut();
  user = null; exam = null; pool = []; history = []; byId = new Map();
  showView("login");
});

async function enterApp() {
  $("user-email").textContent = user.email;
  showView("home");
  $("pool-info").textContent = "Loading questions and statistics…";
  $("start-btn").disabled = true;
  try {
    [pool, history] = await Promise.all([db.loadQuestions(), db.loadExams()]);
  } catch (e) {
    $("pool-info").textContent =
      `Could not load data: ${e.message}. If the Supabase project is paused (free plan, after a week ` +
      "of inactivity), resume it from the Supabase dashboard and reload this page.";
    return;
  }
  byId = new Map(pool.map((q) => [q.id, q]));

  exam = null;
  const saved = localStorage.getItem(storageKey());
  if (saved) {
    try {
      exam = JSON.parse(saved);
      if (!exam.ids.every((id) => byId.has(id))) throw new Error("stale");
    } catch {
      exam = null;
      saveLocal();
    }
  }
  if (exam && exam.submitted) {
    if (!exam.savedId) await trySave();
    showResults(exam, true);
    return;
  }
  renderHome();
}

// ---------- home ----------
function renderHome() {
  showView("home");
  const multi = pool.filter((q) => q.answer.length > 1).length;
  $("pool-info").textContent = `${pool.length} questions available (${multi} with multiple answers).`;
  $("num-questions").max = pool.length;
  $("start-btn").disabled = false;
  const inProgress = exam && !exam.submitted;
  $("resume-box").classList.toggle("hidden", !inProgress);
  if (inProgress) {
    const answered = exam.ids.filter((_, i) => (exam.answers[i] || []).length).length;
    const remaining = exam.remainingMs != null ? exam.remainingMs : Math.max(0, (exam.endAt || 0) - Date.now());
    const leftMin = Math.ceil(remaining / 60000);
    $("resume-info").textContent =
      `Exam paused: ${answered} of ${exam.ids.length} answered, ${leftMin} min left on the timer.`;
  }
  renderStats();
}

function computeStats() {
  const rows = history.slice().sort((a, b) => Date.parse(a.finished_at) - Date.parse(b.finished_at));
  const perQ = new Map(); // id -> { attempts, wrong, lastCorrect }
  const exams = rows.map((row) => {
    const ex = rowToExam(row);
    ex.ids.forEach((id, i) => {
      const q = byId.get(id);
      if (!q) return;
      const ok = isCorrect(q, ex.answers[i]);
      const st = perQ.get(id) || { attempts: 0, wrong: 0, lastCorrect: false };
      st.attempts++;
      if (!ok) st.wrong++;
      st.lastCorrect = ok;
      perQ.set(id, st);
    });
    return { row, ex, s: summarize(ex) };
  });
  return { exams, perQ };
}

function renderStats() {
  const { exams, perQ } = computeStats();
  missedIds = [...perQ].filter(([, st]) => !st.lastCorrect).map(([id]) => id);
  const missedOpt = $("source").querySelector('option[value="missed"]');
  missedOpt.textContent = `Questions I got wrong last time (${missedIds.length})`;
  missedOpt.disabled = missedIds.length === 0;
  if (!missedIds.length) $("source").value = "all";

  $("stats").classList.toggle("hidden", exams.length === 0);
  $("no-stats").classList.toggle("hidden", exams.length > 0);
  if (!exams.length) return;

  const pcts = exams.map((e) => e.s.pct);
  const seen = perQ.size;
  const correctLast = [...perQ.values()].filter((st) => st.lastCorrect).length;
  $("st-exams").textContent = exams.length;
  $("st-avg").textContent = Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) + "%";
  $("st-pass").textContent = Math.round((exams.filter((e) => e.s.passed).length / exams.length) * 100) + "%";
  $("st-best").textContent = Math.max(...pcts) + "%";
  $("st-seen").textContent = `${seen} / ${pool.length}`;
  $("st-correct").textContent = `${correctLast} / ${seen}`;

  renderTrend(exams.slice(-30));

  // Most missed: highest wrong count first, then most attempts.
  const top = [...perQ].filter(([, st]) => st.wrong > 0)
    .sort((a, b) => b[1].wrong - a[1].wrong || b[1].attempts - a[1].attempts).slice(0, 10);
  const list = $("missed-list");
  list.replaceChildren();
  if (!top.length) list.append(el("p", { class: "muted", textContent: "No missed questions yet." }));
  else {
    const ul = el("ul", { class: "missed" });
    for (const [id, st] of top) {
      const q = byId.get(id);
      ul.append(el("li", {},
        el("span", { class: "badge wrong", textContent: `wrong ${st.wrong}/${st.attempts}` }),
        el("span", { class: "muted", textContent: ` #${id} ` }),
        el("span", { textContent: q.question.length > 160 ? q.question.slice(0, 160) + "…" : q.question })));
    }
    list.append(ul);
  }
  $("practice-missed-btn").disabled = missedIds.length === 0;

  const body = $("history-body");
  body.replaceChildren();
  for (const { ex, s } of exams.slice().reverse()) {
    const used = Math.round(usedMs(ex) / 60000);
    body.append(el("tr", {},
      el("td", { textContent: fmtDate(ex.finishedAt) }),
      el("td", { textContent: String(s.total) }),
      el("td", { textContent: `${s.pct}% (${s.correct}/${s.total})` }),
      el("td", {}, el("span", { class: s.passed ? "pass" : "fail", textContent: s.passed ? "PASS" : "FAIL" })),
      el("td", { textContent: `${used} / ${ex.durationMin} min` + (ex.timeUp ? " ⏱" : "") }),
      el("td", {}, el("button", { type: "button", textContent: "Review", onclick: () => showResults(ex, false) }))));
  }
}

function renderTrend(exams) {
  const W = 640, H = 180, P = 30;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "trend");
  const x = (i) => P + (exams.length === 1 ? (W - 2 * P) / 2 : (i * (W - 2 * P)) / (exams.length - 1));
  const y = (pct) => H - P + 10 - (pct / 100) * (H - P - 10);
  const add = (tag, attrs, text) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text) n.textContent = text;
    svg.append(n);
    return n;
  };
  for (const g of [0, 50, 100]) {
    add("line", { x1: P, x2: W - P, y1: y(g), y2: y(g), class: "grid" });
    add("text", { x: P - 6, y: y(g) + 4, "text-anchor": "end", class: "axis" }, g + "%");
  }
  const passPct = exams[exams.length - 1].ex.passPct;
  add("line", { x1: P, x2: W - P, y1: y(passPct), y2: y(passPct), class: "passline" });
  add("text", { x: W - P, y: y(passPct) - 4, "text-anchor": "end", class: "axis" }, `pass ${passPct}%`);
  add("polyline", { points: exams.map((e, i) => `${x(i)},${y(e.s.pct)}`).join(" "), class: "line" });
  exams.forEach((e, i) => {
    const c = add("circle", { cx: x(i), cy: y(e.s.pct), r: 4, class: e.s.passed ? "dot pass" : "dot fail" });
    const t = document.createElementNS(ns, "title");
    t.textContent = `${fmtDate(e.ex.finishedAt)}: ${e.s.pct}%`;
    c.append(t);
  });
  $("trend").replaceChildren(svg);
}

$("practice-missed-btn").addEventListener("click", () => {
  $("source").value = "missed";
  $("num-questions").value = Math.min(missedIds.length, 65);
  window.scrollTo(0, 0);
  $("num-questions").focus();
});

$("setup-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (exam && !exam.submitted && !confirm("Discard the exam in progress and start a new one?")) return;
  const candidates = $("source").value === "missed" ? missedIds.map((id) => byId.get(id)) : pool;
  if (!candidates.length) return;
  const n = Math.min(Math.max(1, parseInt($("num-questions").value, 10) || 65), candidates.length);
  const minutes = Math.max(1, parseInt($("duration").value, 10) || 130);
  const passPct = Math.min(100, Math.max(1, parseInt($("pass-pct").value, 10) || 72));
  exam = {
    id: crypto.randomUUID(),
    ids: pickRandom(candidates, n).map((q) => q.id),
    answers: {},   // position -> array of selected keys
    flags: [],     // positions flagged for review
    current: 0,
    durationMin: minutes,
    passPct,
    startedAt: Date.now(),
    remainingMs: minutes * 60 * 1000, // only counts down while the exam screen is open
    submitted: false,
  };
  saveLocal();
  startExam();
});

$("resume-btn").addEventListener("click", () => startExam());
$("discard-btn").addEventListener("click", () => {
  if (!confirm("Discard the exam in progress?")) return;
  exam = null;
  saveLocal();
  $("resume-box").classList.add("hidden");
});

// ---------- exam ----------
// The timer runs only while the exam screen is open. Remaining time is saved every second,
// so going home, closing the tab or refreshing all pause the exam.
let runStart = 0;      // when the current running stretch began
let runRemaining = 0;  // remaining ms at that moment

function startExam() {
  if (exam.remainingMs == null) exam.remainingMs = Math.max(0, (exam.endAt || 0) - Date.now()); // older saves
  showView("exam");
  buildGrid();
  renderQuestion();
  clearInterval(timerHandle);
  runStart = Date.now();
  runRemaining = exam.remainingMs;
  tick();
  timerHandle = setInterval(tick, 1000);
}

function pauseExam() {
  if (!timerHandle) return;
  clearInterval(timerHandle);
  timerHandle = null;
  exam.remainingMs = Math.max(0, runRemaining - (Date.now() - runStart));
  saveLocal();
}

function tick() {
  const left = Math.max(0, runRemaining - (Date.now() - runStart));
  exam.remainingMs = left;
  saveLocal();
  const s = Math.floor(left / 1000);
  const hh = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  $("timer").textContent = `${hh}:${mm}:${ss}`;
  $("timer").classList.toggle("low", s < 300);
  if (left <= 0) submitExam(true);
}

function buildGrid() {
  const grid = $("q-grid");
  grid.replaceChildren();
  exam.ids.forEach((_, i) => {
    grid.append(el("button", { type: "button", textContent: String(i + 1), onclick: () => goTo(i) }));
  });
  updateGrid();
}

function updateGrid() {
  [...$("q-grid").children].forEach((btn, i) => {
    btn.classList.toggle("answered", (exam.answers[i] || []).length > 0);
    btn.classList.toggle("flagged", exam.flags.includes(i));
    btn.classList.toggle("current", i === exam.current);
  });
}

function goTo(i) {
  exam.current = Math.min(Math.max(0, i), exam.ids.length - 1);
  saveLocal();
  renderQuestion();
}

function renderQuestion() {
  const i = exam.current;
  const q = byId.get(exam.ids[i]);
  const need = q.answer.length;
  const selected = exam.answers[i] || [];

  $("q-counter").textContent = `Question ${i + 1} of ${exam.ids.length}`;
  $("q-id").textContent = `#${q.id} in PDF`;
  $("q-text").textContent = q.question;
  $("q-hint").textContent = need > 1 ? `Select ${wordNum[need] || need} answers.` : "";

  const box = $("q-options");
  box.replaceChildren();
  for (const opt of q.options) {
    const input = el("input", {
      type: need > 1 ? "checkbox" : "radio",
      name: "opt",
      value: opt.key,
      checked: selected.includes(opt.key),
    });
    input.addEventListener("change", () => onSelect(q, opt.key, input.checked));
    box.append(el("label", { class: "option" + (selected.includes(opt.key) ? " selected" : "") },
      input, el("span", { class: "key", textContent: opt.key + "." }), el("span", { textContent: opt.text })));
  }

  $("gpt-btn").disabled = selected.length === 0;
  $("gpt-btn").title = selected.length ? "Open a new ChatGPT chat with this question and your answer" : "Answer the question first";
  $("flag-cb").checked = exam.flags.includes(i);
  $("prev-btn").disabled = i === 0;
  $("next-btn").disabled = i === exam.ids.length - 1;
  updateGrid();
}

function onSelect(q, key, checked) {
  const i = exam.current;
  const need = q.answer.length;
  let sel = exam.answers[i] || [];
  if (need === 1) {
    sel = [key];
  } else if (checked) {
    sel = sel.filter((k) => k !== key).concat(key);
    if (sel.length > need) sel = sel.slice(sel.length - need); // drop oldest pick
  } else {
    sel = sel.filter((k) => k !== key);
  }
  exam.answers[i] = sel.sort();
  saveLocal();
  renderQuestion();
}

$("prev-btn").addEventListener("click", () => goTo(exam.current - 1));
$("next-btn").addEventListener("click", () => goTo(exam.current + 1));
$("gpt-btn").addEventListener("click", () => {
  const sel = exam.answers[exam.current] || [];
  if (sel.length) openChatGpt(byId.get(exam.ids[exam.current]), sel, null);
});
$("flag-cb").addEventListener("change", (e) => {
  const i = exam.current;
  exam.flags = exam.flags.filter((f) => f !== i);
  if (e.target.checked) exam.flags.push(i);
  saveLocal();
  updateGrid();
});

$("submit-btn").addEventListener("click", () => {
  const unanswered = exam.ids.filter((_, i) => !(exam.answers[i] || []).length).length;
  let msg = "Submit the exam?";
  if (unanswered) msg += `\n${unanswered} question(s) unanswered (they count as wrong).`;
  if (exam.flags.length) msg += `\n${exam.flags.length} question(s) marked for review.`;
  if (confirm(msg)) submitExam(false);
});

document.addEventListener("keydown", (e) => {
  if ($("exam-view").classList.contains("hidden") || e.target.tagName === "INPUT") return;
  if (e.key === "ArrowRight") goTo(exam.current + 1);
  if (e.key === "ArrowLeft") goTo(exam.current - 1);
});

async function submitExam(timeUp) {
  if (!exam || exam.submitted) return;
  pauseExam();
  exam.submitted = true;
  exam.timeUp = timeUp;
  exam.finishedAt = Date.now();
  exam.usedMs = Math.min(exam.durationMin * 60000, exam.durationMin * 60000 - exam.remainingMs);
  saveLocal();
  showResults(exam, true);
  await trySave();
  if (shown === exam) renderSaveStatus();
}

// Saves the finished exam to Supabase. On failure it stays in localStorage and can be retried.
async function trySave() {
  if (!exam.id) exam.id = crypto.randomUUID(); // exams started before ids existed
  const s = summarize(exam);
  const row = {
    id: exam.id,
    started_at: new Date(exam.startedAt).toISOString(),
    finished_at: new Date(exam.finishedAt).toISOString(),
    duration_min: exam.durationMin,
    pass_pct: exam.passPct,
    time_up: !!exam.timeUp,
    time_used_sec: Math.round(usedMs(exam) / 1000),
    question_ids: exam.ids,
    answers: exam.answers,
    flags: exam.flags,
    total: s.total,
    correct: s.correct,
    unanswered: s.unanswered,
  };
  exam.saving = true;
  try {
    await db.saveExam(row);
    if (!history.some((r) => r.id === row.id)) history.push(row);
    exam.savedId = row.id;
    exam.saveError = null;
  } catch (e) {
    exam.saveError = e.message || String(e);
  }
  exam.saving = false;
  saveLocal();
}

// ---------- results ----------
function showResults(ex, isLocal) {
  shown = ex;
  shownIsLocal = isLocal;
  showView("results");
  const s = summarize(ex);
  const usedMin = Math.round(usedMs(ex) / 60000);
  $("result-title").textContent = s.passed ? "PASS" : "FAIL";
  $("result-title").className = s.passed ? "pass" : "fail";
  $("result-date").textContent = fmtDate(ex.finishedAt);
  $("result-summary").textContent =
    `${s.correct} / ${s.total} correct (${s.pct}%): ${s.incorrect} incorrect, ${s.unanswered} unanswered (counted as wrong). ` +
    `Passing score: ${ex.passPct}%. Time used: ${usedMin} of ${ex.durationMin} min.` + (ex.timeUp ? " Time ran out." : "");
  document.querySelector('input[name="filter"][value="all"]').checked = true;
  renderSaveStatus();
  renderReview();
}

function renderSaveStatus() {
  const box = $("save-status");
  box.replaceChildren();
  box.className = "";
  if (!shownIsLocal) return;
  if (shown.savedId) {
    box.className = "pass";
    box.textContent = "Saved to your history.";
  } else if (shown.saving || !shown.saveError) {
    box.className = "muted";
    box.textContent = "Saving…";
  } else {
    box.className = "error";
    box.append(`Not saved yet: ${shown.saveError}. `,
      el("button", { type: "button", textContent: "Retry", onclick: async () => {
        shown.saveError = null; renderSaveStatus(); await trySave(); renderSaveStatus();
      } }));
  }
}

function renderReview() {
  const ex = shown;
  const filter = document.querySelector('input[name="filter"]:checked').value;
  const list = $("review-list");
  list.replaceChildren();

  ex.ids.forEach((id, i) => {
    const q = byId.get(id);
    if (!q) return;
    const sel = ex.answers[i] || [];
    const ok = isCorrect(q, sel);
    const flagged = ex.flags.includes(i);
    if (filter === "wrong" && ok) return;
    if (filter === "flagged" && !flagged) return;

    const head = el("div", { class: "q-header" },
      el("span", {},
        `Question ${i + 1}`,
        el("span", { class: "badge " + (ok ? "correct" : "wrong"), textContent: ok ? "Correct" : sel.length ? "Incorrect" : "Unanswered" }),
        ...(flagged ? [el("span", { class: "badge flag", textContent: "Flagged" })] : [])),
      el("span", { class: "muted", textContent: `#${q.id} in PDF` }));

    const opts = el("div", { class: "options" });
    for (const opt of q.options) {
      const isAns = q.answer.includes(opt.key);
      const picked = sel.includes(opt.key);
      let cls = "option";
      if (isAns) cls += " is-correct";
      else if (picked) cls += " is-wrong";
      const mark = picked ? (isAns ? "Your answer ✓" : "Your answer ✗") : isAns ? "Correct answer" : "";
      opts.append(el("div", { class: cls },
        el("span", { class: "key", textContent: opt.key + "." }),
        el("span", { textContent: opt.text + (mark ? `  (${mark})` : "") })));
    }

    const gpt = el("button", { type: "button", class: "gpt", textContent: "Check with ChatGPT ↗",
      title: "Open a new ChatGPT chat with this question, your answer and the answer key",
      onclick: () => openChatGpt(q, sel, q.answer) });
    const details = el("details", {},
      el("summary", { textContent: `Answer: ${q.answer.join(", ")}. Show explanation` }),
      el("div", { class: "explanation", textContent: q.explanation || "No explanation provided." }));

    list.append(el("div", { class: "card review-item " + (ok ? "correct" : "wrong") },
      head, el("p", { class: "q-text", textContent: q.question }), opts, gpt, details));
  });

  if (!list.children.length) list.append(el("div", { class: "card muted", textContent: "No questions match this filter." }));
}

document.querySelectorAll('input[name="filter"]').forEach((r) => r.addEventListener("change", renderReview));

function leaveResults() {
  if (shownIsLocal) {
    if (!shown.savedId && !confirm("This exam is not saved to your history yet. Leave and discard it?")) return;
    exam = null;
    saveLocal();
  }
  renderHome();
}

$("home-btn").addEventListener("click", leaveResults);
$("pause-btn").addEventListener("click", () => {
  pauseExam();
  renderHome();
});

// Header "Home" button. Leaving a running exam keeps it saved locally so it can be resumed.
$("nav-home-btn").addEventListener("click", () => {
  if (!pool.length) return; // still loading
  if (visible("results")) return leaveResults();
  if (visible("exam")) pauseExam();
  renderHome();
});

function visible(view) {
  return !$(`${view}-view`).classList.contains("hidden");
}

boot();
