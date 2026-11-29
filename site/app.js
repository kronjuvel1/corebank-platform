// Sentimo showcase: in-browser simulations. Nothing here talks to a server.
"use strict";

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
// Files next to this script (the page itself may be served from another host).
const asset = (path) => new URL(path, (document.currentScript && document.currentScript.src) || location.href).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, reduceMotion ? Math.min(ms, 60) : ms));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/* ---------------------------------------------------------------- sound
   Optional chiptune-style blips made with the Web Audio API. Off until the visitor turns them on. */
const sfx = (() => {
  const btn = $("[data-sound]");
  let ctx = null;
  let on = false;
  try { on = localStorage.getItem("sound") === "on"; } catch {}
  const show = () => btn.setAttribute("aria-pressed", String(on));
  show();
  btn.addEventListener("click", () => {
    on = !on;
    show();
    try { localStorage.setItem("sound", on ? "on" : "off"); } catch {}
    if (on) play("coin");
  });
  // Each sound is a short list of [frequency Hz, duration s] notes.
  const SOUNDS = {
    coin: [[784, 0.06], [1175, 0.12]],
    replay: [[659, 0.07], [659, 0.07]],
    error: [[196, 0.12], [147, 0.18]],
    clear: [[523, 0.08], [659, 0.08], [784, 0.08], [1047, 0.2]],
    warn: [[440, 0.1], [349, 0.1], [440, 0.16]],
    crash: [[220, 0.06], [110, 0.14]],
  };
  function play(name) {
    if (!on) return;
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      let t = ctx.currentTime;
      for (const [freq, dur] of SOUNDS[name]) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "square";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.06, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + dur);
        t += dur;
      }
    } catch {}
  }
  return { play };
})();

