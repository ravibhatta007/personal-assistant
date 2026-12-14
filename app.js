import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";

/* ============================================================
   helpers
   ============================================================ */
const cfg = window.APP_CONFIG || {};
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const root = $("#app");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const todayStr = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in the phone's local time
const addDays = (d, n) => {
  const x = new Date(d + "T00:00:00");
  x.setDate(x.getDate() + n);
  return x.toLocaleDateString("en-CA");
};
const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);
const initials = (n) => (n || "?").trim().slice(0, 1).toUpperCase();
const PRI = { 1: "Low", 2: "Medium", 3: "High" };

function dueLabel(due, done) {
  if (!due) return null;
  const d = daysBetween(todayStr(), due);
  const nice = new Date(due + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (done) return { text: nice, cls: "" };
  if (d < 0) return { text: `${-d}d overdue`, cls: "over" };
  if (d === 0) return { text: "Today", cls: "today" };
  if (d === 1) return { text: "Tomorrow", cls: "" };
  if (d < 7) return { text: new Date(due + "T00:00:00").toLocaleDateString(undefined, { weekday: "long" }), cls: "" };
  return { text: nice, cls: "" };
}

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function md(src) {
  const link = (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">`;
  const inline = (line) => {
    let h = esc(line);
    h = h.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `${link(u)}${t}</a>`);
    h = h.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, p, u) => `${p}${link(u)}${u.length > 48 ? u.slice(0, 45) + "…" : u}</a>`);
    h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    return h;
  };
  const out = [];
  let list = false;
  for (const raw of String(src).split("\n")) {
    const li = raw.match(/^\s*[-*•]\s+(.*)$/);
    if (li) {
      if (!list) { out.push("<ul>"); list = true; }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    if (list) { out.push("</ul>"); list = false; }
    if (raw.trim()) out.push(`<p>${inline(raw)}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("");
}

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

/* ============================================================
   state + supabase
   ============================================================ */
const S = {
  session: null, user: null, me: null, house: null,
  members: [], tasks: [],
  filter: store.get("filter", "open"), sort: store.get("sort", "due"),
  view: "tasks", chat: store.get("chat", []), loaded: false, channel: null, editing: null,
};

if (!cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes("YOUR_")) {
  root.innerHTML = `<div class="center"><div class="card"><div class="logo">✦</div><h1>Almost there</h1>
  <p class="sub">Open <code>config.js</code> and paste in your Supabase URL, anon key and VAPID public key (SETUP.md steps 3 and 5).</p></div></div>`;
  throw new Error("config.js not filled in");
}

const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("sw", e));
}

sb.auth.onAuthStateChange((event, session) => {
  if (event === "TOKEN_REFRESHED") { S.session = session; return; }
  // never await supabase calls directly inside this callback
  setTimeout(() => route(session), 0);
});

async function route(session) {
  S.session = session;
  if (!session) {
    teardown();
    S.user = null; S.me = null; S.house = null; S.loaded = false;
    return showAuth();
  }
  if (S.loaded && S.user?.id === session.user.id) return; // refocus / duplicate event
  S.user = session.user;
  await boot();
}

function teardown() {
  if (S.channel) { sb.removeChannel(S.channel); S.channel = null; }
}

async function boot() {
  const { data: me, error } = await sb.from("members").select("*").eq("user_id", S.user.id).maybeSingle();
  if (error) { toast(error.message); return showAuth(); }
  S.me = me;
  if (!me) { S.loaded = true; return showSetup(); }
  await Promise.all([loadHouse(), loadTasks()]);
  S.loaded = true;
  showApp();
  subscribeRealtime();
}

async function loadHouse() {
  const [{ data: house }, { data: members }] = await Promise.all([
    sb.from("households").select("*").eq("id", S.me.household_id).single(),
    sb.from("members").select("*").eq("household_id", S.me.household_id).order("joined_at"),
  ]);
  S.house = house;
  S.members = members || [];
}

async function loadTasks() {
  const { data, error } = await sb.from("tasks").select("*").order("created_at", { ascending: false });
  if (error) return toast(error.message);
  S.tasks = data || [];
}

let rtTimer;
function subscribeRealtime() {
  teardown();
  const refresh = () => {
    clearTimeout(rtTimer);
    rtTimer = setTimeout(async () => {
      await loadTasks();
      renderTasks();
    }, 250);
  };
  S.channel = sb.channel("household")
    .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, refresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "members" }, async () => {
      await loadHouse();
      renderTopbar();
    })
    .subscribe();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && S.loaded && S.me) loadTasks().then(renderTasks);
});

const nameOf = (id) => S.members.find((m) => m.user_id === id)?.display_name;

/* ============================================================
   auth + setup screens
   ============================================================ */
function showAuth(mode = "in") {
  root.innerHTML = `
  <div class="center"><form class="card" id="authForm">
    <div class="logo">✦</div>
    <h1>My Assistant</h1>
    <p class="sub">${mode === "in" ? "Sign in to your shared task list." : "Create your account."}</p>
    <label for="em">Email</label>
    <input id="em" type="email" autocomplete="email" required>
    <label for="pw">Password</label>
    <input id="pw" type="password" autocomplete="${mode === "in" ? "current-password" : "new-password"}" minlength="6" required>
    <div class="err" id="authErr"></div>
    <div class="actions"><button class="btn primary" type="submit">${mode === "in" ? "Sign in" : "Create account"}</button></div>
    <div class="split"><button type="button" class="linkbtn" id="swap">${mode === "in" ? "New here? Create an account" : "Have an account? Sign in"}</button></div>
  </form></div>`;
  $("#swap").onclick = () => showAuth(mode === "in" ? "up" : "in");
  $("#authForm").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("button[type=submit]");
    btn.disabled = true;
    $("#authErr").textContent = "";
    const email = $("#em").value.trim(), password = $("#pw").value;
    const { data, error } = mode === "in"
      ? await sb.auth.signInWithPassword({ email, password })
      : await sb.auth.signUp({ email, password });
    btn.disabled = false;
    if (error) return ($("#authErr").textContent = error.message);
    if (mode === "up" && !data.session) {
      $("#authErr").textContent = "Account created, but email confirmation is switched on in Supabase. Turn it off (SETUP.md) or confirm via the email, then sign in.";
    }
  };
}

function showSetup() {
  root.innerHTML = `
  <div class="center"><div class="card">
    <div class="logo">✦</div>
    <h1>Set up your household</h1>
    <p class="sub">One person creates it, the other joins with the invite code.</p>
    <label for="dn">Your name</label>
    <input id="dn" placeholder="e.g. Ravi" autocomplete="given-name">
    <div class="section"></div>
    <label for="hn">Start a new household</label>
    <input id="hn" placeholder="e.g. Home">
    <div class="actions"><button class="btn primary" id="mk">Create</button></div>
    <div class="split">— or —</div>
    <label for="jc">Join with an invite code</label>
    <input id="jc" placeholder="8-character code" autocapitalize="characters" style="text-transform:uppercase">
    <div class="actions"><button class="btn" id="jn">Join</button></div>
    <div class="err" id="setupErr"></div>
    <div class="split"><button class="linkbtn" id="so">Sign out</button></div>
  </div></div>`;
  const run = async (fn, args) => {
    const name = $("#dn").value.trim();
    if (!name) return ($("#setupErr").textContent = "Please enter your name first.");
    $("#setupErr").textContent = "";
    const { error } = await sb.rpc(fn, { ...args, p_display: name });
    if (error) return ($("#setupErr").textContent = error.message);
    S.loaded = false;
    await boot();
  };
  $("#mk").onclick = () => run("create_household", { p_name: $("#hn").value });
  $("#jn").onclick = () => run("join_household", { p_code: $("#jc").value });
  $("#so").onclick = () => sb.auth.signOut();
}

/* ============================================================
   main app shell
   ============================================================ */
function showApp() {
  root.innerHTML = `
  <div class="shell">
    <header class="topbar" id="topbar"></header>
    <main id="main"></main>
    <button class="fab" id="fab" aria-label="Add task">＋</button>
    <nav class="tabs" role="tablist">
      <button class="tab" role="tab" data-view="tasks">Tasks</button>
      <button class="tab" role="tab" data-view="ai">✦ Assistant</button>
    </nav>
  </div>
  <dialog id="taskDlg"></dialog>
  <dialog id="setDlg"></dialog>
  <dialog id="chatDlg"></dialog>`;
  $$(".tab").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
  $("#fab").onclick = () => openTask(null);
  renderTopbar();
  setView(S.view);
}

function renderTopbar() {
  const bar = $("#topbar");
  if (!bar) return;
  bar.innerHTML = `
    <h1>${esc(S.house?.name || "Home")}<small>Hi ${esc(S.me.display_name)}</small></h1>
    <div class="people">${S.members.map((m) => `<span class="avatar ${m.user_id === S.user.id ? "me" : ""}" title="${esc(m.display_name)}">${esc(initials(m.display_name))}</span>`).join("")}</div>
    <button class="iconbtn" id="gear" aria-label="Settings">⚙</button>`;
  $("#gear").onclick = openSettings;
}

function setView(v) {
  S.view = v;
  $$(".tab").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === v)));
  $("#fab").style.display = v === "tasks" ? "" : "none";
  if (v === "tasks") renderTasksView(); else renderChatView();
}

/* ============================================================
   tasks
   ============================================================ */
function renderTasksView() {
  $("#main").innerHTML = `
    <div class="stats" id="stats"></div>
    <div class="chips" id="chips"></div>
    <div class="sortrow"><span id="count"></span>
      <label style="margin:0;text-transform:none;letter-spacing:0;font-size:13px">Sort
        <select id="sort" style="width:auto;display:inline-block;margin-left:6px">
          <option value="due">Due date</option><option value="pri">Priority</option><option value="new">Newest</option>
        </select></label></div>
    <div id="list"></div>`;
  $("#sort").value = S.sort;
  $("#sort").onchange = (e) => { S.sort = e.target.value; store.set("sort", S.sort); renderTasks(); };
  renderTasks();
}

const FILTERS = [["open", "Open"], ["today", "Due today"], ["week", "Next 7 days"], ["mine", "Mine"], ["overdue", "Overdue"], ["done", "Done"]];

function visibleTasks() {
  const t = todayStr(), wk = addDays(t, 7);
  const open = (x) => x.status !== "done";
  let L = S.tasks.filter((x) => ({
    open: open(x),
    today: open(x) && x.due_date && x.due_date <= t,
    week: open(x) && x.due_date && x.due_date <= wk,
    mine: open(x) && (x.assigned_to === S.user.id || !x.assigned_to),
    overdue: open(x) && x.due_date && x.due_date < t,
    done: x.status === "done",
  }[S.filter]));
  const byDue = (a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999") || b.priority - a.priority;
  if (S.sort === "due") L.sort(byDue);
  else if (S.sort === "pri") L.sort((a, b) => b.priority - a.priority || byDue(a, b));
  else L.sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (S.filter === "done") L.sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || ""));
  return L;
}

function renderTasks() {
  if (S.view !== "tasks" || !$("#list")) return;
  const t = todayStr();
  const open = S.tasks.filter((x) => x.status !== "done");
  $("#stats").innerHTML = `
    <div class="stat"><b>${open.length}</b><span>Open</span></div>
    <div class="stat hot"><b>${open.filter((x) => x.due_date === t).length}</b><span>Today</span></div>
    <div class="stat warn"><b>${open.filter((x) => x.due_date && x.due_date < t).length}</b><span>Overdue</span></div>
    <div class="stat"><b>${S.tasks.length - open.length}</b><span>Done</span></div>`;
  $("#chips").innerHTML = FILTERS.map(([k, l]) => `<button class="chip" data-f="${k}" aria-pressed="${S.filter === k}">${l}</button>`).join("");
  $$(".chip", $("#chips")).forEach((c) => (c.onclick = () => { S.filter = c.dataset.f; store.set("filter", S.filter); renderTasks(); }));

  const L = visibleTasks();
  $("#count").textContent = `${L.length} task${L.length === 1 ? "" : "s"}`;
  $("#list").innerHTML = L.length
    ? L.map(taskCard).join("")
    : `<div class="empty"><b>${S.tasks.length ? "Nothing here" : "A clean slate"}</b>${S.tasks.length ? "No tasks match this filter." : "Tap ＋ to add the first task, or ask the Assistant to plan something."}</div>`;
  $$(".check", $("#list")).forEach((b) => (b.onclick = () => toggleDone(b.dataset.id)));
  $$(".t-body", $("#list")).forEach((b) => (b.onclick = () => openTask(b.dataset.id)));
  $$(".askbtn", $("#list")).forEach((b) => (b.onclick = () => openTaskChat(b.dataset.ask)));
}

function taskCard(x) {
  const done = x.status === "done";
  const due = dueLabel(x.due_date, done);
  const who = x.assigned_to ? nameOf(x.assigned_to) : null;
  const by = x.created_by && x.created_by !== S.user.id ? nameOf(x.created_by) : null;
  return `<div class="task ${done ? "done" : ""}">
    <button class="check p${x.priority}" data-id="${x.id}" aria-pressed="${done}" aria-label="${done ? "Mark not done" : "Mark done"}">✓</button>
    <div class="t-body" data-id="${x.id}">
      <div class="t-title">${esc(x.title)}</div>
      ${x.notes ? `<div class="t-notes">${esc(x.notes)}</div>` : ""}
      <div class="meta">
        ${due ? `<span class="tag due ${due.cls}">${esc(due.text)}</span>` : ""}
        ${x.project ? `<span class="tag proj">${esc(x.project)}</span>` : ""}
        ${who ? `<span class="tag">→ ${esc(who)}</span>` : ""}
        ${by ? `<span class="tag">added by ${esc(by)}</span>` : ""}
      </div></div>
    <button class="askbtn" data-ask="${x.id}" aria-label="Ask AI about this task">✦</button></div>`;
}

async function toggleDone(id) {
  const t = S.tasks.find((x) => x.id === id);
  if (!t) return;
  const done = t.status !== "done";
  t.status = done ? "done" : "todo"; // optimistic
  t.completed_at = done ? new Date().toISOString() : null;
  renderTasks();
  const { error } = await sb.from("tasks").update({ status: t.status, completed_at: t.completed_at }).eq("id", id);
  if (error) { toast(error.message); await loadTasks(); renderTasks(); }
}

function openTask(id, prefill) {
  const t = id ? S.tasks.find((x) => x.id === id) : null;
  S.editing = t;
  const v = t || prefill || {};
  let pri = v.priority || 2;
  const projects = [...new Set(S.tasks.map((x) => x.project).filter(Boolean))];
  const dlg = $("#taskDlg");
  dlg.innerHTML = `<form id="tf">
    <h2>${t ? "Edit task" : "New task"}</h2>
    <label for="f-title">Task</label>
    <input id="f-title" required maxlength="200" value="${esc(v.title || "")}" placeholder="What needs doing?">
    <label for="f-notes">Notes & next steps</label>
    <textarea id="f-notes" maxlength="2000">${esc(v.notes || "")}</textarea>
    <div class="row2">
      <div><label for="f-due">Due date</label><input id="f-due" type="date" value="${esc(v.due_date || "")}"></div>
      <div><label for="f-proj">Project</label><input id="f-proj" list="projlist" maxlength="60" value="${esc(v.project || "")}" placeholder="Optional"><datalist id="projlist">${projects.map((p) => `<option value="${esc(p)}">`).join("")}</datalist></div>
    </div>
    <label>Priority</label>
    <div class="seg" id="seg">${[1, 2, 3].map((n) => `<button type="button" data-p="${n}" aria-pressed="${n === pri}">${PRI[n]}</button>`).join("")}</div>
    <label for="f-who">Assigned to</label>
    <select id="f-who"><option value="">Anyone</option>${S.members.map((m) => `<option value="${m.user_id}" ${v.assigned_to === m.user_id ? "selected" : ""}>${esc(m.display_name)}</option>`).join("")}</select>
    ${t ? `<button type="button" class="btn" id="askai" style="width:100%;margin-top:16px">✦ Ask AI about this task</button>` : ""}
    <div class="err" id="tErr"></div>
    <div class="actions">
      ${t ? `<button type="button" class="btn danger" id="del">Delete</button>` : ""}
      <button type="button" class="btn" id="cancel">Cancel</button>
      <button type="submit" class="btn primary">Save</button>
    </div></form>`;
  $$("#seg button", dlg).forEach((b) => (b.onclick = () => {
    pri = Number(b.dataset.p);
    $$("#seg button", dlg).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  }));
  $("#cancel", dlg).onclick = () => dlg.close();
  if (t) {
    $("#askai", dlg).onclick = () => { dlg.close(); openTaskChat(t.id); };
    $("#del", dlg).onclick = async () => {
      if (!confirm("Delete this task?")) return;
      const { error } = await sb.from("tasks").delete().eq("id", t.id);
      if (error) return ($("#tErr", dlg).textContent = error.message);
      try { localStorage.removeItem("tchat:" + t.id); } catch { /* ignore */ }
      dlg.close();
      await loadTasks(); renderTasks();
    };
  }
  $("#tf", dlg).onsubmit = async (e) => {
    e.preventDefault();
    const row = {
      title: $("#f-title", dlg).value.trim(),
      notes: $("#f-notes", dlg).value.trim() || null,
      due_date: $("#f-due", dlg).value || null,
      project: $("#f-proj", dlg).value.trim() || null,
      priority: pri,
      assigned_to: $("#f-who", dlg).value || null,
    };
    const q = t ? sb.from("tasks").update(row).eq("id", t.id) : sb.from("tasks").insert(row);
    const { error } = await q;
    if (error) return ($("#tErr", dlg).textContent = error.message);
    dlg.close();
    await loadTasks(); renderTasks();
    toast(t ? "Saved" : "Task added");
  };
  dlg.showModal();
}

/* ============================================================
   AI assistant
   ============================================================ */
const QUICK = [
  "What should I focus on today?",
  "Review my deadlines and flag problems",
  "Break my biggest task into steps",
  "Find a product for me…",
];

function renderChatView() {
  $("#main").innerHTML = `<div class="chat">
    <div class="msgs" id="msgs"></div>
    <div class="quick" id="quick">${QUICK.map((q) => `<button class="chip" type="button">${esc(q)}</button>`).join("")}</div>
    <form class="composer" id="cf">
      <textarea id="cin" rows="1" placeholder="Ask your project manager…" maxlength="2000"></textarea>
      <button class="btn primary" type="submit" id="send">Send</button>
    </form></div>`;
  $("#main").style.paddingBottom = "8px";
  const cin = $("#cin");
  cin.oninput = () => { cin.style.height = "auto"; cin.style.height = Math.min(cin.scrollHeight, 120) + "px"; };
  $$("#quick .chip").forEach((c, i) => (c.onclick = () => {
    if (i === 3) { cin.value = "Find me the best "; cin.focus(); } else { ask(QUICK[i]); }
  }));
  $("#cf").onsubmit = (e) => { e.preventDefault(); const v = cin.value.trim(); if (v) { cin.value = ""; cin.style.height = "auto"; ask(v); } };
  renderMsgs();
}

const PRICE_RE = /\b(price|buy|find|product|cost|cheap|best|link|order|amazon)\b/i;

function bubblesHTML(msgs, thinking) {
  return msgs.map((m, i) => {
    if (m.role === "user") return `<div class="bubble user">${esc(m.text)}</div>`;
    const src = (m.sources || []).length
      ? `<div class="sources">Sources${m.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`).join("")}</div>` : "";
    const note = m.grounded === false && m.checkPrices
      ? `<div class="note">Live web search wasn't available for this answer, so verify prices and links before buying.</div>` : "";
    const props = (m.tasks || []).length
      ? `<div>${m.tasks.map((t, j) => `<div class="proposal"><span>${esc(t.title)}<small>${[t.due_date, t.project, PRI[t.priority]].filter(Boolean).map(esc).join(" · ")}</small></span><button data-m="${i}" data-t="${j}" ${t.added ? "disabled" : ""}>${t.added ? "Added ✓" : "Add"}</button></div>`).join("")}${m.tasks.filter((t) => !t.added).length > 1 ? `<div class="proposal"><span>Add all ${m.tasks.length} tasks</span><button data-m="${i}" data-all="1">Add all</button></div>` : ""}</div>` : "";
    return `<div class="bubble ai ${m.error ? "typing" : ""}">${m.error ? esc(m.text) : md(m.text)}${props}${src}${note}</div>`;
  }).join("") + (thinking ? `<div class="bubble ai typing">Thinking…</div>` : "");
}

function renderMsgs() {
  const box = $("#msgs");
  if (!box) return;
  if (!S.chat.length) {
    box.innerHTML = `<div class="empty"><b>Your project manager</b>It can see your shared task list. Ask it to prioritise, plan, spot deadline clashes, or research a product. For help with one task, tap the ✦ on that task.</div>`;
    return;
  }
  box.innerHTML = bubblesHTML(S.chat, S.thinking);
  $$("button[data-m]", box).forEach((b) => (b.onclick = () =>
    addProposals(S.chat, "chat", Number(b.dataset.m), b.dataset.all ? null : Number(b.dataset.t), null, renderMsgs)));
  box.scrollTop = box.scrollHeight;
}

// one call to the AI function; `prior` = earlier messages of THIS conversation only
async function callAI(message, prior) {
  const history = prior.filter((m) => !m.error).map((m) => ({ role: m.role === "user" ? "user" : "model", text: m.text }));
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/ai`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}`, apikey: cfg.SUPABASE_ANON_KEY },
    body: JSON.stringify({ message, history, today: todayStr(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

const aiMsg = (data, asked) => ({
  role: "model", text: data.reply || "(no reply)", tasks: data.tasks || [], sources: data.sources || [],
  grounded: data.grounded, checkPrices: PRICE_RE.test(asked),
});

async function ask(text) {
  if (S.thinking) return;
  const prior = S.chat.slice();
  S.chat.push({ role: "user", text });
  S.thinking = true;
  renderMsgs();
  $("#send") && ($("#send").disabled = true);
  try {
    S.chat.push(aiMsg(await callAI(text, prior), text));
  } catch (e) {
    S.chat.push({ role: "model", text: e.message || "Something went wrong.", error: true });
  }
  S.thinking = false;
  S.chat = S.chat.slice(-40);
  store.set("chat", S.chat);
  renderMsgs();
  $("#send") && ($("#send").disabled = false);
}

async function addProposals(msgs, key, mi, ti, defaults, rerender) {
  const m = msgs[mi];
  const picks = ti === null ? m.tasks.filter((t) => !t.added) : [m.tasks[ti]];
  const rows = picks.map((t) => ({
    title: t.title, notes: t.notes || null, due_date: t.due_date || null,
    priority: t.priority || 2, project: t.project || defaults?.project || null,
  }));
  const { error } = await sb.from("tasks").insert(rows);
  if (error) return toast(error.message);
  picks.forEach((t) => (t.added = true));
  store.set(key, msgs);
  rerender();
  await loadTasks();
  renderTasks();
  toast(`${rows.length} task${rows.length > 1 ? "s" : ""} added`);
}

/* ---------- per-task chat ---------- */
const TQUICK = ["Break this into steps", "What's my next action?", "Research this for me", "Find products for this"];
let TC = null; // the open task chat: { id, msgs, thinking }

function taskContext(t) {
  const who = t.assigned_to ? nameOf(t.assigned_to) : "anyone";
  return `[The user is asking about ONE specific task. Focus on it unless they ask otherwise.
Task: ${t.title}
Notes: ${(t.notes || "none").slice(0, 400)}
Due: ${t.due_date || "no due date"} | Priority: ${PRI[t.priority]} | Project: ${t.project || "none"} | Assigned to: ${who} | Status: ${t.status === "done" ? "done" : "open"}]

`;
}

function renderTMsgs() {
  const box = $("#tmsgs");
  if (!box || !TC) return;
  const chat = TC;
  const t = S.tasks.find((x) => x.id === chat.id);
  if (!chat.msgs.length) {
    box.innerHTML = `<div class="empty"><b>Ask about this task</b>It knows the notes, due date and priority. This chat is saved on this phone, one per task.</div>`;
    return;
  }
  box.innerHTML = bubblesHTML(chat.msgs, chat.thinking);
  $$("button[data-m]", box).forEach((b) => (b.onclick = () =>
    addProposals(chat.msgs, "tchat:" + chat.id, Number(b.dataset.m), b.dataset.all ? null : Number(b.dataset.t), { project: t?.project }, renderTMsgs)));
  box.scrollTop = box.scrollHeight;
}

async function askTask(text) {
  const chat = TC;
  if (!chat || chat.thinking) return;
  const t = S.tasks.find((x) => x.id === chat.id);
  if (!t) return;
  const prior = chat.msgs.slice();
  chat.msgs.push({ role: "user", text });
  chat.thinking = true;
  if (TC === chat) renderTMsgs();
  $("#tsend") && ($("#tsend").disabled = true);
  try {
    chat.msgs.push(aiMsg(await callAI(taskContext(t) + text, prior), text));
  } catch (e) {
    chat.msgs.push({ role: "model", text: e.message || "Something went wrong.", error: true });
  }
  chat.thinking = false;
  chat.msgs = chat.msgs.slice(-30);
  store.set("tchat:" + chat.id, chat.msgs);
  if (TC === chat) { renderTMsgs(); $("#tsend") && ($("#tsend").disabled = false); }
}

function openTaskChat(id) {
  const t = S.tasks.find((x) => x.id === id);
  if (!t) return;
  TC = { id, msgs: store.get("tchat:" + id, []), thinking: false };
  const dlg = $("#chatDlg");
  const due = dueLabel(t.due_date, t.status === "done");
  dlg.className = "chatdlg";
  dlg.innerHTML = `
    <div class="tc-head"><h2>✦ ${esc(t.title)}</h2><button class="iconbtn" id="tcx" aria-label="Close">✕</button></div>
    <div class="tc-sub">${[due && due.text, t.project, PRI[t.priority] + " priority"].filter(Boolean).map(esc).join(" · ")}</div>
    <div class="msgs tc-msgs" id="tmsgs"></div>
    <div class="quick">${TQUICK.map((q) => `<button class="chip" type="button">${esc(q)}</button>`).join("")}</div>
    <form class="composer" id="tcf">
      <textarea id="tin" rows="1" placeholder="Ask about this task…" maxlength="1500"></textarea>
      <button class="btn primary" type="submit" id="tsend">Send</button>
    </form>
    <button class="linkbtn" id="tclear" type="button">Clear this chat</button>`;
  $("#tcx", dlg).onclick = () => dlg.close();
  dlg.onclose = () => { TC = null; };
  const tin = $("#tin", dlg);
  tin.oninput = () => { tin.style.height = "auto"; tin.style.height = Math.min(tin.scrollHeight, 110) + "px"; };
  $$(".quick .chip", dlg).forEach((c, i) => (c.onclick = () => askTask(TQUICK[i])));
  $("#tcf", dlg).onsubmit = (e) => {
    e.preventDefault();
    const v = tin.value.trim();
    if (v) { tin.value = ""; tin.style.height = "auto"; askTask(v); }
  };
  $("#tclear", dlg).onclick = () => {
    if (!TC || !confirm("Clear this task's chat?")) return;
    TC.msgs = [];
    store.set("tchat:" + id, []);
    renderTMsgs();
  };
  renderTMsgs();
  dlg.showModal();
}

/* ============================================================
   settings + notifications
   ============================================================ */
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

const b64ToU8 = (b64) => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
};

// navigator.serviceWorker.ready never resolves if registration failed, so don't wait forever
const swReady = () => Promise.race([
  navigator.serviceWorker.ready,
  new Promise((_, rej) => setTimeout(() => rej(new Error("The background service isn't ready yet. Reload the app and try again.")), 4000)),
]);

async function currentSub() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await swReady();
  return reg.pushManager.getSubscription();
}

async function enablePush(hour) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("This browser doesn't support notifications.");
  if (isIOS && !isStandalone) throw new Error("On iPhone: tap Share → Add to Home Screen, open the app from the home screen, then turn this on.");
  if (!cfg.VAPID_PUBLIC_KEY || cfg.VAPID_PUBLIC_KEY.includes("YOUR_")) throw new Error("VAPID key missing in config.js.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications were blocked. Allow them in your phone's settings for this app.");
  const reg = await swReady();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(cfg.VAPID_PUBLIC_KEY) });
  const j = sub.toJSON();
  const { error } = await sb.from("push_subscriptions").upsert({
    user_id: S.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone, digest_hour: hour,
  }, { onConflict: "endpoint" });
  if (error) throw error;
}

