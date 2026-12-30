// Chunk Sound Pad MVP — ported from Shiene1010/ayoung-ilgchunksoundpad src/routes/index.tsx
// Static, no build. Browser-native Web Speech + Web Audio only.
"use strict";

// 내장 문장 없음(폴더 우선). 첫 실행은 비어 있음 → [표현 가져오기]로 로드
const SENTENCES = [];

const COMMAND_TEXT = { idle: "Let's play it now", tts: "재생 중입니다", train: "Let's train it now", stt: "문장을 소리 내어 말해보세요", mastered: "아래 5가지 톤을 눌러보세요" };
const LABELS = { idle: "학습자 명령어 듣기 대기중...", tts: "티티엣이 말한다...", train: "뒤에서부터 소리를 잇는 중...", stt: "안 보고 말하기 테스트 중...", mastered: "여섯 번의 소리가 연결됐어요" };
const VIEW_TITLES = { listen: "듣기연습", form: "폼", history: "기록", me: "내정보" };
const PATTERNS = [
  { command: "play", pattern: /\b(pl[ae]y|플레이|pray|plei)\b/ },
  { command: "train", pattern: /\b(tr[ae]in|트레인|drain|crain)\w*\b/ },
  { command: "test", pattern: /\b(te[sz]t|테스트|taste|text)\w*\b/ },
];
const WHISPERS = ["One", "Two", "Three", "Four", "Five", "Six"];

const state = { mode: "idle", pass: 0, step: null, tone: null, sentence: 0, audioReady: false, listening: false, fallback: false, started: false, guided: false, noTts: false, didPlay: false, didTrain: false, view: "listen", slow: false, guideVoice: true, checking: false };
let audioCtx = null;
let rec = null;
let restarting = false;
// 에러 카운터: 연속 무음·네트워크 실패가 임계를 넘으면 수동 모드로 전환
const err = { nospeech: 0, net: 0 };
// TTS 자기 목소리 오인식 방지: 앱이 말한 단어는 패스로 치지 않음
const SELF_VOICE = ["one", "two", "three", "four", "five", "six", "well done", "well done you did it"];
// 분석은 수업을 깨지 않는다: 원본 Lovable과 동일 속성·이벤트
// 북극성 지표 저장소 (기록 탭 재료): firstPassAt, totalPasses, sessions
function trackEvent(name, params) {
  if (typeof window === "undefined") return;
  try { window.gtag && window.gtag("event", name, params || {}); } catch { /* noop */ }
}
const STATS_KEY = "cspm-stats-v1";
const PROG_KEY = "cspm-progress-v1";
let PROG = {};
try { PROG = JSON.parse(localStorage.getItem(PROG_KEY)) || {}; } catch { PROG = {}; }
function progKey() { const s = S(); return (s && s.id) || ("ix" + state.sentence); }
function saveProg() {
  const prev = PROG[progKey()] || {};
  PROG[progKey()] = {
    pass: state.pass, didPlay: state.didPlay, didTrain: state.didTrain,
    completedAt: prev.completedAt || (state.pass >= 6 ? new Date().toISOString() : undefined),
  };
  try { localStorage.setItem(PROG_KEY, JSON.stringify(PROG)); } catch { /* noop */ }
}
function loadProg() {
  const p = PROG[progKey()] || { pass: 0, didPlay: false, didTrain: false };
  state.pass = p.pass || 0; state.didPlay = !!p.didPlay; state.didTrain = !!p.didTrain;
}
const PACKS_KEY = "cspm-packs-v1";
function loadStats() { try { return JSON.parse(localStorage.getItem(STATS_KEY)) || {}; } catch { return {}; } }
function saveStats(s) { try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch { /* private mode */ } }
function loadPacks() { try { const p = JSON.parse(localStorage.getItem(PACKS_KEY)); return Array.isArray(p) ? p : []; } catch { return []; } }
function savePacks(p) { try { localStorage.setItem(PACKS_KEY, JSON.stringify(p)); } catch { /* private mode */ } }
let PACKS = [];
try { PACKS = loadPacks(); } catch { PACKS = []; }
const ALL = () => SENTENCES.concat(PACKS);