const bump = (el) => { el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump"); };

/* ---------------------------------------------------------------- ledger
   Mirrors app/sentimo/ledger.py: integer centavos, Idempotency-Key replay (200),
   key reused with a different body (409), insufficient funds and invalid transfers (422). */
(() => {
  const root = $("[data-ledger]");
  const form = $("[data-transfer-form]", root);
  const keyEl = $("[data-key]", root);
  const log = $("[data-log]", root);
  const peso = (minor) => "₱" + (minor / 100).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  let accounts, byKey, nextId, key, last;
  const hud = { moved: $("[data-hud-moved]"), count: $("[data-hud-count]"), replays: $("[data-hud-replays]"), coins: $("[data-coins]") };
  let score;
  const drawHud = () => {
    hud.moved.textContent = peso(score.moved);
    hud.count.textContent = score.count;
    hud.replays.textContent = score.replays;
    hud.coins.textContent = String(score.count).padStart(2, "0");
  };
  const card = (id) => $(`[data-account="${id}"]`, root);
  const toast = (id, text, bad = false) => {
    const t = document.createElement("span");
    t.className = "toast" + (bad ? " bad" : "");
    t.textContent = text;
    card(id).append(t);
    setTimeout(() => t.remove(), 1900);
  };
  const shake = (id) => { const c = card(id); c.classList.remove("shake"); void c.offsetWidth; c.classList.add("shake"); };
  const popCoin = (id) => {
    if (reduceMotion) return;
    const img = document.createElement("img");
    img.src = asset("coin.svg");
    img.alt = "";
    img.className = "pop-coin coin";
    card(id).append(img);
    setTimeout(() => img.remove(), 950);
  };
  const newKey = () => "tx-" + (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(16).slice(2) + Date.now().toString(16)).slice(0, 18);
  const setKey = (k) => { key = k; keyEl.textContent = k; };

  function reset() {
    accounts = { 1: { name: "Ana", balance: 100000 }, 2: { name: "Ben", balance: 50000 } };
    byKey = new Map();
    nextId = 1;
    last = null;
    score = { moved: 0, count: 0, replays: 0 };
    drawHud();
    setKey(newKey());
    render();
    log.innerHTML = `<li class="log-empty">Send a transfer to see the request and the response.</li>`;
  }

  function render(changes = {}) {
    for (const id of [1, 2]) {
      const card = $(`[data-account="${id}"]`, root);
      const bal = accounts[id].balance;
      $("[data-balance]", card).textContent = peso(bal);
      $("[data-minor]", card).textContent = `${bal} centavos`;
      if (changes[id]) {
        const d = document.createElement("span");
        d.className = "delta " + (changes[id] < 0 ? "out" : "in");
        d.textContent = (changes[id] < 0 ? "−" : "+") + peso(Math.abs(changes[id]));
        $("[data-balance]", card).append(d);
        card.classList.add(changes[id] < 0 ? "flash-out" : "flash-in");
        setTimeout(() => card.classList.remove("flash-out", "flash-in"), 1400);
      }
    }
  }

  // The business rule, as in ledger.transfer()
  function transfer(k, from, to, amount) {
    const existing = byKey.get(k);
    if (existing) {
      const same = existing.from_account_id === from && existing.to_account_id === to && existing.amount_minor === amount;
      if (!same) return { status: 409, body: { detail: "Idempotency-Key was reused with a different request" } };
      return { status: 200, body: existing, replay: true };
    }
    if (from === to) return { status: 422, body: { detail: "cannot transfer to the same account" } };
    if (!(amount > 0)) return { status: 422, body: { detail: "amount must be positive" } };
    if (accounts[from].balance < amount) return { status: 422, body: { detail: "insufficient funds" } };
    accounts[from].balance -= amount;
    accounts[to].balance += amount;
    const record = { id: nextId++, idempotency_key: k, from_account_id: from, to_account_id: to, amount_minor: amount, currency: "PHP" };
    byKey.set(k, record);
    return { status: 201, body: record, moved: true };
  }

  function explain(res, from, to, amount) {
    const a = accounts[from].name, b = accounts[to].name;
    if (res.status === 201) return `Done. ${peso(amount)} moved from ${a} to ${b}, stored as ${amount} centavos.`;
    if (res.status === 200) return `Same key, same request: Sentimo returns the original transfer and moves nothing. No double charge.`;
    if (res.status === 409) return `Same key, different amount. That's a client bug, so Sentimo refuses instead of guessing.`;
    if (res.body.detail === "insufficient funds") return `${a} has only ${peso(accounts[from].balance)}. Rejected, and no balance changed.`;
    return `Rejected: ${res.body.detail}.`;
  }

  function send(k, from, to, amount) {
    const res = transfer(k, from, to, amount);
    const reqBody = { from_account_id: from, to_account_id: to, amount_minor: amount };
    const cls = res.status === 201 ? "s-ok" : res.status === 200 ? "s-replay" : "s-bad";
    const statusText = { 200: "200 OK (replay)", 201: "201 Created", 409: "409 Conflict", 422: "422 Unprocessable" }[res.status];
    const li = document.createElement("li");
    li.className = "call";
    li.innerHTML =
      `<div class="call-req"><b>POST /transfers</b>\nIdempotency-Key: ${esc(k)}\n${esc(JSON.stringify(reqBody))}</div>` +
      `<div class="call-res"><span class="status ${cls}">${statusText}</span>${esc(JSON.stringify(res.body))}</div>` +
      `<div class="call-why">${esc(explain(res, from, to, amount))}</div>`;
    $(".log-empty", log)?.remove();
    log.prepend(li);
    while (log.children.length > 5) log.lastElementChild.remove();
    if (res.moved) {
      last = { k, from, to, amount };
      render({ [from]: -amount, [to]: amount });
      score.moved += amount;
      score.count++;
      drawHud();
      bump(hud.moved); bump(hud.coins.parentElement);
      popCoin(to);
      sfx.play("coin");
    } else if (res.status === 200) {
      score.replays++;
      drawHud();
      bump(hud.replays);
      toast(to, "NO DOUBLE CHARGE");
      sfx.play("replay");
    } else {
      shake(from);
      toast(from, res.status === 409 ? "KEY CONFLICT" : "BLOCKED", true);
      sfx.play("error");
    }
    return res;
  }

  const readForm = () => {
    const [from, to] = form.elements.dir.value.split("-").map(Number);
    const amount = Math.round(parseFloat(form.elements.amount.value || "0") * 100);
    return { from, to, amount };
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const { from, to, amount } = readForm();
    send(key, from, to, amount);
  });
  $("[data-new-key]", root).addEventListener("click", () => setKey(newKey()));

  $$("[data-scenario]", root).forEach((b) =>
    b.addEventListener("click", () => {
      const s = b.dataset.scenario;
      if (s === "reset") return reset();
      if (s === "overdraw") {
        const { from, to } = readForm();
        const amount = accounts[from].balance + 100000;
        setKey(newKey());
        form.elements.amount.value = (amount / 100).toFixed(2);
        return send(key, from, to, amount);
      }
      if (!last) {
        // Nothing to retry yet: make a first transfer so the retry has something to replay.
        const { from, to, amount } = readForm();
        const res = send(key, from, to, amount);
        if (!res.moved) return;
      }
      if (s === "retry") return send(last.k, last.from, last.to, last.amount);
      if (s === "reuse") return send(last.k, last.from, last.to, 100);
    }),
  );

  reset();
})();

