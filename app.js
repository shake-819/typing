const STORAGE_KEY = "typingPracticeStats";
const DURATION_OPTIONS = [30, 60, 90, 120];
const DEFAULT_DURATION = 30;

const state = {
  category: "typing", // "typing" / "business" / "it" / "programming" / "lyrics" / "other"
  genre: "difficulty", // "difficulty": 難易度別セット / "business": よく使うビジネス用語50 / "js": JS構文あるある50 / "sql": SQL構文あるある50 / "lyrics": 歌詞
  difficulty: "easy",
  duration: DEFAULT_DURATION,
  conversionMode: "off", // "off": 変換なし(ローマ字を直接判定) / "on": 変換あり(実際のIMEで<input>に入力)
  punctuationMode: "on", // "on": ！？を含む問題も出題する / "off": ！？を含む問題を除外する
  furiganaMode: "on", // "on": furiganaデータがある問題にふりがなを表示する / "off": 表示しない
  currentItem: null,
  pool: [],
  queue: [],
  engine: null,
  unitEls: [],
  startTime: null,
  rafId: null,
  lastStatsRenderAt: 0,
  roundOver: false,
  roundStats: { correct: 0, miss: 0, itemsDone: 0, keyMissMap: {}, keyAttemptMap: {} },
  imeMismatchActive: false, // 変換ありモードで「今まさに打ち間違えている状態」かどうか(ミスの二重カウント防止用)
  imeMaxMatched: 0, // 変換ありモードで、今の設問について「これまでに正しく入力できた文字数」の最大値(打鍵数の二重計上防止用)
  isComposing: false, // 変換ありモードでIME変換中(未確定文字入力中)かどうか(変換中の誤ミス判定防止用)
  plateTimer: null, // 皿がレーンを流れ切るまでのタイマー
  lastEatenCount: 0,
  pendingRankingScore: null // 名前未登録の状態でラウンドが終わったとき、名前登録後に送信するスコアを一時保存する
};

const els = {
  setupScreen: document.getElementById("setup-screen"),
  practiceScreen: document.getElementById("practice-screen"),
  startBtn: document.getElementById("start-btn"),
  backBtn: document.getElementById("back-btn"),
  categoryButtons: document.querySelectorAll(".category-btn"),
  subgenreGroups: document.querySelectorAll(".subgenre-bar"),
  genreButtons: document.querySelectorAll(".subgenre-bar .genre-btn"),
  durationButtons: document.querySelectorAll(".duration-btn"),
  modeButtons: document.querySelectorAll(".mode-btn"),
  punctuationButtons: document.querySelectorAll(".punctuation-btn"),
  furiganaButtons: document.querySelectorAll(".furigana-btn"),
  displayLine: document.getElementById("display-line"),
  displayLineWrap: document.getElementById("display-line-wrap"),
  conveyorLane: document.getElementById("conveyor-lane"),
  sushiPlate: document.getElementById("sushi-plate"),
  eatenPlate: document.getElementById("eaten-plate"),
  romajiLine: document.getElementById("romaji-line"),
  imeInput: document.getElementById("ime-input"),
  modeSettingBlock: document.getElementById("mode-setting-block"),
  progressLabel: document.getElementById("progress-label"),
  lyricsCredit: document.getElementById("lyrics-credit"),
  displayHint: document.getElementById("display-hint"),
  speedOut: document.getElementById("speed-out"),
  timeOut: document.getElementById("time-out"),
  missOut: document.getElementById("miss-out"),
  accuracyOut: document.getElementById("accuracy-out"),
  keyboardContainer: document.getElementById("keyboard"),
  statsGrid: document.getElementById("stats-grid"),
  timeLabel: document.getElementById("time-label"),
  timerBadge: document.getElementById("timer-badge"),
  weakKeyList: document.getElementById("weak-key-list"),
  resetStatsBtn: document.getElementById("reset-stats-btn"),
  restartBtn: document.getElementById("restart-btn"),
  resultPanel: document.getElementById("result-panel"),
  resultText: document.getElementById("result-text"),
  rankingNameSetup: document.getElementById("ranking-name-setup"),
  rankingNameInput: document.getElementById("ranking-name-input"),
  rankingNameSaveBtn: document.getElementById("ranking-name-save-btn"),
  rankingPanel: document.getElementById("ranking-panel"),
  rankingTitle: document.getElementById("ranking-title"),
  rankingList: document.getElementById("ranking-list"),
  focusHint: document.getElementById("focus-hint")
};

const keyboard = new Keyboard(els.keyboardContainer);

function loadStats() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : { keyMissMap: {}, keyAttemptMap: {} };
  } catch (e) {
    return { keyMissMap: {}, keyAttemptMap: {} };
  }
}

function saveStats(stats) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
}