const $ = (id) => document.getElementById(id);
const S = () => ALL()[state.sentence] || { text: "", ipa: "", chunks: [], tones: [] };
// 베이스 컴포넌트: 모든 동적 뷰는 이 팩토리로 조립 (직접 createElement 금지)
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
const hasSentence = () => Boolean(S().text);
function needSentence() {
  if (hasSentence()) return false;
  showToast("표현을 먼저 가져오세요");
  showView("me");
  return true;
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function matchCommand(t) {
  const n = t.toLowerCase().replace(/[.,!?'"“”]/g, " ").replace(/\s+/g, " ").trim();
  for (const { command, pattern } of PATTERNS) if (pattern.test(n)) return command;
  return null;
}

async function ensureAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!audioCtx) audioCtx = new AC();
  if (audioCtx.state === "suspended") {
    // resume 무한 대기 방지 (제스처 미인정 환경 대비 1.5s 상한)
    try { await Promise.race([audioCtx.resume(), delay(1500)]); } catch { /* suspended 유지 */ }
  }
  state.audioReady = true;
  return audioCtx;
}

async function tone(freq, ms, vol = 0.12) {
  const ctx = await ensureAudio();
  if (!ctx) return;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = "sine"; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + ms / 1000);
  o.connect(g).connect(ctx.destination);
  o.start(); o.stop(ctx.currentTime + ms / 1000);
}

async function seq(freqs, ms, vol) {
  for (const f of freqs) { await tone(f, ms, vol); await delay(ms); }
}

async function heartbeat() {
  const ctx = await ensureAudio();
  if (!ctx) return;
  const o = ctx.createOscillator(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
  o.type = "sine"; o.frequency.value = 200; fl.type = "lowpass"; fl.frequency.value = 250;
  g.gain.setValueAtTime(0.11, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
  o.connect(fl).connect(g).connect(ctx.destination);
  o.start(); o.stop(ctx.currentTime + 0.06);
}

function speak(text, { pitch = 1, rate = 0.92, volume = 1 } = {}) {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    // 한글 안내는 한국어 음성으로, 영어 문장은 영어 음성으로
    u.lang = /[가-힣]/.test(text) ? "ko-KR" : "en-US";
    u.pitch = pitch; u.rate = rate; u.volume = volume;
    u.onend = () => resolve(); u.onerror = () => resolve();
    window.speechSynthesis.speak(u);
  });
}

async function requestMic() {
  // 시작 오버레이에서 1회: 명시적 권한 팝업으로 마이크 확보, 스트림은 즉시 반납
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return true;
  } catch {
    return false;
  }
}

async function startSession(skipMic = false) {
  await ensureAudio();
  state.noTts = !("speechSynthesis" in window);
  const granted = skipMic ? false : await requestMic();
  $("start-overlay").classList.add("hidden");
  state.started = true;
  const st0 = loadStats(); st0.sessions = (st0.sessions || 0) + 1; saveStats(st0);
  if (!granted) state.fallback = true;
  if (state.noTts) say("이 브라우저는 소리 재생이 안 돼요. 글을 보고 연습하세요.");
  else if (!granted) say("마이크가 안 돼서 버튼으로 인증하세요.");
  else say("준비됐어요. 아래 명령을 누르거나 직접 말해보세요");
  render();
  if (!state.guided && !state.noTts && state.guideVoice) {
    state.guided = true;
    if (granted) await speak("준비됐어요. 문장은 가려져 있어요. 먼저 소리로 들어보세요.");
    else await speak("마이크가 안 돼서 버튼으로 인증하세요.");
  }
}

function stopRec() {
  restarting = false;
  try { rec && rec.abort(); } catch { /* noop */ }
  rec = null;
}

function selectSentence(i) {
  if (i === state.sentence) return;
  saveProg();
  state.sentence = i;
  state.pass = 0; state.step = null; state.didPlay = false; state.didTrain = false;
  if (state.mode !== "idle") { stopRec(); state.mode = "idle"; }
  loadProg();
  render();
}

function showView(v) {
  state.view = v;
  const apply = () => render();
  if (document.startViewTransition) { try { document.startViewTransition(apply); return; } catch { /* fallback */ } }
  apply();
}