async function disablePush() {
  const sub = await currentSub();
  if (!sub) return;
  await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
  await sub.unsubscribe();
}

async function openSettings() {
  const dlg = $("#setDlg");
  const sub = await currentSub().catch(() => null);
  let hour = 8;
  if (sub) {
    const { data } = await sb.from("push_subscriptions").select("digest_hour").eq("endpoint", sub.endpoint).maybeSingle();
    if (data) hour = data.digest_hour;
  }
  const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === hour ? "selected" : ""}>${new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" })}</option>`).join("");
  const iosHint = isIOS && !isStandalone;
  dlg.innerHTML = `
    <h2>Settings</h2>
    <label>Invite code, share with your wife</label>
    <div class="codebox"><code>${esc(S.house.invite_code)}</code><button class="btn" id="share" style="flex:none">Share</button></div>
    <p class="hint">She signs up on this same site, then chooses "Join with an invite code".</p>

    <div class="section"><label>Your name</label>
      <div class="row2" style="grid-template-columns:1fr auto"><input id="nm" value="${esc(S.me.display_name)}" maxlength="40"><button class="btn" id="svnm" style="flex:none">Save</button></div></div>

    <div class="section"><label>Daily reminder on this phone</label>
      ${iosHint ? `<p class="hint" style="margin-top:0">iPhone needs the app on your Home Screen first: tap <b>Share</b> → <b>Add to Home Screen</b>, then open it from there.</p>` : ""}
      <div class="row2"><select id="hr">${hours}</select>
        <button class="btn ${sub ? "" : "primary"}" id="pushBtn">${sub ? "Turn off" : "Turn on"}</button></div>
      <p class="hint" id="pushState">${sub ? "On. You'll get one summary a day of overdue, today and tomorrow tasks, even when the app is closed." : "Off."}</p>
      ${sub ? `<div class="actions"><button class="btn" id="testBtn">Send a test notification</button></div>` : ""}
    </div>

    <div class="section actions"><button class="btn" id="so">Sign out</button><button class="btn primary" id="close">Done</button></div>`;
  $("#close", dlg).onclick = () => dlg.close();
  $("#so", dlg).onclick = () => { dlg.close(); sb.auth.signOut(); };
  $("#share", dlg).onclick = async () => {
    const msg = `Join our household in My Assistant: ${location.href.split("?")[0]}\nInvite code: ${S.house.invite_code}`;
    if (navigator.share) { try { await navigator.share({ text: msg }); } catch { /* cancelled */ } }
    else { try { await navigator.clipboard.writeText(msg); toast("Copied"); } catch { toast(S.house.invite_code); } }
  };
  $("#svnm", dlg).onclick = async () => {
    const v = $("#nm", dlg).value.trim();
    if (!v) return;
    const { error } = await sb.from("members").update({ display_name: v }).eq("user_id", S.user.id);
    if (error) return toast(error.message);
    S.me.display_name = v;
    await loadHouse(); renderTopbar(); renderTasks(); toast("Saved");
  };
  $("#hr", dlg).onchange = async (e) => {
    const s = await currentSub();
    if (s) await sb.from("push_subscriptions").update({ digest_hour: Number(e.target.value) }).eq("endpoint", s.endpoint);
  };
  $("#pushBtn", dlg).onclick = async () => {
    const btn = $("#pushBtn", dlg);
    btn.disabled = true;
    try {
      if (await currentSub()) await disablePush(); else await enablePush(Number($("#hr", dlg).value));
      dlg.close(); openSettings();
    } catch (e) {
      $("#pushState", dlg).textContent = e.message || String(e);
      btn.disabled = false;
    }
  };
  const test = $("#testBtn", dlg);
  if (test) test.onclick = async () => {
    test.disabled = true;
    try {
      const { data: { session } } = await sb.auth.getSession();
      const res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/send-reminders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}`, apikey: cfg.SUPABASE_ANON_KEY },
        body: JSON.stringify({ test: true }),
      });
      const d = await res.json().catch(() => ({}));
      toast(res.ok ? (d.sent ? "Sent. Check your notifications." : "No active subscription found") : (d.error || "Test failed"));
    } catch { toast("Test failed"); }
    test.disabled = false;
  };
  dlg.showModal();
}