/* ---------------------------------------------------------------- locks */
(() => {
  const root = $("[data-locks]");
  const steps = $("[data-steps]", root);
  const playBtn = $("[data-play-locks]", root);
  const holder = (row) => $(`[data-row="${row}"] [data-holder]`, root);

  const SCRIPTS = {
    naive: [
      ["T1", "Ana pays Ben. Locks Ana's row first, because Ana is named first.", { 1: "t1" }],
      ["T2", "Ben pays Ana. Locks Ben's row first, because Ben is named first.", { 2: "t2" }],
      ["T1", "Needs Ben's row too, but T2 holds it. T1 waits.", {}],
      ["T2", "Needs Ana's row too, but T1 holds it. T2 waits.", {}],
      ["", "Deadlock. Each transfer waits for the other forever. PostgreSQL has to cancel one of them, and that customer sees an error.", { 1: "dead", 2: "dead" }, "bad"],
    ],
    ordered: [
      ["T1", "Ana pays Ben. Locks the lowest account ID first: Ana's row (1).", { 1: "t1" }],
      ["T2", "Ben pays Ana. Also starts with the lowest ID, Ana's row. T1 holds it, so T2 waits its turn.", {}],
      ["T1", "Locks Ben's row, moves the money and commits. Both rows are released.", { 2: "t1" }],
      ["T2", "Now locks Ana's row, then Ben's row.", { 1: "t2", 2: "t2" }, null, { before: { 1: "free", 2: "free" } }],
      ["", "T2 moves the money and commits. Both transfers succeed, one after the other, with no deadlock possible.", { 1: "free", 2: "free" }, "good"],
    ],
  };

  const setHolder = (row, v) => {
    const el = holder(row);
    el.className = "holder" + (v === "free" ? "" : " " + v);
    el.textContent = v === "free" ? "free" : v === "dead" ? "stuck" : `locked by ${v.toUpperCase()}`;
  };

  let running = false;
  async function play() {
    if (running) return;
    running = true;
    playBtn.disabled = true;
    const mode = $("input[name=lockmode]:checked", root).value;
    steps.innerHTML = "";
    setHolder(1, "free");
    setHolder(2, "free");
    for (const [who, text, locks, end, extra] of SCRIPTS[mode]) {
      await sleep(steps.children.length ? 1100 : 150);
      if (extra?.before) for (const [r, v] of Object.entries(extra.before)) setHolder(r, v);
      for (const [r, v] of Object.entries(locks)) setHolder(r, v);
      const li = document.createElement("li");
      li.innerHTML = who
        ? `<span class="who">${who}</span><span>${esc(text)}</span>`
        : `<span></span><span class="end ${end}">${esc(text)}</span>`;
      steps.append(li);
    }
    playBtn.textContent = "Play again";
    playBtn.disabled = false;
    running = false;
  }
  playBtn.addEventListener("click", play);
  $$("input[name=lockmode]", root).forEach((r) => r.addEventListener("change", () => {
    steps.innerHTML = "";
    setHolder(1, "free");
    setHolder(2, "free");
    playBtn.textContent = "Play";
  }));
})();