function render() {
  const isMastered = state.pass >= 6 || state.mode === "mastered";
  const empty = !hasSentence();
  $("view-title").textContent = VIEW_TITLES[state.view] || "듣기연습";
  document.querySelectorAll(".view").forEach((s) => s.classList.toggle("hidden", s.id !== "view-" + state.view));
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.view === state.view));
  const tb = $("tab-badge-listen");
  if (isMastered) { tb.textContent = "✓"; tb.classList.add("done"); tb.classList.remove("hidden"); }
  else if (state.pass > 0) { tb.textContent = state.pass + "/6"; tb.classList.remove("done"); tb.classList.remove("hidden"); }
  else tb.classList.add("hidden");
  if (state.view === "form") renderForm();
  if (state.view === "history") renderHistory();
  if (state.view === "me") renderMe();
  if (state.view !== "listen") return;
  renderSeg();
  const steps = backwardSteps();
  const stepInfo = state.mode === "train" && state.step !== null && steps[state.step]
    ? `뒤에서부터 연결 ${steps[state.step].step} · ${steps[state.step].hint}` : null;
  $("cmd-text").textContent = `“${COMMAND_TEXT[state.mode]}”`;
  $("cue-text").textContent = empty ? "표현이 없어요. 내정보에서 가져오세요:" : isMastered ? "🎉 여섯 번 다 했어요. 톤을 눌러보세요:" : stepInfo || (state.mode === "idle" ? "🙈 문장은 가려져 있어요. 소리로 먼저 들어보세요:" : state.mode === "idle" ? "🗣️ 위 문장 전체 소리를 들으려면 이렇게 말해보세요:" : "🎧 지금은 이 안내를 따라가세요:");
  $("orb").className = `orb state-${state.mode}${state.listening ? " is-listening" : ""}`;
  $("pip").className = `pip${state.mode === "stt" || state.listening ? " is-live" : ""}`;
  $("status").textContent = state.listening ? "듣고 있어요... 말씀하세요" : LABELS[state.mode];
  $("tap-hint").style.visibility = state.mode === "idle" && !state.listening ? "visible" : "hidden";
  $("pass-num").textContent = String(state.pass);
  $("passes-section").classList.toggle("hidden", !(state.mode === "stt" || state.pass > 0));
  // 통과 후: 카운팅(헤드+도트) 숨기고 5톤만. 3버튼도 숨김
  $("cmd3-wrap").classList.toggle("hidden", isMastered || empty);
  $("passes-head").classList.toggle("hidden", isMastered);
  $("dots").classList.toggle("hidden", isMastered);
  $("tone-grid-pass").classList.toggle("hidden", !isMastered);
  const tg = $("tone-grid-pass");
  tg.innerHTML = "";
  if (isMastered) {
    (S().tones || []).forEach((t) => {
      const b = h("button", `tone-button${state.tone === t.key ? " is-active" : ""}`);
      b.type = "button";
      b.setAttribute("aria-label", `${t.label} 톤으로 듣기`);
      b.append(h("span", "tone-emoji", t.emoji), h("span", null, t.label));
      b.addEventListener("click", () => void playEmotion(t));
      tg.append(b);
    });
  }
  $("btn-play").classList.toggle("is-active", state.mode === "tts" && state.step === null);
  $("btn-train").classList.toggle("is-active", state.mode === "train");
  $("btn-test").classList.toggle("is-active", state.mode === "stt");
  // 흐름 안내: 듣기→연결→말하기(D17). 잠그지 않고 권장만 표시
  const nextCmd = !state.didPlay ? "btn-play" : !state.didTrain ? "btn-train" : (!isMastered ? "btn-test" : null);
  ["btn-play", "btn-train", "btn-test"].forEach((id) => $(id).classList.toggle("is-next", id === nextCmd));
  $("btn-play").classList.toggle("is-done", state.didPlay);
  $("btn-train").classList.toggle("is-done", state.didTrain);
  $("btn-test").classList.toggle("is-done", isMastered);
  $("btn-manual").classList.toggle("hidden", state.mode !== "stt");
  $("empty-cta-wrap").classList.toggle("hidden", !empty);
  $("cafe-link").classList.toggle("hidden", !isMastered);

  const dots = $("dots");
  dots.innerHTML = "";
  WHISPERS.forEach((_, i) => {
    const w = h("div", "dot-wrap");
    const d = h("span", `pass-dot${i < state.pass ? " is-complete" : ""}`);
    const n = h("span", null, `0${i + 1}`);
    w.append(d, n); dots.append(w);
  });

}

function renderSeg() {
  const seg = $("sentence-seg");
  seg.innerHTML = "";
  seg.classList.toggle("hidden", ALL().length < 2);
  if (ALL().length < 2) return;
  pickButtons(seg, selectSentence);
}

// 공용 수평 스크롤 문장 선택기: 듣기 세그먼트·폼·기록이 공유
function pickButtons(box, onpick) {
  box.innerHTML = "";
  ALL().forEach((item, i) => {
    const done = (PROG[item.id || ("ix" + i)] || {}).pass >= 6;
    const b = h("button", `pick${i === state.sentence ? " is-on" : ""}`, `문장 0${i + 1}${done ? " ✓" : ""}`);
    b.type = "button";
    b.title = item.text;
    b.addEventListener("click", () => onpick(i));
    box.append(b);
  });
}