function mergeKeyMaps(target, source) {
  Object.entries(source).forEach(([k, v]) => {
    target[k] = (target[k] || 0) + v;
  });
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function isUnlimitedMode() {
  return state.duration === Infinity;
}

function renderWeakKeys() {
  const stats = loadStats();
  const entries = Object.keys(stats.keyAttemptMap)
    .map(k => {
      const attempts = stats.keyAttemptMap[k] || 0;
      const misses = stats.keyMissMap[k] || 0;
      const rate = attempts > 0 ? misses / attempts : 0;
      return { key: k, attempts, misses, rate };
    })
    .filter(e => e.misses > 0)
    .sort((a, b) => b.rate - a.rate || b.misses - a.misses)
    .slice(0, 6);

  els.weakKeyList.innerHTML = "";
  if (entries.length === 0) {
    els.weakKeyList.innerHTML = '<p class="muted-text">まだミスの記録がありません</p>';
    return;
  }
  entries.forEach(e => {
    const row = document.createElement("div");
    row.className = "weak-key-row";
    row.innerHTML = `
      <span class="weak-key-label">${e.key.toUpperCase()}</span>
      <div class="weak-key-bar-track"><div class="weak-key-bar-fill" style="width:${Math.round(e.rate * 100)}%"></div></div>
      <span class="weak-key-count">${e.misses}回 / ${e.attempts}回中</span>
    `;
    els.weakKeyList.appendChild(row);
  });
}

// 1問あたりの文字数がこれを超えたら「長文」とみなし、中央揃えをやめて
// 左揃え+自動スクロール追従に切り替える(ビジネス文書検定の速度問題など)。
const LONG_TEXT_THRESHOLD = 60;

function applyLongTextLayout(item) {
  const isLong = item.kana.length > LONG_TEXT_THRESHOLD;
  els.displayLine.classList.toggle("long-text", isLong);
  els.romajiLine.classList.toggle("long-text", isLong);
  els.imeInput.classList.toggle("long-text", isLong);
}

// お題が変わったタイミングで1回だけ、モーラごとの入れ物(span)を作る。
// 完了済み・未着手のモーラは以後書き換えないので、再描画コストがかからない。
// 実際に押すキーと、画面上のローマ字表示を変えたい文字の対応表。
// (判定は元のキーのまま行い、見た目だけこの表に差し替える)
// 例: 中黒「・」は「/」キーで入力するが、画面には「・」と表示する。
const ROMAJI_DISPLAY_OVERRIDES = { "/": "・" };

function romajiDisplayText(str) {
  return str
    .split("")
    .map(ch => ROMAJI_DISPLAY_OVERRIDES[ch] || ch)
    .join("");
}

function buildRomajiLine() {
  const engine = state.engine;
  const fragment = document.createDocumentFragment();
  state.unitEls = engine.units.map(unit => {
    const span = document.createElement("span");
    span.className = "romaji-pending";
    span.textContent = romajiDisplayText(unit.patterns[0]);
    fragment.appendChild(span);
    return span;
  });
  els.romajiLine.innerHTML = "";
  els.romajiLine.appendChild(fragment);
  updateCurrentUnitSpan();
}

// 現在入力中のモーラ1つ分だけを更新する(打鍵のたびに呼ばれる軽量な処理)。
function updateCurrentUnitSpan() {
  const engine = state.engine;
  const idx = engine.currentUnitIndex;
  if (idx >= state.unitEls.length) return;

  const span = state.unitEls[idx];
  const pattern = engine.displayPatternForCurrentUnit();
  const typedLen = engine.typedBuffer.length;
  span.className = "romaji-unit";
  span.innerHTML = pattern
    .split("")
    .map((ch, i) => {
      // 「re」「mu」のようなローマ字2文字セット全体ではなく、
      // 次に打つべき1文字だけをハイライトする。
      const cls = i < typedLen ? "romaji-done" : i === typedLen ? "romaji-current" : "romaji-pending";
      return `<span class="${cls}">${romajiDisplayText(ch)}</span>`;
    })
    .join("");

  keyboard.highlightExpected(engine.nextExpectedKeys());

  // 長文では現在位置が画面外に出ることがあるため、追従スクロールする。
  // (短文では常に画面内に収まっているので実質何もしない)
  if (els.romajiLine.classList.contains("long-text")) {
    span.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

// 1モーラ打ち終えたタイミングで、そのモーラの表示を確定させ、次のモーラへ移る。
// typedText を渡すと、代表パターン(patterns[0])の代わりに実際に打った
// 文字列(例: きゃ→kixya)をそのまま表示に残す。
function completeCurrentUnitSpan(completedIdx, typedText) {
  const engine = state.engine;
  const span = state.unitEls[completedIdx];
  span.className = "romaji-done";
  span.textContent = romajiDisplayText(typedText || engine.units[completedIdx].patterns[0]);

  if (!engine.isDone) {
    updateCurrentUnitSpan();
  } else {
    keyboard.highlightExpected([]);
  }
}

function updateStatsDisplay() {
  const elapsed = state.startTime ? (Date.now() - state.startTime) / 1000 : 0;
  const remaining = isUnlimitedMode() ? elapsed : Math.max(state.duration - elapsed, 0);
  const speed = elapsed > 0 ? (state.roundStats.correct / Math.min(elapsed, isUnlimitedMode() ? elapsed : state.duration)) : 0;
  const totalKeys = state.roundStats.correct + state.roundStats.miss;
  const accuracy = totalKeys > 0 ? (state.roundStats.correct / totalKeys) * 100 : 100;

  els.speedOut.innerHTML = speed.toFixed(1) + '<span class="unit-label"> 打/秒</span>';
  els.timeOut.innerHTML = remaining.toFixed(1) + '<span class="unit-label"> 秒</span>';
  els.missOut.textContent = state.roundStats.miss;
  els.accuracyOut.innerHTML = accuracy.toFixed(0) + '<span class="unit-label">%</span>';
  els.timerBadge.textContent = (isUnlimitedMode() ? "経過 " : "残り ") + remaining.toFixed(1) + "秒";
}

const STATS_UPDATE_INTERVAL_MS = 100;

function tick() {
  const elapsed = (Date.now() - state.startTime) / 1000;
  if (elapsed >= state.duration) {
    updateStatsDisplay();
    finishRound();
    return;
  }
  // DOM書き換え(innerHTML)は重いので、時間経過のチェックだけ軽く毎フレーム行い、
  // 実際の表示更新は100ms間隔に間引く。人の目には十分滑らかに見える頻度。
  const now = Date.now();
  if (now - state.lastStatsRenderAt >= STATS_UPDATE_INTERVAL_MS) {
    state.lastStatsRenderAt = now;
    updateStatsDisplay();
  }
  state.rafId = requestAnimationFrame(tick);
}

function startTicking() {
  cancelAnimationFrame(state.rafId);
  state.lastStatsRenderAt = 0;
  state.rafId = requestAnimationFrame(tick);
}

function stopTicking() {
  cancelAnimationFrame(state.rafId);
}

function buildQueue() {
  // 歌詞ジャンルだけはシャッフルせず、歌詞の上から順番に出題する。
  return state.genre.startsWith("lyrics") ? [...state.pool] : shuffle(state.pool);
}

function refillQueueIfNeeded() {
  if (state.queue.length === 0) {
    state.queue = buildQueue();
  }
}

// HTML特殊文字をエスケープする(rubyタグを差し込むのでinnerHTMLを使う都合上必要)
function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// item.furigana(例: [["会議","かいぎ"], ["資料","しりょう"]])があり、
// かつふりがな表示がONのときだけ、該当する単語を<ruby>タグに置き換えて表示する。
// item.display自体(タイピング判定・ランキング等で使う生テキスト)は一切変更しない。
// 変換なしモード用の表示。変換ありモードは renderConversionProgress() が別途担当する。
function renderDisplayLine(item) {
  if (state.furiganaMode !== "on" || !item.furigana || item.furigana.length === 0) {
    els.displayLine.textContent = item.display;
    return;
  }
  let html = escapeHtml(item.display);
  item.furigana.forEach(([word, reading]) => {
    // 同じ単語が複数回出てくる行にも対応するため、一致箇所すべてを置き換える。
    // ただし既に<ruby>化した箇所を二重に置き換えないよう、プレーンな単語のみを対象にする。
    html = html.split(escapeHtml(word)).join(`<ruby>${escapeHtml(word)}<rt>${escapeHtml(reading)}</rt></ruby>`);
  });
  els.displayLine.innerHTML = html;
}

// --- 回転レーン: 実物の寿司皿が左から右へ流れ、お題テキストは中央固定 ---
// 流れ切っても問題はそのまま、次の皿が流れてくる(見た目だけの演出)。
// 打ち切ると皿は手前カウンター中央へ移って空の皿になる。
// 長文・歌詞は読む量が多いので流さない。
const SUSHI_KINDS = ["salmon", "maguro", "ebi", "tamago", "maki", "ikura", "uni", "hotate", "tako", "ika", "purin"];

// 寿司1貫。輪郭線なし・柔らかいグラデーションで、シャリは生成り色で
// ネタより一回り小さく手前にのぞく。x,y は左上、w は幅。
function sushiPieceSvg(kind, x, y, w) {
  const u = w / 64; // 64幅を基準にした拡大率
  const X = (v) => (x + v * u).toFixed(1);
  const Y = (v) => (y + v * u).toFixed(1);
  const S = (v) => (v * u).toFixed(1);
  const grains = [[18, 34], [28, 37], [38, 34], [48, 37], [23, 40], [43, 40]]
    .map(([gx, gy]) => `<ellipse cx="${X(gx)}" cy="${Y(gy)}" rx="${S(3.4)}" ry="${S(1.7)}" fill="#e9dfc8" opacity="0.8"/>`).join("");
  const rice = `<rect x="${X(9)}" y="${Y(27)}" width="${S(46)}" height="${S(16)}" rx="${S(8)}" fill="url(#g-rice)"/>${grains}`;
  const drape = (grad, extra) =>
    `<path d="M${X(4)} ${Y(34)} C${X(4)} ${Y(16)} ${X(16)} ${Y(9)} ${X(32)} ${Y(9)} C${X(48)} ${Y(9)} ${X(60)} ${Y(16)} ${X(60)} ${Y(34)} C${X(60)} ${Y(39)} ${X(55)} ${Y(40)} ${X(50)} ${Y(39)} L${X(14)} ${Y(39)} C${X(9)} ${Y(40)} ${X(4)} ${Y(39)} ${X(4)} ${Y(34)} Z" fill="url(#${grad})"/>` +
    `<ellipse cx="${X(24)}" cy="${Y(16)}" rx="${S(13)}" ry="${S(4.5)}" fill="#ffffff" opacity="0.28"/>${extra || ""}`;
  switch (kind) {
    case "salmon": return rice + drape("g-salmon",
      `<path d="M${X(20)} ${Y(11)} L${X(15)} ${Y(38)} M${X(34)} ${Y(10)} L${X(30)} ${Y(38)} M${X(48)} ${Y(12)} L${X(45)} ${Y(38)}" stroke="#ffe3c8" stroke-width="${S(5)}" stroke-linecap="round" opacity="0.85"/>`);
    case "maguro": return rice + drape("g-maguro",
      `<path d="M${X(8)} ${Y(33)} Q${X(32)} ${Y(24)} ${X(56)} ${Y(33)}" stroke="#e88a86" stroke-width="${S(2.4)}" fill="none" stroke-linecap="round" opacity="0.7"/>`);
    case "ebi": return rice +
      `<path d="M${X(5)} ${Y(38)} C${X(7)} ${Y(18)} ${X(26)} ${Y(9)} ${X(44)} ${Y(14)} C${X(54)} ${Y(17)} ${X(55)} ${Y(26)} ${X(47)} ${Y(30)} C${X(34)} ${Y(21)} ${X(18)} ${Y(25)} ${X(12)} ${Y(40)} C${X(9)} ${Y(41)} ${X(5)} ${Y(40)} ${X(5)} ${Y(38)} Z" fill="url(#g-ebi)"/>` +
      `<path d="M${X(20)} ${Y(15)} L${X(17)} ${Y(32)} M${X(33)} ${Y(13)} L${X(31)} ${Y(29)}" stroke="#e07856" stroke-width="${S(3.4)}" stroke-linecap="round" opacity="0.75"/>` +
      `<path d="M${X(46)} ${Y(15)} L${X(62)} ${Y(3)} L${X(58)} ${Y(19)} L${X(65)} ${Y(23)} L${X(50)} ${Y(29)} Z" fill="#d95f3e"/>`;
    case "tamago": return rice +
      `<rect x="${X(8)}" y="${Y(10)}" width="${S(48)}" height="${S(27)}" rx="${S(7)}" fill="url(#g-tamago)"/>` +
      [[18, 18], [30, 15], [44, 19], [24, 27], [40, 28]].map(([gx, gy]) =>
        `<circle cx="${X(gx)}" cy="${Y(gy)}" r="${S(1.6)}" fill="#d9a83e" opacity="0.55"/>`).join("") +
      `<rect x="${X(27)}" y="${Y(8)}" width="${S(10)}" height="${S(35)}" fill="#24352b"/>`;
    case "tako": return rice + drape("g-tako",
      `<path d="M${X(6)} ${Y(20)} Q${X(14)} ${Y(13)} ${X(22)} ${Y(19)} Q${X(30)} ${Y(13)} ${X(38)} ${Y(19)} Q${X(46)} ${Y(13)} ${X(54)} ${Y(19)}" stroke="#c9a3b8" stroke-width="${S(3)}" fill="none" stroke-linecap="round"/>` +
      `<path d="M${X(7)} ${Y(34)} Q${X(32)} ${Y(28)} ${X(57)} ${Y(34)} L${X(57)} ${Y(38)} Q${X(32)} ${Y(33)} ${X(7)} ${Y(38)} Z" fill="#8a6a7d" opacity="0.85"/>`);
    case "ika": return rice + drape("g-ika",
      `<path d="M${X(20)} ${Y(13)} L${X(19)} ${Y(36)} M${X(32)} ${Y(11)} L${X(32)} ${Y(37)} M${X(44)} ${Y(13)} L${X(45)} ${Y(36)}" stroke="#cfd4d8" stroke-width="${S(1.8)}" stroke-linecap="round"/>`);
    case "hotate": return rice +
      `<ellipse cx="${X(32)}" cy="${Y(26)}" rx="${S(24)}" ry="${S(16)}" fill="url(#g-hotate)"/>` +
      `<path d="M${X(14)} ${Y(21)} Q${X(32)} ${Y(12)} ${X(50)} ${Y(21)}" stroke="#e8d9bd" stroke-width="${S(2.6)}" fill="none" stroke-linecap="round"/>`;
    case "ikura": case "uni": {
      const body = `<rect x="${X(10)}" y="${Y(14)}" width="${S(44)}" height="${S(29)}" rx="${S(7)}" fill="url(#g-nori)"/>` +
        `<ellipse cx="${X(32)}" cy="${Y(15)}" rx="${S(22)}" ry="${S(6.5)}" fill="#f5efdd"/>`;
      if (kind === "ikura") return body + [[20, 13], [32, 9], [44, 13], [26, 18], [38, 18]].map(([gx, gy]) =>
        `<circle cx="${X(gx)}" cy="${Y(gy)}" r="${S(6)}" fill="url(#g-ikura)"/><circle cx="${X(gx - 2)}" cy="${Y(gy - 2)}" r="${S(1.8)}" fill="#ffe3c8"/>`).join("");
      return body + [[20, 14, -18], [32, 10, 8], [45, 14, 20], [26, 19, -6], [39, 19, 12]].map(([gx, gy, r]) =>
        `<ellipse cx="${X(gx)}" cy="${Y(gy)}" rx="${S(8.6)}" ry="${S(5)}" fill="url(#g-uni)" transform="rotate(${r} ${X(gx)} ${Y(gy)})"/>`).join("");
    }
    default: return rice;
  }
}

function makiPieceSvg(cx, cy, r) {
  return `<ellipse cx="${cx}" cy="${cy + r * 0.55}" rx="${r}" ry="${r * 0.72}" fill="url(#g-nori)"/>` +
    `<rect x="${cx - r}" y="${cy - r * 0.5}" width="${r * 2}" height="${r * 1.05}" fill="url(#g-nori)"/>` +
    `<ellipse cx="${cx}" cy="${cy - r * 0.5}" rx="${r}" ry="${r * 0.72}" fill="#24352b"/>` +
    `<ellipse cx="${cx}" cy="${cy - r * 0.5}" rx="${r * 0.78}" ry="${r * 0.55}" fill="#f5efdd"/>` +
    `<rect x="${cx - r * 0.3}" y="${cy - r * 0.72}" width="${r * 0.6}" height="${r * 0.44}" rx="${r * 0.1}" fill="#f2c14e"/>`;
}

const SUSHI_GRADIENTS = `<defs>
<linearGradient id="g-rice" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdf8ec"/><stop offset="1" stop-color="#e6dbc2"/></linearGradient>
<linearGradient id="g-salmon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6a05e"/><stop offset="1" stop-color="#e4763a"/></linearGradient>
<linearGradient id="g-maguro" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d84a44"/><stop offset="1" stop-color="#a82c2c"/></linearGradient>
<linearGradient id="g-ebi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdf0e6"/><stop offset="1" stop-color="#f2c4a8"/></linearGradient>
<linearGradient id="g-tamago" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7d37c"/><stop offset="1" stop-color="#eebd4a"/></linearGradient>
<linearGradient id="g-tako" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdf6f2"/><stop offset="1" stop-color="#e8d5da"/></linearGradient>
<linearGradient id="g-ika" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e4e8ea"/></linearGradient>
<linearGradient id="g-hotate" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdf6e8"/><stop offset="1" stop-color="#ecdcc0"/></linearGradient>
<linearGradient id="g-nori" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2e4536"/><stop offset="1" stop-color="#16241b"/></linearGradient>
<radialGradient id="g-ikura" cx="0.35" cy="0.3" r="0.9"><stop offset="0" stop-color="#f68a3e"/><stop offset="1" stop-color="#d95416"/></radialGradient>
<linearGradient id="g-uni" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0b04e"/><stop offset="1" stop-color="#d98a2b"/></linearGradient>
<linearGradient id="g-purin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7c65e"/><stop offset="1" stop-color="#e8943a"/></linearGradient>
</defs>`;

// 皿: 横長楕円(縦は横の約1/4)、白地にマスタード色の細い内側ライン。
// 握り2貫は斜めに重なり、左手前が大きく右奥がやや小さい。
function sushiPlateSvg(kind) {
  let food;
  if (kind === "maki") {
    food = makiPieceSvg(78, 34, 19) + makiPieceSvg(122, 34, 19) + makiPieceSvg(100, 50, 21);
  } else if (kind === "purin") {
    food = `<path d="M72 68 L80 34 Q82 26 100 26 Q118 26 120 34 L128 68 Q100 76 72 68 Z" fill="url(#g-purin)"/>` +
      `<ellipse cx="92" cy="42" rx="7" ry="13" fill="#ffffff" opacity="0.35"/>` +
      `<path d="M84 28 Q88 16 100 18 Q112 16 116 28 Q108 33 100 30 Q92 33 84 28 Z" fill="#fffdf6"/>` +
      `<circle cx="100" cy="15" r="6.5" fill="#c73e3a"/><circle cx="97.8" cy="12.8" r="2" fill="#f0a8a0"/>` +
      `<path d="M100 9 Q104 3 109 2" stroke="#5a7a3a" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  } else {
    food = sushiPieceSvg(kind, 88, 10, 62) + sushiPieceSvg(kind, 42, 24, 72);
  }
  return `<svg viewBox="0 0 200 92" aria-hidden="true">${SUSHI_GRADIENTS}` +
    `<ellipse cx="100" cy="76" rx="94" ry="14" fill="#000000" opacity="0.14"/>` +
    `<ellipse cx="100" cy="71" rx="96" ry="17" fill="#fdfcf8"/>` +
    `<ellipse cx="100" cy="70" rx="84" ry="13.5" fill="none" stroke="#c9a227" stroke-width="2"/>` +
    food + `</svg>`;
}

// 完食した空皿はカウンター中央に積み重なっていく
function emptyPlateSvg(stack) {
  let layers = "";
  const n = Math.min(stack, 8);
  for (let i = 0; i < n; i++) {
    const cy = 62 - i * 5;
    layers += `<ellipse cx="100" cy="${cy + 4}" rx="92" ry="15" fill="#e8e2d2"/>` +
      `<ellipse cx="100" cy="${cy}" rx="94" ry="16" fill="#fdfcf8"/>` +
      `<ellipse cx="100" cy="${cy - 1}" rx="82" ry="12.5" fill="none" stroke="#c9a227" stroke-width="2"/>`;
  }
  return `<svg viewBox="0 0 200 92" aria-hidden="true">${layers}</svg>`;
}

function plateFlowSeconds(item) {
  if (!item || item.kana.length > LONG_TEXT_THRESHOLD) return 0;
  if (state.genre === "nagabun" || state.genre.startsWith("lyrics")) return 0;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  return Math.min(26, Math.max(9, 6 + item.kana.length * 0.55));
}

function stopPlateFlow() {
  clearTimeout(state.plateTimer);
  state.plateTimer = null;
  els.sushiPlate.classList.remove("flowing");
  els.conveyorLane.classList.remove("running");
}

function startPlateFlow() {
  const seconds = plateFlowSeconds(state.currentItem);
  if (!seconds || state.roundOver) return;
  els.sushiPlate.style.setProperty("--plate-flow-duration", seconds + "s");
  els.sushiPlate.classList.remove("flowing");
  void els.sushiPlate.offsetWidth;
  els.sushiPlate.classList.add("flowing");
  els.conveyorLane.classList.add("running");
  clearTimeout(state.plateTimer);
  state.plateTimer = setTimeout(onPlatePassed, seconds * 1000);
}

function onPlatePassed() {
  // 見た目だけの演出: 流れ切っても問題・スコアはそのまま、次の皿が流れてくる
  if (state.roundOver || !state.startTime) return;
  const kind = SUSHI_KINDS[Math.floor(Math.random() * SUSHI_KINDS.length)];
  els.sushiPlate.innerHTML = sushiPlateSvg(kind);
  startPlateFlow();
}

function showEatenPlate() {
  els.eatenPlate.innerHTML = emptyPlateSvg(state.roundStats.itemsDone);
  els.eatenPlate.classList.remove("show");
  void els.eatenPlate.offsetWidth;
  els.eatenPlate.classList.add("show");
}

function nextItem() {
  if (state.roundOver) return;
  refillQueueIfNeeded();
  const item = state.queue.shift();
  state.currentItem = item;
  els.progressLabel.textContent = `${state.roundStats.itemsDone + 1}問目`;

  applyLongTextLayout(item);

  // 歌詞ジャンルのときだけ、その行がどの曲のものかを上部に表示する。
  if (state.genre.startsWith("lyrics") && item.songTitle) {
    const credit = `『${item.songTitle}』${item.artist ? " / " + item.artist : ""}` +
      (item.lyricist || item.composer ? `（作詞:${item.lyricist || "-"} 作曲:${item.composer || "-"}）` : "");
    els.lyricsCredit.textContent = credit;
    els.lyricsCredit.hidden = false;
  } else {
    els.lyricsCredit.hidden = true;
    els.lyricsCredit.textContent = "";
  }

  // item.hint(国語SPIなど、作者名や代表作といった補足)があるときだけ
  // displayの右下に小さく表示する。タイピング判定には一切関与しない。
  if (item.hint) {
    els.displayHint.textContent = item.hint;
    els.displayHint.hidden = false;
  } else {
    els.displayHint.hidden = true;
    els.displayHint.textContent = "";
  }

  if (state.conversionMode === "on") {
    state.imeMismatchActive = false;
    state.imeMaxMatched = 0;
    els.imeInput.value = "";
    els.imeInput.classList.remove("ime-wrong");
    renderConversionProgress();
    els.imeInput.focus();
  } else {
    renderDisplayLine(item);
    state.engine = new TypingEngine(item.kana, { caseSensitive: state.genre === "js" || state.genre === "sql" || state.genre === "vba" || state.genre === "shortcut" });
    buildRomajiLine();
  }

  stopPlateFlow();
  const kind = SUSHI_KINDS[Math.floor(Math.random() * SUSHI_KINDS.length)];
  els.sushiPlate.innerHTML = sushiPlateSvg(kind);
  els.sushiPlate.style.display = plateFlowSeconds(item) ? "block" : "none";
  if (state.startTime && state.roundStats.itemsDone > state.lastEatenCount) {
    state.lastEatenCount = state.roundStats.itemsDone;
    showEatenPlate();
  }
  if (state.startTime) startPlateFlow();
}

function startRound() {
  state.pool = state.genre === "business" ? BUSINESS_SENTENCES
    : state.genre === "js" ? JS_SENTENCES
    : state.genre === "sql" ? SQL_SENTENCES
    : state.genre === "vba" ? VBA_SENTENCES
    : state.genre === "it" ? IT_SENTENCES
    : state.genre === "itpass" ? ITPASS_SENTENCES
    : state.genre === "kihonjoho" ? KIHONJOHO_SENTENCES
    : state.genre === "shortcut" ? SHORTCUT_SENTENCES
    : state.genre === "email" ? EMAIL_SENTENCES
    : state.genre === "keigo" ? KEIGO_SENTENCES
    : state.genre === "numbers" ? NUMBERS_SENTENCES
    : state.genre === "dev" ? DEV_SENTENCES
    : state.genre.startsWith("lyrics") ? (LYRICS_SENTENCES_BY_GENRE[state.genre] || [])
    : state.genre === "maniawankatta" ? MANIAWANKATTA_SENTENCES
    : state.genre === "kokugospi" ? KOKUGOSPI_SENTENCES
    : state.genre === "nagabun" ? NAGABUN_SENTENCES
    : state.genre === "shakaikagaku" ? SHAKAIKAGAKU_SENTENCES
    : SENTENCE_SETS[state.difficulty];

  // 「！？を除く」設定の場合、感嘆符・疑問符を含む問題をプールから取り除く。
  // (対象ジャンル内に該当問題が1つもない場合はそのまま全件を使う)
  if (state.punctuationMode === "off") {
    const filtered = state.pool.filter(item => !/[！？]/.test(item.kana));
    if (filtered.length > 0) state.pool = filtered;
  }

  state.queue = buildQueue();
  state.startTime = null;
  state.roundOver = false;
  stopTicking();
  state.roundStats = { correct: 0, miss: 0, itemsDone: 0, keyMissMap: {}, keyAttemptMap: {} };
  state.lastEatenCount = 0;
  els.resultPanel.style.display = "none";
  els.rankingNameSetup.style.display = "none";
  els.rankingPanel.style.display = "none";
  els.focusHint.style.display = "block";

  const isConversion = state.conversionMode === "on";
  els.displayLine.style.display = "block";
  els.imeInput.style.display = isConversion ? "block" : "none";
  els.romajiLine.style.display = !isConversion ? "block" : "none";
  els.keyboardContainer.style.display = !isConversion ? "flex" : "none";
  els.focusHint.textContent = isConversion
    ? "入力してください(IMEで変換できます・打った文字は自動で判定されます) / Escでホームに戻れます"
    : "キーボードで入力を開始してください / Escでホームに戻れます";

  updateStatsDisplay();
  els.statsGrid.style.display = "none";
  els.timeLabel.textContent = isUnlimitedMode() ? "経過時間" : "残り時間";
  els.timeOut.innerHTML = (isUnlimitedMode() ? "0.0" : state.duration.toFixed(1)) + '<span class="unit-label"> 秒</span>';
  nextItem();
}

function finishRound() {
  if (state.roundOver) return;
  state.roundOver = true;
  stopTicking();
  stopPlateFlow();
  const stored = loadStats();
  mergeKeyMaps(stored.keyMissMap, state.roundStats.keyMissMap);
  mergeKeyMaps(stored.keyAttemptMap, state.roundStats.keyAttemptMap);
  saveStats(stored);
  renderWeakKeys();

  const elapsed = state.startTime ? Math.min((Date.now() - state.startTime) / 1000, state.duration) : 0;
  const speed = elapsed > 0 ? (state.roundStats.correct / elapsed).toFixed(1) : "0.0";
  els.romajiLine.innerHTML = "";
  els.displayLine.textContent = "";
  els.lyricsCredit.hidden = true;
  els.lyricsCredit.textContent = "";
  els.displayHint.hidden = true;
  els.displayHint.textContent = "";
  els.imeInput.value = "";
  autoResizeImeInput();
  els.imeInput.blur();
  els.progressLabel.textContent = "完了";
  keyboard.highlightExpected([]);
  els.resultPanel.style.display = "block";
  els.statsGrid.style.display = "";
  els.resultText.textContent = `${state.roundStats.itemsDone}問・平均速度 ${speed} 打/秒・ミス ${state.roundStats.miss} 回`;

  const totalKeys = state.roundStats.correct + state.roundStats.miss;
  const accuracy = totalKeys > 0 ? (state.roundStats.correct / totalKeys) * 100 : 100;
  submitRankingResult({
    speed: parseFloat(speed),
    accuracy: Math.round(accuracy * 10) / 10,
    miss: state.roundStats.miss,
  });
  addTypingScore(totalKeys);
}

// --- ランキング送信・表示 ---
// ログイン中は public.users.name を毎回優先して使う。
// ログインしておらず、名前もまだ端末に保存されていない場合は先に名前入力フォームを出し、
// 登録ボタンが押されたタイミングで初めて送信する。2回目以降は自動送信。
async function submitRankingResult(scoreInfo) {
  const mode = buildRankingMode(state);
  const linkedName = await getLinkedRankingName();
  const existingName = linkedName || getRankingName();

  if (existingName) {
    els.rankingNameSetup.style.display = "none";
    const result = await saveScoreToRanking({ name: existingName, ...mode, ...scoreInfo });
    if (!result.success) {
      console.error("submitRankingResult: 記録に失敗しました", result.error);
      alert("ランキングへの記録に失敗しました。通信状況をご確認のうえ、もう一度プレイしてお試しください。");
    }
    renderRanking(mode, existingName);
    renderGenreRankingOverview();
  } else {
    state.pendingRankingScore = { mode, scoreInfo };
    els.rankingPanel.style.display = "none";
    els.rankingNameSetup.style.display = "block";
    els.rankingNameInput.value = "";
    els.rankingNameInput.focus();
  }
}

async function renderRanking(mode, myName) {
  els.rankingPanel.style.display = "block";
  els.rankingList.innerHTML = "<li>読み込み中...</li>";
  const rows = await fetchGenreBestRanking(mode.genre, mode.difficulty);

  if (rows.length === 0) {
    els.rankingList.innerHTML = "<li>まだ記録がありません(あなたが1位です!)</li>";
    return;
  }

  els.rankingList.innerHTML = rows
    .map((row, i) => {
      const isMe = row.name === myName;
      return `<li class="${isMe ? "is-me" : ""}"><span><span class="ranking-rank">${i + 1}位</span>${escapeHtml(row.name)}</span><span>${Number(row.speed).toFixed(1)} 打/秒</span></li>`;
    })
    .join("");
}

els.rankingNameSaveBtn.addEventListener("click", async () => {
  const name = els.rankingNameInput.value.trim();
  if (!name) {
    els.rankingNameInput.focus();
    return;
  }
  setRankingName(name);
  els.rankingNameSetup.style.display = "none";

  const pending = state.pendingRankingScore;
  if (pending) {
    const result = await saveScoreToRanking({ name, ...pending.mode, ...pending.scoreInfo });
    if (result.success) {
      renderRanking(pending.mode, name);
      renderGenreRankingOverview();
      state.pendingRankingScore = null;
    } else {
      // 失敗時はpendingRankingScoreを残しておき、名前入力欄を再表示して
      // 「保存」を押し直せば同じ記録を再送信できるようにする。
      console.error("rankingNameSaveBtn: 記録に失敗しました", result.error);
      alert("ランキングへの記録に失敗しました。通信状況をご確認のうえ、もう一度「保存」を押してください。");
      els.rankingNameSetup.style.display = "block";
    }
  }
});

// --- 変換なしモード: ローマ字を1キーずつモーラ単位で判定する ---
function handleKeydown(e) {
  if (state.conversionMode !== "off") return;
  if (!state.engine || state.engine.isDone || state.roundOver) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  const key = e.key;
  if (!isTypableKey(key)) return;
  e.preventDefault();

  if (!state.startTime) {
    state.startTime = Date.now();
    startTicking();
    startPlateFlow();
  }

  const prevUnitIndex = state.engine.currentUnitIndex;
  const result = state.engine.handleKey(key);
  if (result.result === "ignored") return;

  const newUnitIndex = state.engine.currentUnitIndex;
  const lastCompletedIdx = newUnitIndex - 1;

  if (result.result === "miss") {
    state.roundStats.miss++;
    state.roundStats.keyMissMap[result.key] = (state.roundStats.keyMissMap[result.key] || 0) + 1;
    state.roundStats.keyAttemptMap[result.key] = (state.roundStats.keyAttemptMap[result.key] || 0) + 1;
    keyboard.flashMiss(result.key);
  } else {
    state.roundStats.correct++;
    state.roundStats.keyAttemptMap[result.key] = (state.roundStats.keyAttemptMap[result.key] || 0) + 1;
  }

  updateStatsDisplay();

  // 「ん」のnを打った直後に次のモーラを打つ、のように1キー入力の内部処理で
  // 前の単位が自動確定し現在位置が2つ以上進むことがある(結果がmissの場合も
  // 含む)。unit-complete時に渡るcompletedTextは最後に確定した単位の分だけ
  // なので、それより手前で飛び越えられた単位はここで代表パターンを使って
  // 確定表示にしておく。これを怠ると、そのモーラの表示更新が一切走らないまま
  // 次のキー入力まで残ってしまい、本来「現在位置」であるはずの文字の
  // 青ハイライトが一時的に表示されない(=背景が途切れて見える)原因になる。
  const skippedEnd = result.result === "unit-complete" ? lastCompletedIdx : lastCompletedIdx + 1;
  for (let i = prevUnitIndex; i < skippedEnd; i++) {
    const span = state.unitEls[i];
    span.className = "romaji-done";
    span.textContent = romajiDisplayText(state.engine.units[i].patterns[0]);
  }

  if (result.result === "unit-complete") {
    completeCurrentUnitSpan(lastCompletedIdx, result.completedText);
    if (state.engine.isDone) {
      state.roundStats.itemsDone++;
      setTimeout(nextItem, 150);
    }
  } else if (result.result === "progress") {
    updateCurrentUnitSpan();
  } else if (result.result === "miss" && newUnitIndex > prevUnitIndex) {
    // ミス判定であっても内部的に単位が進んでいれば、新しい現在位置を再描画する
    if (!state.engine.isDone) {
      updateCurrentUnitSpan();
    } else {
      keyboard.highlightExpected([]);
    }
  }
}

// --- 変換ありモード: 実際のIME入力を<textarea>にそのまま任せ、
//     打つたびにdisplay側の文字を色付けして進捗を見せる方式 ---
// (変換なしモードのromaji-lineの色付けと同じ考え方。Enterキーは
//  「確定」用の特別扱いをせず、textarea標準の改行挿入にそのまま任せる)

// textareaの高さを内容に合わせて伸縮させる(long-text時はCSS側のmax-heightで頭打ちになる)。
function autoResizeImeInput() {
  const ta = els.imeInput;
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + "px";
}

// 指定した文章内でfuriganaの単語が出現する位置を調べ、文字ごとに
// {start, len, reading} を割り当てる(renderConversionProgressでの<ruby>組み立て用)。
function buildFuriganaMarks(text, furiganaList) {
  const marks = new Array(text.length).fill(null);
  furiganaList.forEach(([word, reading]) => {
    let searchFrom = 0;
    let idx;
    while ((idx = text.indexOf(word, searchFrom)) !== -1) {
      let overlapped = false;
      for (let k = 0; k < word.length; k++) {
        if (marks[idx + k]) { overlapped = true; break; }
      }
      if (!overlapped) {
        for (let k = 0; k < word.length; k++) {
          marks[idx + k] = { start: idx, len: word.length, reading };
        }
      }
      searchFrom = idx + word.length;
    }
  });
  return marks;
}

// 入力のたびに呼ばれるメイン処理。typedとdisplay(お手本)を先頭から
// 1文字ずつ比べて、一致している部分を「入力済み」、次の1文字を「現在位置」、
// 一致しなくなった位置を「ミス」として色分け表示する。
// 最後まで完全一致したら自動的に次の問題へ進む(Enterでの確定操作は不要)。
function renderConversionProgress(skipMissCheck) {
  const item = state.currentItem;
  const target = item.display;
  const typed = els.imeInput.value;

  let matchedLen = 0;
  while (matchedLen < typed.length && matchedLen < target.length && typed[matchedLen] === target[matchedLen]) {
    matchedLen++;
  }
  // typedの方が長いのに、その位置で一致していない = 打ち間違えている
  // ただしIME変換中(未確定)は、確定前のひらがなが一時的にお手本の漢字と
  // 食い違って見えるだけなので、ミス判定そのものをスキップする。
  const hasMismatch = matchedLen < typed.length;

  if (skipMissCheck) {
    // 変換中は見た目の色分け(下記のhtml組み立て)だけ更新し、ミスカウント・
    // 不一致フラグの操作は行わない(確定後のinputイベントで改めて判定する)。
  } else {
    // 「これまでに正しく入力できた文字数」の最大値を更新できていれば、
    // その差分だけ打鍵数(correct)に計上する。設問を打ち終わるまで
    // 加算を待たず、1文字確定するたびにリアルタイムで反映するための処理。
    // (imeMaxMatchedは減らないので、打ち間違えて後退してから打ち直しても
    //  同じ文字が二重に計上されることはない)
    if (matchedLen > state.imeMaxMatched) {
      state.roundStats.correct += matchedLen - state.imeMaxMatched;
      state.imeMaxMatched = matchedLen;
      updateStatsDisplay();
    }

    if (hasMismatch && !state.imeMismatchActive) {
      state.roundStats.miss++;
      state.imeMismatchActive = true;
      els.imeInput.classList.add("ime-wrong");
      setTimeout(() => els.imeInput.classList.remove("ime-wrong"), 300);
      updateStatsDisplay();
    } else if (!hasMismatch) {
      state.imeMismatchActive = false;
    }
  }

  const furiganaOn = state.furiganaMode === "on" && item.furigana && item.furigana.length > 0;
  const marks = furiganaOn ? buildFuriganaMarks(target, item.furigana) : null;

  let html = "";
  for (let i = 0; i < target.length; i++) {
    const ch = target[i];
    const glyph = ch === "\n" ? "↵" : escapeHtml(ch);
    const cls = i < matchedLen ? "romaji-done"
      : i === matchedLen && hasMismatch ? "disp-wrong"
      : i === matchedLen ? "romaji-current"
      : "romaji-pending";

    const mark = marks && marks[i];
    if (mark && mark.start === i) html += "<ruby>";
    html += `<span class="${cls}">${glyph}</span>`;
    if (ch === "\n") html += "\n"; // white-space:pre-lineで実際の改行にする
    if (mark && mark.start + mark.len - 1 === i) html += `<rt>${escapeHtml(mark.reading)}</rt></ruby>`;
  }
  els.displayLine.innerHTML = html;

  if (els.displayLine.classList.contains("long-text")) {
    const currentSpan = els.displayLine.querySelector(".romaji-current, .disp-wrong");
    if (currentSpan) currentSpan.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  autoResizeImeInput();

  // IME変換中(未確定)は、たまたま現在の未確定文字列がお手本と一致して見えても
  // 完了扱いにはしない(確定後のinputイベントで改めて判定する)。
  if (!skipMissCheck && typed === target) {
    // 打鍵数(correct)は上のimeMaxMatched更新処理で既に加算済みのため、ここでは加算しない。
    state.roundStats.itemsDone++;
    state.imeMismatchActive = false;
    updateStatsDisplay();
    setTimeout(nextItem, 150);
  }
}

function handleImeInput(e) {
  if (!state.startTime && !state.roundOver) {
    state.startTime = Date.now();
    startTicking();
    startPlateFlow();
  }
  // ブラウザが付与するe.isComposingに加え、compositionstart/endで手動追跡している
  // state.isComposingも併用する(IME・ブラウザによってはisComposingの挙動に
  // ばらつきがあるため、二重にガードして変換中の誤ミス判定を確実に防ぐ)。
  const composing = (e && e.isComposing) || state.isComposing;
  renderConversionProgress(composing);
}

els.imeInput.addEventListener("input", handleImeInput);
els.imeInput.addEventListener("compositionstart", () => {
  state.isComposing = true;
});
els.imeInput.addEventListener("compositionend", () => {
  state.isComposing = false;
  // 確定直後の状態で改めてミス判定・完了判定を行う
  // (多くのブラウザではこの後にinputイベントも発火するが、
  //  imeMismatchActiveのガードにより二重カウントは発生しない)。
  renderConversionProgress(false);
});

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// カテゴリ(タイピング/ビジネス系/IT系/プログラミング)を切り替える。
// 各カテゴリ内で最後に選ばれていた(なければ先頭の)サブジャンルを、
// そのまま出題内容として反映する。
els.categoryButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    // ロック中(未アンロックの有料パック)は unlocks.js 側の購入フローに任せ、
    // ここでは何もしない。
    if (btn.classList.contains("is-locked")) return;

    els.categoryButtons.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    const category = btn.dataset.category;
    state.category = category;

    els.subgenreGroups.forEach(group => {
      group.style.display = group.dataset.categoryGroup === category ? "flex" : "none";
    });

    const activeGroup = document.querySelector(`.subgenre-bar[data-category-group="${category}"]`);
    const subBtns = Array.from(activeGroup.querySelectorAll(".genre-btn"));
    // ロック中(未アンロックの有料サブジャンル)は自動選択の対象から外す。
    // 「activeクラス付き・未ロック」→「先頭の未ロック」→(全部ロック中なら仕方なく)先頭、の優先順で選ぶ。
    const activeSubBtn =
      subBtns.find(b => b.classList.contains("active") && !b.classList.contains("is-locked")) ||
      subBtns.find(b => !b.classList.contains("is-locked")) ||
      subBtns[0];
    if (activeSubBtn) {
      subBtns.forEach(b => b.classList.remove("active"));
      activeSubBtn.classList.add("active");
      // ロック中のボタンは見た目だけ選択状態にし、実際の出題内容(state.genre)は変えない。
      // (unlocks.js側のクリックハンドラが購入フローを担当する)
      if (!activeSubBtn.classList.contains("is-locked")) {
        state.genre = activeSubBtn.dataset.genre;
        if (activeSubBtn.dataset.difficulty) state.difficulty = activeSubBtn.dataset.difficulty;
      }
    }
  });
});

// サブジャンル(易しい/ふつう/難しい、ビジネス用語/メール、など)の選択。
// アクティブ状態の切り替えは同じグループ内だけで行う(他カテゴリの選択を消さない)。
els.genreButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    // ロック中(未アンロックの有料パック)は unlocks.js 側の購入フローに任せ、
    // ここでは何もしない。
    if (btn.classList.contains("is-locked")) return;

    const group = btn.closest(".subgenre-bar");
    group.querySelectorAll(".genre-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.genre = btn.dataset.genre;
    if (btn.dataset.difficulty) {
      state.difficulty = btn.dataset.difficulty;
    }
  });
});

els.durationButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    els.durationButtons.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.duration = btn.dataset.duration === "unlimited" ? Infinity : parseInt(btn.dataset.duration, 10);
  });
});

els.modeButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    els.modeButtons.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.conversionMode = btn.dataset.mode;
  });
});

els.punctuationButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    els.punctuationButtons.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.punctuationMode = btn.dataset.punctuation;
  });
});

els.furiganaButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    els.furiganaButtons.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.furiganaMode = btn.dataset.furigana;
    // 練習中に切り替えた場合、今表示中の問題文にもすぐ反映する
    if (state.currentItem) {
      if (state.conversionMode === "on") {
        renderConversionProgress();
      } else {
        renderDisplayLine(state.currentItem);
      }
    }
  });
});

function showSetupScreen() {
  stopTicking();
  stopPlateFlow();
  state.roundOver = true;
  els.practiceScreen.style.display = "none";
  els.setupScreen.style.display = "block";
  window.scrollTo(0, 0);
  renderWeakKeys();
}

function showPracticeScreen() {
  // 選択中のサブジャンルが未購入(ロック中)のまま「はじめる」が押された場合、
  // 無関係な別ジャンルで練習を始めてしまわないよう、購入フロー(unlocks.js側)に
  // 委ねて練習開始はしない。
  const activeGroup = document.querySelector(`.subgenre-bar[data-category-group="${state.category}"]`);
  const lockedActiveBtn = activeGroup && activeGroup.querySelector(".genre-btn.active.is-locked");
  if (lockedActiveBtn) {
    lockedActiveBtn.click();
    return;
  }

  els.setupScreen.style.display = "none";
  els.practiceScreen.style.display = "block";
  window.scrollTo(0, window.innerHeight / 2);
  startRound();
}

els.startBtn.addEventListener("click", showPracticeScreen);
els.backBtn.addEventListener("click", showSetupScreen);

els.restartBtn.addEventListener("click", startRound);

els.resetStatsBtn.addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEY);
  renderWeakKeys();
});

window.addEventListener("keydown", handleKeydown);
window.addEventListener("keydown", () => {
  // 既に非表示なら何もしない(打鍵のたびに毎回同じ値を書き込むだけの無駄を防ぐ)
  if (els.focusHint.style.display !== "none") {
    els.focusHint.style.display = "none";
  }
});

// Escキー: 通常モードは即ホームへ。無制限モードは1回目で結果表示、2回目でホームへ。
function handleEscKey(e) {
  if (e.key !== "Escape") return;
  if (els.practiceScreen.style.display === "none") return;
  e.preventDefault();

  if (isUnlimitedMode()) {
    if (!state.roundOver) {
      finishRound();
    } else {
      showSetupScreen();
    }
  } else {
    showSetupScreen();
  }
}
window.addEventListener("keydown", handleEscKey);

renderWeakKeys();