/* ---------------------------------------------------------------- pipeline */
(() => {
  const root = $("[data-pipeline]");
  const term = $("[data-term]", root);
  const runBtn = $("[data-run]", root);
  const approveBtn = $("[data-approve]", root);
  const status = $("[data-pipe-status]", root);
  const banner = $("[data-banner]", root);
  const showBanner = (text, cls = "") => {
    banner.hidden = true;
    void banner.offsetWidth;
    banner.textContent = text;
    banner.className = "banner " + cls;
    banner.hidden = false;
    setTimeout(() => (banner.hidden = true), 2900);
  };

  const sha = "4f2c9a1";
  const STAGES = {
    ci: [
      ["lint", "Lint and unit tests", "ruff, pytest with an 80% coverage gate"],
      ["iac", "Infrastructure checks", "hadolint, terraform validate, kubeconform, Ansible syntax"],
      ["build", "Build the container image", "multi-stage, non-root"],
      ["scan", "Security scan", "Trivy blocks fixable high and critical CVEs"],
      ["e2e", "Test on a throwaway cluster", "kind, deploy, load test, check metrics"],
      ["publish", "Publish the image", "GHCR, tagged with the commit SHA"],
    ],
    cd: [
      ["approve", "Approval", "a reviewer signs off on production"],
      ["rollout", "Roll out to AWS", "zero downtime: new pods must be ready first"],
      ["smoke", "Smoke test", "readiness check and the running version"],
      ["rollback", "Automatic rollback", "runs only if the rollout or smoke test fails"],
    ],
  };

  // Terminal output per stage. [class, text]
  const OUT = {
    lint: [["cmd", "$ ruff check . && ruff format --check ."], ["ok", "All checks passed!"], ["cmd", "$ pytest --cov=sentimo --cov-fail-under=80"], ["ok", "10 passed. Coverage gate met."]],
    iac: [["cmd", "$ hadolint app/Dockerfile"], ["ok", "no errors"], ["cmd", "$ terraform validate"], ["ok", "Success! The configuration is valid."], ["cmd", "$ kubectl kustomize k8s/overlays/prod | kubeconform -strict"], ["ok", "dev and prod overlays valid for Kubernetes 1.31"], ["cmd", "$ ansible-playbook --syntax-check site.yml"], ["ok", "playbook: site.yml"]],
    build: [["cmd", `$ docker build app -t sentimo-api:ci --build-arg APP_VERSION=${sha}`], ["ok", "image built"]],
    scan_pass: [["cmd", "$ trivy image --severity CRITICAL,HIGH --ignore-unfixed --exit-code 1 sentimo-api:ci"], ["ok", "0 fixable HIGH or CRITICAL vulnerabilities"]],
    scan_fail: [["cmd", "$ trivy image --severity CRITICAL,HIGH --ignore-unfixed --exit-code 1 sentimo-api:ci"], ["bad", "1 CRITICAL vulnerability with a fix available (simulated)"], ["bad", "Error: exit code 1"], ["dim", "The image is never published. Dependabot opens a pull request with the fixed version."]],
    e2e: [["cmd", "$ kind create cluster --name sentimo-ci"], ["cmd", "$ kubectl apply -k k8s/overlays/dev"], ["ok", "deployment \"sentimo-api\" successfully rolled out"], ["cmd", "$ python3 scripts/loadgen.py --seconds 20 --accounts 10"], ["cmd", "$ curl -fsS localhost:8000/metrics | grep sentimo_transfers_total"], ["ok", 'sentimo_transfers_total{outcome="success"} found']],
    publish: [["cmd", `$ docker push ghcr.io/kronjuvel1/sentimo-api:${sha}`], ["ok", "pushed"]],
    approve: [["head", `deploy.yml, image ${sha}`], ["warn", "Waiting for a reviewer to approve the production environment…"]],
    rollout: [["cmd", "$ kubectl apply -k k8s/overlays/prod"], ["cmd", "$ kubectl -n sentimo rollout status deployment/sentimo-api"], ["ok", "deployment \"sentimo-api\" successfully rolled out"]],
    smoke_pass: [["cmd", "$ curl -fsS localhost:8000/readyz"], ["ok", '{"status":"ready"}'], ["cmd", `$ curl -fsS localhost:8000/version | grep ${sha}`], ["ok", `{"version":"${sha}","env":"prod"}`]],
    smoke_fail: [["cmd", "$ curl -fsS localhost:8000/readyz"], ["bad", "curl: (22) The requested URL returned error: 503"], ["bad", "Error: smoke test failed (simulated broken release)"]],
    rollback: [["warn", "Deployment failed. Rolling back to the previous version."], ["cmd", "$ kubectl -n sentimo rollout undo deployment/sentimo-api"], ["ok", "deployment \"sentimo-api\" rolled back"], ["dim", "The previous version is serving again, without anyone being paged."]],
  };

  const lists = { ci: $('[data-stages="ci"]', root), cd: $('[data-stages="cd"]', root) };
  const stageEl = {};
  let n = 0;
  for (const [group, items] of Object.entries(STAGES)) {
    for (const [id, name, sub] of items) {
      n++;
      const li = document.createElement("li");
      li.className = "stage";
      li.innerHTML = `<span class="dot">${n}</span><span class="name">${esc(name)}<small>${esc(sub)}</small></span><span class="state">queued</span>`;
      lists[group].append(li);
      stageEl[id] = li;
    }
  }
  const setStage = (id, cls, text) => {
    const el = stageEl[id];
    el.className = "stage " + cls;
    $(".state", el).textContent = text;
    const dot = $(".dot", el);
    dot.textContent = cls === "passed" ? "✓" : cls === "failed" ? "✕" : cls === "rollback-ran" ? "↺" : String(Object.keys(stageEl).indexOf(id) + 1);
  };

  const print = async (lines) => {
    for (const [cls, text] of lines) {
      const span = document.createElement("span");
      span.className = "t-" + cls;
      span.textContent = text + "\n";
      term.append(span);
      term.scrollTop = term.scrollHeight;
      await sleep(cls === "cmd" ? 380 : 220);
    }
  };
  const say = (text, cls = "") => { status.textContent = text; status.className = "pipe-status " + cls; };

  let running = false;
  async function run() {
    if (running) return;
    running = true;
    runBtn.disabled = true;
    $$("input[name=scenario]", root).forEach((r) => (r.disabled = true));
    const scenario = $("input[name=scenario]:checked", root).value;
    term.innerHTML = "";
    banner.hidden = true;
    say("");
    Object.keys(stageEl).forEach((id) => setStage(id, "", "queued"));

    await print([["head", `ci.yml, commit ${sha} "Add transfer history endpoint"`]]);
    let stopped = false;
    for (const [id] of STAGES.ci) {
      setStage(id, "running", "running");
      await sleep(450);
      if (id === "scan" && scenario === "cve") {
        await print(OUT.scan_fail);
        setStage(id, "failed", "failed");
        stopped = true;
        break;
      }
      await print(OUT[id === "scan" ? "scan_pass" : id]);
      setStage(id, "passed", "passed");
    }

    if (stopped) {
      for (const [id] of [...STAGES.ci, ...STAGES.cd]) if (stageEl[id].classList.length === 1) setStage(id, "skipped", "skipped");
      say("Blocked before publishing. Production never saw the vulnerable image.", "bad");
      showBanner("BLOCKED!", "bad");
      sfx.play("error");
      return finish();
    }

    // Approval: wait for the visitor to press the button, like a real reviewer.
    setStage("approve", "waiting", "waiting");
    await print(OUT.approve);
    say("Your turn: approve the production deploy.", "warn");
    approveBtn.hidden = false;
    approveBtn.focus();
    await new Promise((resolve) => approveBtn.addEventListener("click", resolve, { once: true }));
    approveBtn.hidden = true;
    await print([["ok", "Approved."]]);
    setStage("approve", "passed", "approved");

    setStage("rollout", "running", "running");
    await sleep(450);
    await print(OUT.rollout);
    setStage("rollout", "passed", "passed");

    setStage("smoke", "running", "running");
    await sleep(450);
    if (scenario === "broken") {
      await print(OUT.smoke_fail);
      setStage("smoke", "failed", "failed");
      setStage("rollback", "running", "running");
      await sleep(400);
      await print(OUT.rollback);
      setStage("rollback", "rollback-ran", "rolled back");
      say("The release failed its smoke test and rolled itself back.", "warn");
      showBanner("SAVED BY ROLLBACK", "warn");
      sfx.play("warn");
    } else {
      await print(OUT.smoke_pass);
      setStage("smoke", "passed", "passed");
      setStage("rollback", "skipped", "not needed");
      await print([["ok", `Version ${sha} is live in production.`]]);
      say("Shipped. Tested, scanned, approved and verified.", "good");
      showBanner("STAGE CLEAR!");
      sfx.play("clear");
    }
    finish();
  }
  function finish() {
    running = false;
    runBtn.disabled = false;
    runBtn.textContent = "Run it again";
    $$("input[name=scenario]", root).forEach((r) => (r.disabled = false));
  }
  runBtn.addEventListener("click", run);
})();