function renderForm() {
  const box = $("form-cards");
  box.innerHTML = "";
  if (!hasSentence()) {
    const p = h("p", "cover-line", "표현이 없어요. 먼저 가져오세요");
    const go = h("button", "manual", "표현 가져오러 가기");
    go.type = "button";
    go.addEventListener("click", () => showView("me"));
    box.append(p, go);
    $("sentence-picker").innerHTML = "";
    return;
  }
  const s = S();
  const picker = $("sentence-picker");
  pickButtons(picker, selectSentence);
  const full = h("p", "form-full", s.text);
  box.append(full);
  s.chunks.forEach((c, i) => {
    const card = h("button", "form-card");
    card.type = "button";
    card.innerHTML = `<span class="step-badge">0${i + 1}</span>`;
    const t = h("p", "form-text", c.text);
    const hint = h("p", "form-hint", c.hint || "");
    card.append(t, hint);
    card.addEventListener("click", () => void speak(c.text, { rate: state.slow ? 0.65 : 0.85 }));
    box.append(card);
  });
  renderCCQ(s);
}

function renderCCQ(s) {
  const sec = $("ccq-sec"), list = $("ccq-list");
  const items = Array.isArray(s.ccq) ? s.ccq : [];
  sec.classList.toggle("hidden", items.length === 0);
  list.innerHTML = "";
  if (!items.length) return;
  let score = 0, done = 0;
  const scoreEl = $("ccq-score");
  scoreEl.textContent = `0/${items.length} 맞춤`;
  items.forEach((q) => {
    const card = h("div", "ccq-card");
    const t = h("p", "ccq-q", q.q);
    const row = h("div", "ccq-row");
    const yes = h("button", "ccq-ans", "예"); yes.type = "button";
    const no = h("button", "ccq-ans", "아니오"); no.type = "button";
    const mark = (btn, ok) => {
      btn.classList.add(ok ? "is-yes" : "is-no");
      yes.disabled = true; no.disabled = true;
      done++; if (ok) score++;
      scoreEl.textContent = done >= items.length ? (score === items.length ? `전부 맞춤! 🎉 (${score}/${items.length})` : `${score}/${items.length} 맞춤`) : `${score}/${items.length} 맞춤`;
    };
    yes.addEventListener("click", () => mark(yes, q.a === "yes"));
    no.addEventListener("click", () => mark(no, q.a === "no"));
    row.append(yes, no); card.append(t, row); list.append(card);
  });
}

function renderHistory() {
  const st = loadStats();
  const box = $("history-body");
  box.innerHTML = "";
  // 첫말하기 하이라이트 카드
  const hero = h("div", "hist-hero");
  hero.append(
    h("p", "kicker", "첫 말하기"),
    h("p", "hist-hero-date", st.firstPassAt ? new Date(st.firstPassAt).toLocaleString() + " 🎉" : "아직 없어요. 첫 소리를 내보세요")
  );
  box.append(hero);
  // 기록 탭 수평 선택기: 고르면 해당 카드 하이라이트+스크롤
  pickButtons($("history-picker"), (i) => {
    selectSentence(i);
    requestAnimationFrame(() => {
      const cards = document.querySelectorAll("#history-body .sent-card");
      if (cards[i]) cards[i].scrollIntoView({ block: "nearest" });
    });
  });
  // 문장별 카드: 미니 도트 + 완료일 (선택 문장 하이라이트)
  ALL().forEach((item, i) => {
    const p = PROG[item.id || ("ix" + i)] || {};
    const card = h("div", "sent-card" + (i === state.sentence ? " is-on" : ""));
    card.append(h("p", "sent-text", (item.text || "").slice(0, 24) + "…"));
    const dots = h("div", "mini-dots");
    for (let d = 0; d < 6; d++) dots.append(h("span", `mini-dot${d < (p.pass || 0) ? " is-on" : ""}`));
    card.append(dots);
    card.append(h("p", "sent-date", (p.pass || 0) >= 6 && p.completedAt ? new Date(p.completedAt).toLocaleDateString() + " 완료" : `진행 ${(p.pass || 0)}/6`));
    card.addEventListener("click", () => { selectSentence(i); showView("listen"); });
    box.append(card);
  });
  // 통산 푸터
  const doneCount = ALL().filter((item, i) => ((PROG[item.id || ("ix" + i)] || {}).pass || 0) >= 6).length;
  const foot = h("p", "tone-note", `통산 ${st.totalPasses || 0}회 · 세션 ${st.sessions || 0}회 · 완료 ${doneCount}/${ALL().length}문장`);
  box.append(foot);
}

function renderMe() {
  const slow = $("set-slow"), guide = $("set-guide");
  slow.textContent = state.slow ? "켬" : "끔";
  slow.setAttribute("aria-pressed", String(state.slow));
  const getBtn = $("btn-get-expressions");
  getBtn.disabled = state.checking;
  getBtn.textContent = state.checking ? "확인 중…" : "표현 가져오기";
  guide.textContent = state.guideVoice ? "켬" : "끔";
  guide.setAttribute("aria-pressed", String(state.guideVoice));
  const list = $("pack-list");
  list.innerHTML = "";
  const libMsg = $("lib-status");
  if (PACKS.length === 0) {
    libMsg.textContent = "아직 가져온 표현이 없어요. 아래 버튼으로 가져오세요";
    const p = h("p", "tone-note", "비어 있음");
    list.append(p);
  } else {
    libMsg.textContent = `로드됨 ${PACKS.length}개` + (storedSha() ? "" : " (sha 미기록)");
  }
  PACKS.forEach((p, i) => {
    const r = h("div", "hist-row");
    const a = h("span", null, (p.text || "").slice(0, 28) + "…");
    const del = h("button", "peek", "삭제"); del.type = "button";
    del.addEventListener("click", () => {
      PACKS.splice(i, 1); savePacks(PACKS);
      if (state.sentence >= SENTENCES.length + PACKS.length) state.sentence = 0;
      render();
    });
    r.append(a, del); list.append(r);
  });
}

function backwardSteps() {
  const s = S(), n = s.chunks.length;
  if (n <= 1) return [{ text: s.text, ipa: s.ipa, step: "01", hint: "전체 문장 소리" }];
  const last = s.chunks[n - 1], prev = s.chunks[n - 2];
  return [
    { text: last.text, ipa: last.ipa, step: "01", hint: last.hint },
    { text: `${prev ? prev.text + " " : ""}${last.text}`, ipa: `${prev ? (prev.ipa || "") + " " : ""}${last.ipa || ""}`, step: "02", hint: `${prev ? prev.hint + " + " : ""}${last.hint}` },
    { text: s.text, ipa: s.ipa, step: "03", hint: "전체 문장 소리" },
  ];
}

function say(msg) { $("heard").textContent = msg; }

let toastTimer = null;
function showToast(msg, ms = 1600) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  requestAnimationFrame(() => el.classList.add("show"));
  clearTimeout(toastTimer);
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  toastTimer = setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.classList.add("hidden"), reduce ? 0 : 250);
  }, ms);
}

async function registerPass() {
  if (state.pass >= 6) return;
  state.pass += 1;
  saveProg();
  const st = loadStats();
  st.totalPasses = (st.totalPasses || 0) + 1;
  if (!st.firstPassAt) st.firstPassAt = new Date().toISOString();
  saveStats(st);
  const first = state.pass === 1;
  say(first ? "🎉 첫 소리 성공! 틀려도 잘했어요" : `${state.pass}번째 소리를 받았어요`);
  render();
  trackEvent("speech_pass_count", { pass_step: state.pass, sentence_id: S().id || "" });
  if (first) await seq([392, 523.25, 659.25], 120, 0.12); // 첫 발화 전용 팡파레 (TTS 아님: 자기인식 방지)
  await tone(1046.5, 300, 0.14);
  const w = WHISPERS[state.pass - 1];
  if (w) await speak(w, { pitch: 0.9, rate: 0.74, volume: 0.45 });
  if (state.pass === 6) {
    stopRec();
    state.mode = "mastered"; state.fallback = false;
    trackEvent("hidden_reward_unlock", { reward_name: "five_tones", achievement: "completed_all_nodes" });
    render();
    await seq([523.25, 659.25, 784, 1046.5], 100, 0.14);
    await speak("Well done, you did it!", { pitch: 1.08, rate: 0.92 });
  }
}

function newRecognizer() {
  const C = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!C) return null;
  const r = new C();
  r.lang = "en-US"; r.continuous = false; r.interimResults = false;
  return r;
}

function startTestRec() {
  const r = newRecognizer();
  if (!r) { state.fallback = true; say("이 브라우저에서는 마이크 대신 수동 인증을 사용해 주세요"); render(); return; }
  stopRec();
  rec = r; restarting = true;
  let done = false;
  r.onresult = (e) => {
    const t = e.results[0]?.[0]?.transcript ?? "";
    const norm = t.toLowerCase().replace(/[.,!?'"“”]/g, " ").replace(/\s+/g, " ").trim();
    if (norm && SELF_VOICE.includes(norm)) return; // 앱 TTS 자기 목소리 무시
    say(t ? `들린 소리 · ${t}` : "소리를 받았어요");
    // 빈 결과로는 카운트하지 않고, 실제 transcript가 있을 때만 통과
    if (state.mode === "stt" && !done && t.trim()) { done = true; err.nospeech = 0; err.net = 0; void registerPass(); }
    else if (state.mode === "stt" && !done && !t.trim()) say("소리가 너무 작았어요. 다시 말해보세요");
  };
  r.onspeechend = () => { try { r.stop(); } catch { /* noop */ } };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      restarting = false; state.fallback = true;
      say("마이크 권한이 없어 수동 인증을 열었어요"); render();
    } else if (e.error === "network") {
      err.net += 1;
      if (err.net >= 2) {
        restarting = false; state.fallback = true;
        say("인식이 계속 안 돼요. 버튼으로 계속하세요."); render();
      }
    } else if (e.error === "no-speech") {
      err.nospeech += 1;
      if (err.nospeech === 2) say("소리가 작아요. 크게 말해보세요.");
    }
  };
  r.onend = () => {
    rec = null;
    if (state.mode === "stt" && state.pass < 6 && restarting) setTimeout(startTestRec, 400);
  };
  try { r.start(); say("마이크가 듣고 있어요"); }
  catch { state.fallback = true; render(); }
}