/* ---------------------------------------------------------------- runtime */
(() => {
  const root = $("[data-runtime]");
  const list = $("[data-pods]", root);
  const served = $("[data-served]", root);
  const failed = $("[data-failed]", root);
  const readyEl = $("[data-ready]", root);
  const msg = $("[data-runtime-msg]", root);
  const hpa = $("[data-hpa]", root);
  const crashBtn = $("[data-crash]", root);
  const spikeBtn = $("[data-spike]", root);

  const rs = "7c9f5d";
  const suffix = () => Math.random().toString(36).slice(2, 7);
  const pods = [];
  let total = 0, failures = 0, rr = 0, spiking = false;

  const add = (state = "ready") => {
    const pod = { name: `sentimo-api-${rs}-${suffix()}`, state, count: 0, el: document.createElement("li") };
    pods.push(pod);
    list.append(pod.el);
    draw(pod);
    return pod;
  };
  const LABEL = { ready: "Ready", starting: "Starting, running health checks", crashed: "Crashed, removed from traffic", terminating: "Shutting down gracefully" };
  const draw = (p) => {
    p.el.className = "pod " + p.state;
    p.el.innerHTML = `<span class="pod-state">${LABEL[p.state]}</span>${esc(p.name)}<br><span class="pod-count">${reqs(p.count)}</span>`;
  };
  const reqs = (n) => `${n.toLocaleString()} request${n === 1 ? "" : "s"}`;
  const remove = (p) => { p.el.remove(); pods.splice(pods.indexOf(p), 1); };
  const ready = () => pods.filter((p) => p.state === "ready");
  const live = () => pods.filter((p) => p.state === "ready" || p.state === "starting");

  async function boot(p, ms = 2600) {
    await sleep(ms);
    if (!pods.includes(p)) return;
    p.state = "ready";
    draw(p);
  }

  add(); add();

  // Traffic: round-robin across Ready pods only, like the Service and readiness probe.
  function tick() {
    const r = ready();
    if (r.length) {
      const p = r[rr++ % r.length];
      p.count++;
      total++;
      $(".pod-count", p.el).textContent = reqs(p.count);
      if (!reduceMotion) { p.el.classList.add("hit"); setTimeout(() => p.el.classList.remove("hit"), 120); }
    } else {
      failures++;
    }
    served.textContent = total.toLocaleString();
    failed.textContent = failures;
    readyEl.textContent = r.length;
    setTimeout(tick, spiking ? 90 : 320);
  }

  // Only run traffic while the section is on screen.
  let started = false;
  new IntersectionObserver(([e]) => { if (e.isIntersecting && !started) { started = true; tick(); } }).observe(root);

  crashBtn.addEventListener("click", async () => {
    const r = ready();
    if (r.length < 2) { msg.textContent = "Wait for the replacement pod to be ready first."; return; }
    const victim = r[Math.floor(Math.random() * r.length)];
    victim.state = "crashed";
    draw(victim);
    sfx.play("crash");
    msg.textContent = "A pod crashed. Its readiness check fails, so traffic goes only to the healthy pods. No request is lost.";
    await sleep(1400);
    remove(victim);
    const fresh = add("starting");
    msg.textContent = "Kubernetes starts a replacement. It gets traffic only after its startup and readiness checks pass.";
    await boot(fresh);
    msg.textContent = "Back to full strength. Users never noticed: every request was served.";
    sfx.play("coin");
  });

  spikeBtn.addEventListener("click", async () => {
    if (spiking) return;
    spiking = true;
    spikeBtn.disabled = true;
    msg.textContent = "Traffic jumps. CPU passes the autoscaler's 70% target.";
    hpa.textContent = "autoscaler: CPU over 70%, scaling up";
    await sleep(1500);
    const target = Math.min(6, live().length + 2);
    const fresh = [];
    while (live().length < target) fresh.push(add("starting"));
    msg.textContent = `The autoscaler adds pods, up to ${target}. New pods join once their checks pass.`;
    await Promise.all(fresh.map((p, i) => boot(p, 2200 + i * 500)));
    hpa.textContent = `autoscaler: ${ready().length} pods handling the spike`;
    await sleep(4500);
    spiking = false;
    msg.textContent = "Traffic settles. The autoscaler scales back down, and extra pods finish their requests before stopping.";
    hpa.textContent = "autoscaler: scaling down";
    const extra = ready().slice(2);
    extra.forEach((p) => { p.state = "terminating"; draw(p); });
    await sleep(2000);
    extra.forEach(remove);
    hpa.textContent = "autoscaler: 2 to 6 pods";
    msg.textContent = "Back to two pods. Not one request failed.";
    sfx.play("clear");
    spikeBtn.disabled = false;
  });
})();