async function playSentence() {
  if (needSentence()) return;
  stopRec();
  state.mode = "tts"; state.step = null; say("전체 문장을 들려드릴게요"); render();
  await ensureAudio(); await delay(500);
  await seq([261.63, 329.63, 392], 100);
  await speak(S().text, { rate: state.slow ? 0.65 : 0.92 });
  state.didPlay = true;
  saveProg();
  state.mode = "idle"; say("다시 듣거나, 뒤에서부터 연결해 보세요"); render();
}

async function trainBackward() {
  if (needSentence()) return;
  stopRec();
  state.mode = "train"; say("마지막 소리부터 앞으로 붙입니다"); render();
  const steps = backwardSteps();
  for (let i = 0; i < steps.length; i++) {
    state.step = i; render();
    await speak(steps[i].text, { rate: state.slow ? 0.7 : 0.92 });
    if (i < steps.length - 1) { await heartbeat(); await delay(1200); }
  }
  state.didTrain = true;
  saveProg();
  state.mode = "idle"; say("세 덩어리가 하나로 연결됐어요"); render();
}

async function beginTest() {
  if (needSentence()) return;
  stopRec();
  state.mode = "stt"; state.step = null;
  say("틀려도 돼요. 들은 대로 말해보세요"); render();
  await ensureAudio(); await delay(300);
  await seq([880, 1200], 40, 0.1);
  startTestRec();
}

function resetSession() {
  stopRec();
  state.listening = false;
  err.nospeech = 0; err.net = 0;
  window.speechSynthesis && window.speechSynthesis.cancel();
  if (audioCtx && audioCtx.state !== "closed") audioCtx.close().catch(() => undefined);
  audioCtx = null;
  state.mode = "idle"; state.pass = 0; state.step = null; state.tone = null;
  state.didPlay = false; state.didTrain = false;
  state.fallback = false; state.audioReady = false;
  saveProg();
  say("화면을 한 번 터치해 소리를 깨워주세요");
  render();
}

async function playEmotion(t) {
  state.tone = t.key; state.mode = "tts"; render();
  await speak(t.text || S().text, { pitch: t.pitch, rate: t.rate, volume: t.key === "exclamatory" ? 1 : 0.94 });
  state.mode = "mastered"; state.tone = null; render();
}

function handleOrbTap() {
  if (state.mode !== "idle" && state.mode !== "mastered") return;
  void ensureAudio();
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0; u.rate = 10;
    window.speechSynthesis.speak(u);
  }
  const r = newRecognizer();
  if (!r) { state.fallback = true; say("이 브라우저에서는 마이크 대신 아래 버튼을 눌러 주세요"); render(); return; }
  try { rec && rec.abort(); } catch { /* noop */ }
  rec = r;
  let handled = false;
  r.onresult = (e) => {
    const t = (e.results[e.results.length - 1]?.[0]?.transcript || "").toLowerCase();
    say(t ? `들은 명령 · ${t}` : "소리를 받았어요");
    const c = matchCommand(t);
    if (c && !handled) {
      handled = true;
      if (c === "play") void playSentence();
      else if (c === "train") void trainBackward();
      else if (c === "test") void beginTest();
    }
  };
  r.onerror = (e) => {
    state.listening = false; render();
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      state.fallback = true; say("마이크 권한이 없어 수동 인증을 열었어요");
    } else if (!handled) say("잘 듣지 못했어요. 오브를 다시 탭하고 말해보세요");
    render();
  };
  r.onend = () => { rec = null; state.listening = false; render(); };
  try { r.start(); state.listening = true; say("듣고 있어요... 말씀하세요"); }
  catch { state.listening = false; say("오브를 다시 탭하고 말해보세요"); }
  render();
}

// 재생 중 중복 탭 가드: tts/train 진행 중 명령은 텍스트로만 안내
function busy() {
  if (state.mode === "tts" || state.mode === "train") {
    say("지금은 듣는 중이에요. 끝나면 눌러주세요");
    showToast("지금은 듣는 중이에요");
    return true;
  }
  return false;
}

// 표현 MD 파서 (앱 내 미사용 — expressions/ 봉인 빌드(node eval)와 공유)
function parseMD(src) {
  const lines = String(src).replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  const meta = {};
  if (lines[i] === "---") {
    i++;
    while (i < lines.length && lines[i] !== "---") {
      const m = lines[i].match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
      if (m) meta[m[1]] = m[2].trim();
      i++;
    }
    i++;
  }
  let text = "", ipa = "";
  const chunks = [];
  let tones = [];
  let ccq = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    if (cur.section === "tones") tones = cur.items;
    else if (cur.section === "ccq") ccq = cur.items;
    else if (cur.text) chunks.push(cur);
    cur = null;
  };
  for (; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.startsWith("# ")) text = ln.slice(2).trim();
    else if (ln.startsWith("> ")) ipa = ln.slice(2).trim();
    else if (ln.startsWith("## ")) { flush(); cur = { section: ln.slice(3).trim().toLowerCase(), items: [] }; }
    else if (cur) {
      if (cur.section === "tones") {
        const parts = ln.split("|").map((x) => x.trim()).filter((x) => x);
        if (parts.length >= 6) cur.items.push({ key: parts[0], emoji: parts[1], label: parts[2], pitch: parseFloat(parts[3]) || 1, rate: parseFloat(parts[4]) || 1, text: parts.slice(5).join("|").trim() });
      } else if (cur.section === "ccq") {
        const m = ln.match(/^(yes|no)\s*\|\s*(.+)$/i);
        if (m) cur.items.push({ a: m[1].toLowerCase(), q: m[2].trim() });
      } else {
        const m = ln.match(/^(text|ipa|hint|image):\s*(.*)$/);
        if (m) cur[m[1]] = m[2].trim();
      }
    }
  }
  flush();
  if (!text || chunks.length === 0) return null;
  return { id: meta.id || ("md_" + Date.now()), level: meta.level || "beginner", text, ipa, chunks, tones, ccq };
}

function validPack(obj) {
  return obj && typeof obj.text === "string" && Array.isArray(obj.chunks) && obj.chunks.length > 0 && obj.chunks.every((c) => c && typeof c.text === "string");
}

// 표현 라이브러리 v1 (Frictionless Data Package 축소판): 디스크립터+인라인 entries+무결성
// 직접 MD/JSON 임포트 금지 — 반드시 이 형식으로만 출입
const LIB_FORMAT = "chunk-soundpad-library";
const LIB_VERSION = 1;
const LIB_MAX_ENTRIES = 50;
const LIB_MAX_BYTES = 200 * 1024;

function canonicalEntries(entries) {
  return JSON.stringify(entries.map((e) => ({
    id: e.id || "", text: e.text, ipa: e.ipa || "",
    chunks: e.chunks.map((c) => ({ text: c.text, ipa: c.ipa || "", hint: c.hint || "", image: c.image || "" })),
    tones: Array.isArray(e.tones) ? e.tones : [],
    ccq: Array.isArray(e.ccq) ? e.ccq.map((q) => ({ a: q.a, q: q.q })) : [],
  })));
}

async function sha256hex(str) {
  if (crypto.subtle && crypto.subtle.digest) {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return null; // file:// 등 비보안 컨텍스트: 해시 생략
}

function validateLibrary(obj) {
  if (!obj || obj.format !== LIB_FORMAT) return "라이브러리 형식이 아니에요(.clib.json)";
  if (obj.version !== LIB_VERSION) return "지원하지 않는 버전이에요(v1만)";
  if (!Array.isArray(obj.entries) || obj.entries.length === 0 || obj.entries.length > LIB_MAX_ENTRIES)
    return `entries 1~${LIB_MAX_ENTRIES}개 필요`;
  const seen = new Set();
  for (const e of obj.entries) {
    if (!validPack(e)) return "엔트리 형식 오류";
    if (seen.has(e.text)) return "중복 문장 있음";
    seen.add(e.text);
  }
  return null;
}

async function verifyLibrary(obj) {
  if (!obj.sha256) return null; // 선택 사항
  const hex = await sha256hex(canonicalEntries(obj.entries));
  if (hex === null) { showToast("해시 생략(비보안 컨텍스트)"); return null; }
  return hex === obj.sha256 ? null : "무결성 불일치";
}

async function addLibraryEntries(entries, label) {
  const changed = upsertEntries(entries);
  if (changed) { savePacks(PACKS); showToast(changed + "개 가져옴" + (label ? ": " + label : "")); }
  else showToast("이미 있어요");
  render();
}

// 동일 문장은 tones·chunks·ipa를 새 데이터로 승격 (무톤 구데이터 자가치유)
function upsertEntries(entries) {
  let changed = 0;
  for (const e of entries) {
    const ix = PACKS.findIndex((x) => x.text === e.text);
    if (ix < 0) { PACKS.push(e); changed++; continue; }
    const cur = PACKS[ix];
    const upgrade = (!cur.tones || !cur.tones.length) && e.tones && e.tones.length;
    if (upgrade || cur.ipa !== e.ipa || (cur.chunks || []).length !== (e.chunks || []).length) {
      PACKS[ix] = { ...cur, ...e, id: cur.id };
      changed++;
    }
  }
  return changed;
}

const BUNDLED_LIB = "expressions/sample-library.clib.json";
const LIB_MANIFEST = "libraries/manifest.json";
const RAW_BASE = "https://raw.githubusercontent.com/Shiene1010/chunk-soundpad-mvp/main/";
const LIB_SHA_KEY = "cspm-lib-sha";

async function fetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw 0;
  return JSON.parse(await r.text());
}
async function fetchJSONWithRaw(url) {
  try { return await fetchJSON(url); }
  catch { return await fetchJSON(RAW_BASE + url); }
}

function storedSha() { try { return localStorage.getItem(LIB_SHA_KEY); } catch { return null; } }
function storeSha(s) { if (s) { try { localStorage.setItem(LIB_SHA_KEY, s); } catch { /* noop */ } } }

async function loadBundled(manual = false) {
  if (state.checking) return "busy";
  state.checking = true;
  if (manual) render();
  const done = (status, msg) => {
    state.checking = false;
    if (manual && msg) showToast(msg);
    loadProg();
    render();
    return status;
  };
  try {
    const urls = [BUNDLED_LIB];
    try {
      const man = await fetchJSONWithRaw(LIB_MANIFEST);
      if (man && man.latest) urls.push("libraries/" + man.latest);
    } catch { /* manifest optional */ }
    let merged = 0;
    let problem = null;
    for (const u of urls) {
      try {
        const lib = await fetchJSONWithRaw(u);
        const bad = validateLibrary(lib);
        if (bad) { problem = problem || bad; continue; }
        const ierr = await verifyLibrary(lib);
        if (ierr) { problem = problem || ierr; continue; }
        merged += upsertEntries(lib.entries);
        storeSha(lib.sha256 || null);
      } catch { problem = problem || "읽기 실패"; }
    }
    if (merged) savePacks(PACKS);
    if (!merged) return done("uptodate", problem || "최신 상태");
    return done("added", merged + "개 가져옴");
  } catch {
    return done("failed", "폴더 읽기 실패: localhost:8080으로 여세요");
  }
}

$("btn-start").addEventListener("click", () => void startSession(false));
$("btn-skip").addEventListener("click", () => void startSession(true));
$("orb").addEventListener("pointerdown", handleOrbTap);
$("btn-play").addEventListener("click", () => { if (!busy()) void playSentence(); });
$("btn-train").addEventListener("click", () => { if (!busy()) void trainBackward(); });
$("btn-test").addEventListener("click", () => { if (!busy()) void beginTest(); });
$("btn-reset").addEventListener("click", resetSession);
$("btn-manual").addEventListener("click", () => void registerPass());
$("btn-go-import").addEventListener("click", () => showView("me"));
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
$("btn-get-expressions").addEventListener("click", () => void loadBundled(true));
$("cafe-link").addEventListener("click", () => trackEvent("click_to_daangn_cafe", {}));
$("set-slow").addEventListener("click", () => { state.slow = !state.slow; render(); });
$("set-guide").addEventListener("click", () => { state.guideVoice = !state.guideVoice; render(); });
$("btn-clear-stats").addEventListener("click", () => { try { localStorage.removeItem(STATS_KEY); } catch { /* noop */ } render(); });
$("app").addEventListener("pointerdown", () => { if (!state.audioReady) void ensureAudio(); });
// 화면 꺼짐·전화 수신 시 인식 중단, 복귀 시 stt면 재개
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopRec();
  else if (state.started && state.mode === "stt" && state.pass < 6 && !state.fallback) startTestRec();
});

loadProg();
render();
void loadBundled();

// Library Builder에서 ?lib=<.clib.json URL> 로 넘어오면 바로 가져오기
(async () => { const libUrl = new URLSearchParams(location.search).get("lib"); if (!libUrl) return; try { const lib = await fetchJSON(libUrl); const bad = validateLibrary(lib); if (bad) { showToast(bad); return; } const ierr = await verifyLibrary(lib); if (ierr) { showToast(ierr); return; } await addLibraryEntries(lib.entries, "라이브러리빌더"); } catch { showToast("라이브러리 읽기 실패"); } })();
