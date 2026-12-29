/* ==========================================================================
   红笺精背 · 2027 专升本政治【新思想+毛概】核心交互引擎
   零依赖纯前端 · 支持离线 file:// 打开、艾宾浩斯 SRS、挖空默写、多题型刷题、语音连播
   ========================================================================== */
(function () {
  "use strict";

  const STORAGE_KEY = "hongjian_zhengzhi_2027_v1";
  const DAY_MS = 24 * 60 * 60 * 1000;

  const IMPORTANCE_META = {
    extreme: { label: "极重点", rank: 5, cls: "badge-imp-extreme" },
    super: { label: "超重点", rank: 4, cls: "badge-imp-super" },
    key: { label: "重点背诵", rank: 3, cls: "badge-imp-key" },
    normal: { label: "正常背诵", rank: 2, cls: "badge-imp-normal" },
    optional: { label: "选择性背诵", rank: 1, cls: "badge-imp-optional" },
  };

  // =========================================================================
  // Data Loading & Indexing
  // =========================================================================
  const NOTES = window.NOTES_DATA || { meta: {}, chapters: [], items: [] };
  const QUIZ_BANK = Array.isArray(window.QUIZ_DATA) ? window.QUIZ_DATA : [];

  const CHAPTER_MAP = new Map();
  NOTES.chapters.forEach((c) => CHAPTER_MAP.set(c.id, c));

  const ITEM_MAP = new Map();
  NOTES.items.forEach((it) => ITEM_MAP.set(it.id, it));

  // =========================================================================
  // Persistent State (localStorage)
  // =========================================================================
  function defaultStore() {
    return {
      theme: "light",
      goalFilter: "90", // "90" | "80" | "70" | "sprint"
      settings: {
        dailyGoal: 15,
        showLogicByDefault: false,
      },
      srs: {}, // itemId -> { reps, interval, ease, dueAt, lapses, rounds, lastRatedAt }
      favorites: {}, // itemId -> true
      userNotes: {}, // itemId -> string
      quizStats: {}, // quizId -> { attempts, wrong, lastCorrect, lastAt }
      essayHistory: [], // [{ date, total, hitPoints, totalPoints, score }]
      streak: { days: 0, lastDate: "" },
      dailyLog: {}, // "YYYY-MM-DD" -> { studiedIds: [], quizDone: 0 }
    };
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultStore();
      const parsed = JSON.parse(raw);
      return Object.assign(defaultStore(), parsed, {
        settings: Object.assign(defaultStore().settings, parsed.settings || {}),
      });
    } catch (_) {
      return defaultStore();
    }
  }

  let store = loadStore();

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (_) {
      showToast("本地存储空间不足，建议导出 JSON 备份");
    }
    updateNavBadges();
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function recordDailyActivity(itemId, isQuiz) {
    const today = todayStr();
    if (!store.dailyLog[today]) {
      store.dailyLog[today] = { studiedIds: [], quizDone: 0 };
    }
    if (itemId && !store.dailyLog[today].studiedIds.includes(itemId)) {
      store.dailyLog[today].studiedIds.push(itemId);
    }
    if (isQuiz) {
      store.dailyLog[today].quizDone += 1;
    }
    if (store.streak.lastDate !== today) {
      const yesterday = new Date(Date.now() - DAY_MS);
      const yStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`;
      store.streak.days = store.streak.lastDate === yStr ? store.streak.days + 1 : 1;
      store.streak.lastDate = today;
    }
  }

  // =========================================================================
  // UI Runtime State
  // =========================================================================
  const ui = {
    mode: "flashcard", // flashcard | cloze | quiz | reader | dashboard
    // Flashcard state
    fc: {
      subject: "all",
      chapterId: "all",
      scope: "due", // due | new | weak | fav | all
      shuffle: false,
      queue: [],
      index: 0,
      flipped: false,
      showLogic: false,
      showScratch: false,
      scratchText: "",
      backRedMask: false,
    },
    // Cloze state
    cloze: {
      subject: "all",
      chapterId: "all",
      scope: "all", // all | weak | fav | unmastered
      subMode: "tap", // tap | type | sentence
      queue: [],
      index: 0,
      revealedSet: new Set(),
      typedValues: {},
      graded: false,
      gradeSummary: null,
    },
    // Quiz state
    quiz: {
      subMode: "bank", // bank | essay
      subject: "all",
      chapterId: "all",
      qType: "all", // all | single | multiple | match | wrong
      shuffle: false,
      queue: [],
      index: 0,
      selectedKeys: new Set(),
      submitted: false,
      // Match state
      matchLeftPicked: null,
      matchPairsDone: new Set(),
      matchRightOrder: [],
      matchWrongFlash: null,
      // Essay mock exam state
      essayQueue: [],
      essayIndex: 0,
      essayRevealed: false,
      essayChecked: new Set(),
      essayResults: [],
      essayFinished: false,
    },
    // Reader state
    reader: {
      chapterId: (NOTES.chapters[0] && NOTES.chapters[0].id) || "mg-00",
      redMask: false,
      showLogic: true,
      highlightItemId: null,
    },
    // Audio TTS state
    audio: {
      visible: false,
      playing: false,
      rate: 1.0,
      autoNext: true,
      playlist: [],
      pos: 0,
      chunkIdx: 0,
      chunks: [],
      speakingItemId: null,
    },
  };

  // =========================================================================
  // Utilities & Formatting
  // =========================================================================
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function stripMarkers(s) {
    return String(s || "").replace(/\[\[(.*?)\]\]/g, "$1");
  }

  function renderHighlighted(text, autoMaskWhenNone) {
    if (!text) return "";
    const str = String(text);
    const hasExplicit = /\[\[.+?\]\]/.test(str);
    const source = !hasExplicit && autoMaskWhenNone ? extractAutoClozeText(str) : str;
    const kwCls = hasExplicit ? "kw" : "kw-auto";
    const parts = source.split(/(\[\[.*?\]\])/g);
    return parts
      .map((part) => {
        if (part.startsWith("[[") && part.endsWith("]]")) {
          const inner = part.slice(2, -2);
          return `<mark class="${kwCls}" data-peekable="1">${escHtml(inner)}</mark>`;
        }
        return escHtml(part);
      })
      .join("");
  }

  function matchesGoalFilter(importance) {
    const g = store.goalFilter;
    if (g === "90") return true;
    if (g === "80") return importance !== "optional";
    if (g === "70") return importance === "extreme" || importance === "super" || importance === "key";
    if (g === "sprint") return importance === "extreme" || importance === "super";
    return true;
  }

  function getFilteredItems({ subject = "all", chapterId = "all", ignoreGoal = false } = {}) {
    return NOTES.items.filter((it) => {
      if (!ignoreGoal && !matchesGoalFilter(it.importance)) return false;
      if (subject !== "all" && it.subject !== subject) return false;
      if (chapterId !== "all" && it.chapterId !== chapterId) return false;
      return true;
    });
  }

  function getSrs(itemId) {
    return (
      store.srs[itemId] || {
        reps: 0,
        interval: 0,
        ease: 2.5,
        dueAt: 0,
        lapses: 0,
        rounds: 0,
        lastRatedAt: 0,
      }
    );
  }

  function isDue(itemId) {
    const s = store.srs[itemId];
    if (!s || !s.lastRatedAt) return false;
    return s.dueAt <= Date.now();
  }

  function isMastered(itemId) {
    const s = store.srs[itemId];
    return Boolean(s && s.rounds >= 3);
  }

  function shuffleArr(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function showToast(msg) {
    const box = document.getElementById("toast-container");
    if (!box) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 2200);
  }

  function renderImpBadge(item) {
    const meta = IMPORTANCE_META[item.importance] || IMPORTANCE_META.normal;
    const label = item.importanceRaw ? item.importanceRaw.replace(/[！!（）()【】\[\]]/g, "") : meta.label;
    return `<span class="badge ${meta.cls}">${escHtml(label || meta.label)}</span>`;
  }

  function renderSubjectBadge(item) {
    const chap = CHAPTER_MAP.get(item.chapterId);
    const subLabel = item.subject === "maogai" ? "毛概" : "新思想";
    const cls = item.subject === "maogai" ? "badge-maogai" : "badge-xinsixiang";
    const chNum = chap ? chap.num : "";
    return `<span class="badge ${cls}">${subLabel} · ${escHtml(chNum)}</span>`;
  }

  function renderRoundBadge(itemId) {
    const s = getSrs(itemId);
    if (s.rounds >= 3) return `<span class="badge badge-round">✓ 三轮通关</span>`;
    if (s.rounds > 0) return `<span class="badge badge-round">第 ${s.rounds}/3 轮</span>`;
    return "";
  }

  function renderPagesBadge(item) {
    if (!item.pages || !item.pages.length) return "";
    const p = item.pages.length === 1 ? `P.${item.pages[0]}` : `P.${item.pages[0]}-${item.pages[item.pages.length - 1]}`;
    return `<span class="badge-page">${p}</span>`;
  }

  function renderChapterOptions(subject, selectedId) {
    const chaps = NOTES.chapters.filter((c) => subject === "all" || c.subject === subject);
    let html = `<option value="all"${selectedId === "all" ? " selected" : ""}>全部章节 (${chaps.length}章)</option>`;
    const mg = chaps.filter((c) => c.subject === "maogai");
    const xsx = chaps.filter((c) => c.subject === "xinsixiang");
    if (mg.length) {
      html += `<optgroup label="【毛概】毛泽东思想和中国特色社会主义理论体系概论">`;
      mg.forEach((c) => {
        const star = c.isKeyChapter ? "★ " : "";
        html += `<option value="${c.id}"${selectedId === c.id ? " selected" : ""}>${star}${escHtml(c.num)} ${escHtml(c.title)}</option>`;
      });
      html += `</optgroup>`;
    }
    if (xsx.length) {
      html += `<optgroup label="【新思想】习近平新时代中国特色社会主义思想概论">`;
      xsx.forEach((c) => {
        const star = c.isKeyChapter ? "★ " : "";
        html += `<option value="${c.id}"${selectedId === c.id ? " selected" : ""}>${star}${escHtml(c.num)} ${escHtml(c.title)}</option>`;
      });
      html += `</optgroup>`;
    }
    return html;
  }

  // Render full structured answer body for a note card
  function renderItemBodyHtml(item, { showLogic = true, redMask = false } = {}) {
    let html = `<div class="note-body-content${redMask ? " red-masked" : ""}">`;

    if (showLogic && item.logic) {
      html += `<div class="logic-banner"><strong>💡 背诵逻辑：</strong><span>${escHtml(item.logic)}</span></div>`;
    }

    if (item.points && item.points.length) {
      html += `<div class="points-list">`;
      item.points.forEach((pt) => {
        html += `<div class="point-item">`;
        if (pt.label) html += `<span class="point-label">${escHtml(pt.label)}</span>`;
        if (pt.heading) {
          const sep = pt.text ? "：" : "";
          html += `<span class="point-heading">${renderHighlighted(pt.heading, false)}${sep}</span>`;
        }
        if (pt.text) html += `<span>${renderHighlighted(pt.text, redMask)}</span>`;
        if (pt.mnemonic) {
          const cleanM = String(pt.mnemonic).replace(/^[【\[]?(?:记忆|口诀)[:：]?\s*/, "").replace(/[】\]]$/, "");
          html += `<span class="point-mnemonic">口诀：${escHtml(cleanM)}</span>`;
        }
        if (pt.subpoints && pt.subpoints.length) {
          html += `<div class="subpoints-list">`;
          pt.subpoints.forEach((sp) => {
            html += `<div class="subpoint-item">`;
            if (sp.label) html += `<span class="subpoint-label">${escHtml(sp.label)}</span>`;
            html += `<span>${renderHighlighted(sp.text, redMask)}</span>`;
            html += `</div>`;
          });
          html += `</div>`;
        }
        html += `</div>`;
      });
      html += `</div>`;
    }

    if (item.tables && item.tables.length) {
      item.tables.forEach((tbl) => {
        html += `<div class="note-table-wrap">`;
        if (tbl.title) html += `<div class="note-table-title">📊 ${escHtml(tbl.title)}</div>`;
        html += `<table class="note-table">`;
        if (tbl.headers && tbl.headers.length) {
          html += `<thead><tr>${tbl.headers.map((h) => `<th>${renderHighlighted(h)}</th>`).join("")}</tr></thead>`;
        }
        if (tbl.rows && tbl.rows.length) {
          html += `<tbody>${tbl.rows
            .map((r) => `<tr>${r.map((cell) => `<td>${renderHighlighted(cell)}</td>`).join("")}</tr>`)
            .join("")}</tbody>`;
        }
        html += `</table></div>`;
      });
    }

    if (item.callouts && item.callouts.length) {
      item.callouts.forEach((co) => {
        html += `<div class="callout-box">`;
        if (co.title) html += `<div class="callout-title">📌 ${escHtml(co.title)}</div>`;
        html += `<div>${renderHighlighted(co.content).replace(/\n/g, "<br/>")}</div>`;
        html += `</div>`;
      });
    }

    if (item.notes) {
      html += `<div class="extra-note">📝 批注：${renderHighlighted(item.notes)}</div>`;
    }

    html += `</div>`;
    return html;
  }

  // =========================================================================
  // SRS (Ebbinghaus / SM-2) Algorithm
  // =========================================================================
  function previewNextInterval(itemId, quality) {
    const s = getSrs(itemId);
    if (quality === 1) return "本轮重背";
    if (quality === 2) return s.interval > 1 ? `${Math.max(1, Math.round(s.interval * 0.8))}天后` : "1天后";
    if (quality === 3) {
      if (s.reps === 0) return "1天后";
      if (s.reps === 1) return "3天后";
      return `${Math.round(s.interval * s.ease)}天后`;
    }
    // quality === 4
    if (s.reps === 0) return "4天后";
    if (s.reps === 1) return "7天后";
    return `${Math.round(s.interval * s.ease * 1.3)}天后`;
  }

  function rateCard(itemId, quality) {
    const now = Date.now();
    const s = Object.assign({}, getSrs(itemId));
    s.lastRatedAt = now;

    if (quality === 1) {
      // Again: forgot
      s.reps = 0;
      s.interval = 0;
      s.ease = Math.max(1.3, s.ease - 0.2);
      s.lapses = (s.lapses || 0) + 1;
      s.dueAt = now + 5 * 60 * 1000;
    } else if (quality === 2) {
      // Hard
      s.reps = Math.max(1, s.reps);
      s.interval = s.interval > 1 ? Math.max(1, Math.round(s.interval * 0.85)) : 1;
      s.ease = Math.max(1.3, s.ease - 0.12);
      s.dueAt = now + s.interval * DAY_MS;
      s.rounds = Math.min(3, Math.max(s.rounds || 0, 1));
    } else if (quality === 3) {
      // Good
      if (s.reps === 0) s.interval = 1;
      else if (s.reps === 1) s.interval = 3;
      else s.interval = Math.max(4, Math.round(s.interval * s.ease));
      s.reps += 1;
      s.dueAt = now + s.interval * DAY_MS;
      s.rounds = Math.min(3, (s.rounds || 0) + 1);
    } else {
      // Easy
      if (s.reps === 0) s.interval = 4;
      else if (s.reps === 1) s.interval = 7;
      else s.interval = Math.max(7, Math.round(s.interval * s.ease * 1.3));
      s.reps += 1;
      s.ease = Math.min(3.0, s.ease + 0.12);
      s.dueAt = now + s.interval * DAY_MS;
      s.rounds = Math.min(3, (s.rounds || 0) + 1);
    }

    store.srs[itemId] = s;
    recordDailyActivity(itemId, false);
    saveStore();
  }

  function markCardLapse(itemId) {
    const s = Object.assign({}, getSrs(itemId));
    s.lapses = (s.lapses || 0) + 1;
    s.dueAt = Date.now();
    s.lastRatedAt = Date.now();
    store.srs[itemId] = s;
    recordDailyActivity(itemId, false);
    saveStore();
  }

  // =========================================================================
  // Global Badges & Theme
  // =========================================================================
  function updateNavBadges() {
    const items = getFilteredItems();
    let dueCount = 0;
    let weakCount = 0;
    items.forEach((it) => {
      const s = store.srs[it.id];
      if (s && s.lastRatedAt && s.dueAt <= Date.now()) dueCount++;
      if (s && s.lapses > 0) weakCount++;
    });

    const dueBadge = document.getElementById("due-tab-badge");
    const mDot = document.getElementById("mnav-due-dot");
    if (dueBadge) {
      dueBadge.textContent = dueCount;
      dueBadge.hidden = dueCount === 0;
    }
    if (mDot) mDot.hidden = dueCount === 0;

    const weakBadge = document.getElementById("weak-tab-badge");
    if (weakBadge) {
      weakBadge.textContent = weakCount;
      weakBadge.hidden = weakCount === 0;
    }
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", store.theme);
    const icon = document.getElementById("theme-icon");
    if (icon) icon.textContent = store.theme === "dark" ? "☀️" : "🌙";
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", store.theme === "dark" ? "#121519" : "#FAF8F4");
  }

  // =========================================================================
  // Mode 1: Flashcard SRS
  // =========================================================================
  function rebuildFlashcardQueue(preserveItemId) {
    const base = getFilteredItems({ subject: ui.fc.subject, chapterId: ui.fc.chapterId });
    const now = Date.now();
    let list = [];
    if (ui.fc.scope === "due") {
      // Due cards first, then unseen cards so user always has cards to study!
      const due = base.filter((it) => {
        const s = store.srs[it.id];
        return s && s.lastRatedAt && s.dueAt <= now;
      });
      const unseen = base.filter((it) => !store.srs[it.id] || !store.srs[it.id].lastRatedAt);
      list = due.length > 0 ? due.concat(unseen) : unseen.length > 0 ? unseen : base;
    } else if (ui.fc.scope === "new") {
      list = base.filter((it) => !store.srs[it.id] || !store.srs[it.id].lastRatedAt);
    } else if (ui.fc.scope === "weak") {
      list = base
        .filter((it) => store.srs[it.id] && store.srs[it.id].lapses > 0)
        .sort((a, b) => (store.srs[b.id].lapses || 0) - (store.srs[a.id].lapses || 0));
    } else if (ui.fc.scope === "fav") {
      list = base.filter((it) => store.favorites[it.id]);
    } else {
      list = base.slice();
    }

    if (ui.fc.shuffle) list = shuffleArr(list);
    ui.fc.queue = list.map((it) => it.id);

    if (preserveItemId) {
      const idx = ui.fc.queue.indexOf(preserveItemId);
      ui.fc.index = idx >= 0 ? idx : 0;
    } else if (ui.fc.index >= ui.fc.queue.length) {
      ui.fc.index = 0;
    }
    resetFlashcardTurn();
  }

  function resetFlashcardTurn() {
    ui.fc.flipped = false;
    ui.fc.showLogic = Boolean(store.settings.showLogicByDefault);
    ui.fc.scratchText = "";
    ui.fc.backRedMask = false;
  }

  function renderFlashcardMode(root) {
    if (!ui.fc.queue.length) rebuildFlashcardQueue();
    const filteredBase = getFilteredItems({ subject: ui.fc.subject, chapterId: ui.fc.chapterId });
    const now = Date.now();
    const dueCnt = filteredBase.filter((it) => store.srs[it.id] && store.srs[it.id].lastRatedAt && store.srs[it.id].dueAt <= now).length;
    const newCnt = filteredBase.filter((it) => !store.srs[it.id] || !store.srs[it.id].lastRatedAt).length;
    const weakCnt = filteredBase.filter((it) => store.srs[it.id] && store.srs[it.id].lapses > 0).length;
    const favCnt = filteredBase.filter((it) => store.favorites[it.id]).length;

    let toolbar = `
      <div class="sub-toolbar">
        <div class="chip-group">
          <button class="chip${ui.fc.subject === "all" ? " active" : ""}" data-fc-sub="all">全部</button>
          <button class="chip${ui.fc.subject === "maogai" ? " active-maogai" : ""}" data-fc-sub="maogai">毛概</button>
          <button class="chip${ui.fc.subject === "xinsixiang" ? " active-xinsixiang" : ""}" data-fc-sub="xinsixiang">新思想</button>
        </div>
        <select id="fc-chap-select" class="select-control" aria-label="选择章节">
          ${renderChapterOptions(ui.fc.subject, ui.fc.chapterId)}
        </select>
        <div class="chip-group">
          <button class="chip${ui.fc.scope === "due" ? " active" : ""}" data-fc-scope="due">今日推荐 <span class="chip-count">${dueCnt + newCnt}</span></button>
          <button class="chip${ui.fc.scope === "new" ? " active" : ""}" data-fc-scope="new">未背 <span class="chip-count">${newCnt}</span></button>
          <button class="chip${ui.fc.scope === "weak" ? " active" : ""}" data-fc-scope="weak">易忘 <span class="chip-count">${weakCnt}</span></button>
          <button class="chip${ui.fc.scope === "fav" ? " active" : ""}" data-fc-scope="fav">★收藏 <span class="chip-count">${favCnt}</span></button>
          <button class="chip${ui.fc.scope === "all" ? " active" : ""}" data-fc-scope="all">全部 <span class="chip-count">${filteredBase.length}</span></button>
        </div>
        <div class="toolbar-spacer"></div>
        <label class="audio-auto-wrap">
          <input type="checkbox" id="fc-shuffle-cb"${ui.fc.shuffle ? " checked" : ""}/>
          <span>随机乱序</span>
        </label>
      </div>
    `;

    const curId = ui.fc.queue[ui.fc.index];
    const item = curId ? ITEM_MAP.get(curId) : null;

    if (!item) {
      root.innerHTML =
        toolbar +
        `<div class="empty-state">
          <div class="empty-icon">🎉</div>
          <h3>当前筛选范围内暂无待背考点</h3>
          <p style="color:var(--text-muted); margin-bottom:16px;">你可以切换“全部”范围或调整顶部目标分数分层继续巩固。</p>
          <button class="btn btn-primary" id="fc-reset-scope-btn">查看全部考点</button>
        </div>`;
      bindFlashcardEvents(root);
      return;
    }

    const srs = getSrs(item.id);
    const isFav = Boolean(store.favorites[item.id]);
    const pct = Math.round(((ui.fc.index + 1) / ui.fc.queue.length) * 100);
    const totalPts = (item.points || []).length;
    const angles = item.questionAngles && item.questionAngles.length ? item.questionAngles : [item.autoPrompt || `请完整背诵：${item.title}`];

    const todayStudied = (store.dailyLog[todayStr()] && store.dailyLog[todayStr()].studiedIds.length) || 0;
    const masteredInQueue = ui.fc.queue.filter((id) => isMastered(id)).length;

    let cardHtml = `
      <div class="stage-grid">
        <section class="flashcard-shell">
          <div class="fc-top-bar">
            <div class="fc-meta-left">
              ${renderSubjectBadge(item)}
              ${renderImpBadge(item)}
              ${renderPagesBadge(item)}
              ${renderRoundBadge(item.id)}
              ${srs.lapses > 0 ? `<span class="badge badge-lapse">曾忘 ${srs.lapses} 次</span>` : ""}
            </div>
            <div class="fc-meta-right">
              <button type="button" class="btn btn-ghost btn-sm" id="fc-speak-btn" title="朗读本考点">🔊 朗读</button>
              <button type="button" class="btn btn-ghost btn-sm" id="fc-to-cloze-btn" title="对该考点进行挖空默写">✍️ 去挖空</button>
              <button type="button" class="btn btn-ghost btn-sm" id="fc-fav-btn" title="收藏/取消收藏">${isFav ? "★ 已收藏" : "☆ 收藏"}</button>
            </div>
          </div>
          <div class="fc-progress-line"><div class="fc-progress-fill" style="width:${pct}%"></div></div>

          <div class="fc-body">
            ${item.examTopic ? `<div class="fc-exam-topic">${escHtml(item.examTopic)}</div>` : ""}
            <h2 class="fc-title">${escHtml(item.title)}</h2>

            <div class="angle-box">
              <div class="angle-label">🎯 设问角度 / 背诵提问</div>
              <ul class="angle-list">
                ${angles.map((a) => `<li>${escHtml(a)}</li>`).join("")}
              </ul>
            </div>

            <div class="fc-front-prompt-meta">
              <span>📋 共 <strong>${totalPts}</strong> 个核心要点${item.tables && item.tables.length ? ` · 含 ${item.tables.length} 张总结表` : ""}${item.callouts && item.callouts.length ? ` · 含易混辨析` : ""}</span>
              ${item.logic ? `<button type="button" class="btn btn-outline btn-sm" id="fc-toggle-logic-btn">${ui.fc.showLogic ? "隐藏背诵口诀" : "💡 提示背诵逻辑/口诀"}</button>` : ""}
              <button type="button" class="btn btn-outline btn-sm" id="fc-toggle-scratch-btn">${ui.fc.showScratch ? "收起默写框" : "📝 边默写边回忆"}</button>
            </div>

            ${ui.fc.showLogic && item.logic ? `<div class="logic-banner"><strong>💡 背诵逻辑：</strong><span>${escHtml(item.logic)}</span></div>` : ""}

            ${
              ui.fc.showScratch
                ? `<div class="fc-scratchpad-wrap">
                    <textarea id="fc-scratch-input" class="fc-scratchpad" placeholder="在这里先默写核心关键词或要点框架，再翻面核对...">${escHtml(ui.fc.scratchText)}</textarea>
                  </div>`
                : ""
            }

            ${
              !ui.fc.flipped
                ? `<div class="fc-flip-cta">
                    <button type="button" class="btn btn-primary btn-lg" id="fc-flip-btn">查看完整答案（Space）</button>
                  </div>`
                : `<div class="fc-answer-header">
                    <span class="fc-answer-label">✅ 标准高分背诵答案</span>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      <button type="button" class="btn btn-outline btn-sm" id="fc-mask-red-btn">${ui.fc.backRedMask ? "🔴 关闭红膜遮挡" : "🔴 红膜遮挡红字"}</button>
                      <button type="button" class="btn btn-ghost btn-sm" id="fc-hide-ans-btn">收起答案</button>
                    </div>
                  </div>
                  ${renderItemBodyHtml(item, { showLogic: false, redMask: ui.fc.backRedMask })}
                  <div style="margin-top:14px;">
                    <textarea id="fc-user-note" class="fc-scratchpad" style="min-height:56px;" placeholder="添加你自己的助记联想 / 专属口诀（自动保存）...">${escHtml(store.userNotes[item.id] || "")}</textarea>
                  </div>`
            }
          </div>

          <div class="fc-footer">
            ${
              ui.fc.flipped
                ? `<div class="srs-rating-grid">
                    <button type="button" class="srs-btn srs-again" data-srs-rate="1">
                      <span class="srs-btn-title">1 · 完全忘了</span>
                      <span class="srs-btn-sub">${previewNextInterval(item.id, 1)}</span>
                    </button>
                    <button type="button" class="srs-btn srs-hard" data-srs-rate="2">
                      <span class="srs-btn-title">2 · 有点模糊</span>
                      <span class="srs-btn-sub">${previewNextInterval(item.id, 2)}</span>
                    </button>
                    <button type="button" class="srs-btn srs-good" data-srs-rate="3">
                      <span class="srs-btn-title">3 · 基本记住</span>
                      <span class="srs-btn-sub">${previewNextInterval(item.id, 3)}</span>
                    </button>
                    <button type="button" class="srs-btn srs-easy" data-srs-rate="4">
                      <span class="srs-btn-title">4 · 烂熟于心</span>
                      <span class="srs-btn-sub">${previewNextInterval(item.id, 4)}</span>
                    </button>
                  </div>`
                : `<div style="text-align:center; font-size:13px; color:var(--text-muted);">先在脑海中回想要点与红字关键词，再按 <kbd>Space</kbd> 核对并按艾宾浩斯记忆曲线打分</div>`
            }
            <div class="fc-nav-row">
              <button type="button" class="btn btn-outline btn-sm" id="fc-prev-btn">← 上一考点</button>
              <span>第 <strong>${ui.fc.index + 1}</strong> / ${ui.fc.queue.length} 个考点</span>
              <button type="button" class="btn btn-outline btn-sm" id="fc-next-btn">下一考点 →</button>
            </div>
          </div>
        </section>

        <aside class="side-panel">
          <div class="side-stats-row">
            <div class="mini-stat">
              <div class="mini-stat-val" style="color:var(--crimson);">${todayStudied}/${store.settings.dailyGoal}</div>
              <div class="mini-stat-lbl">今日已背目标</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-val" style="color:var(--success);">${masteredInQueue}/${ui.fc.queue.length}</div>
              <div class="mini-stat-lbl">队列三轮通关</div>
            </div>
          </div>
          <div class="side-section-head">
            <span>考点导航卡 (${ui.fc.queue.length})</span>
            <span style="font-weight:500; font-size:11px; color:var(--text-muted);">绿=三轮 红=曾忘</span>
          </div>
          <div class="card-index-grid">
            ${ui.fc.queue
              .map((id, i) => {
                const st = store.srs[id];
                let cls = "idx-cell";
                if (i === ui.fc.index) cls += " current";
                else if (st && st.rounds >= 3) cls += " mastered";
                else if (st && st.lapses > 0) cls += " lapsed";
                const itObj = ITEM_MAP.get(id);
                return `<button type="button" class="${cls}" data-fc-jump="${i}" title="${escHtml(itObj ? itObj.title : "")}">${i + 1}</button>`;
              })
              .join("")}
          </div>
        </aside>
      </div>
    `;

    root.innerHTML = toolbar + cardHtml;
    bindFlashcardEvents(root);
  }

  function bindFlashcardEvents(root) {
    root.querySelectorAll("[data-fc-sub]").forEach((btn) =>
      btn.addEventListener("click", () => {
        ui.fc.subject = btn.dataset.fcSub;
        ui.fc.chapterId = "all";
        rebuildFlashcardQueue();
        render();
      })
    );
    const chapSel = root.querySelector("#fc-chap-select");
    if (chapSel) {
      chapSel.addEventListener("change", () => {
        ui.fc.chapterId = chapSel.value;
        rebuildFlashcardQueue();
        render();
      });
    }
    root.querySelectorAll("[data-fc-scope]").forEach((btn) =>
      btn.addEventListener("click", () => {
        ui.fc.scope = btn.dataset.fcScope;
        rebuildFlashcardQueue();
        render();
      })
    );
    const shuf = root.querySelector("#fc-shuffle-cb");
    if (shuf) {
      shuf.addEventListener("change", () => {
        ui.fc.shuffle = shuf.checked;
        rebuildFlashcardQueue();
        render();
      });
    }
    const resetScope = root.querySelector("#fc-reset-scope-btn");
    if (resetScope) {
      resetScope.addEventListener("click", () => {
        ui.fc.scope = "all";
        rebuildFlashcardQueue();
        render();
      });
    }

    const curId = ui.fc.queue[ui.fc.index];
    const flipBtn = root.querySelector("#fc-flip-btn");
    if (flipBtn) {
      flipBtn.addEventListener("click", () => {
        ui.fc.flipped = true;
        render();
      });
    }
    const hideAns = root.querySelector("#fc-hide-ans-btn");
    if (hideAns) {
      hideAns.addEventListener("click", () => {
        ui.fc.flipped = false;
        render();
      });
    }
    const logicBtn = root.querySelector("#fc-toggle-logic-btn");
    if (logicBtn) {
      logicBtn.addEventListener("click", () => {
        ui.fc.showLogic = !ui.fc.showLogic;
        render();
      });
    }
    const scratchBtn = root.querySelector("#fc-toggle-scratch-btn");
    if (scratchBtn) {
      scratchBtn.addEventListener("click", () => {
        ui.fc.showScratch = !ui.fc.showScratch;
        render();
      });
    }
    const scratchInput = root.querySelector("#fc-scratch-input");
    if (scratchInput) {
      scratchInput.addEventListener("input", () => {
        ui.fc.scratchText = scratchInput.value;
      });
    }
    const userNote = root.querySelector("#fc-user-note");
    if (userNote && curId) {
      userNote.addEventListener("input", () => {
        const val = userNote.value.trim();
        if (val) store.userNotes[curId] = val;
        else delete store.userNotes[curId];
        saveStore();
      });
    }
    const maskBtn = root.querySelector("#fc-mask-red-btn");
    if (maskBtn) {
      maskBtn.addEventListener("click", () => {
        ui.fc.backRedMask = !ui.fc.backRedMask;
        render();
      });
    }
    const favBtn = root.querySelector("#fc-fav-btn");
    if (favBtn && curId) {
      favBtn.addEventListener("click", () => {
        if (store.favorites[curId]) delete store.favorites[curId];
        else store.favorites[curId] = true;
        saveStore();
        render();
      });
    }
    const speakBtn = root.querySelector("#fc-speak-btn");
    if (speakBtn && curId) {
      speakBtn.addEventListener("click", () => startAudioPlaylist(ui.fc.queue, ui.fc.index));
    }
    const toClozeBtn = root.querySelector("#fc-to-cloze-btn");
    if (toClozeBtn && curId) {
      toClozeBtn.addEventListener("click", () => jumpToClozeItem(curId));
    }
    const prevBtn = root.querySelector("#fc-prev-btn");
    if (prevBtn) {
      prevBtn.addEventListener("click", () => {
        if (ui.fc.index > 0) {
          ui.fc.index--;
          resetFlashcardTurn();
          render();
        }
      });
    }
    const nextBtn = root.querySelector("#fc-next-btn");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        if (ui.fc.index < ui.fc.queue.length - 1) {
          ui.fc.index++;
          resetFlashcardTurn();
          render();
        } else {
          showToast("已是本队列最后一个考点！");
        }
      });
    }
    root.querySelectorAll("[data-srs-rate]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const q = Number(btn.dataset.srsRate);
        handleFlashcardRate(q);
      })
    );
    root.querySelectorAll("[data-fc-jump]").forEach((btn) =>
      btn.addEventListener("click", () => {
        ui.fc.index = Number(btn.dataset.fcJump);
        resetFlashcardTurn();
        render();
      })
    );
    bindPeekableKeywords(root);
  }

  function handleFlashcardRate(quality) {
    const curId = ui.fc.queue[ui.fc.index];
    if (!curId) return;
    rateCard(curId, quality);

    if (quality === 1) {
      // Re-insert 3 slots ahead so user reinforces immediately in this session!
      const insertPos = Math.min(ui.fc.queue.length, ui.fc.index + 4);
      ui.fc.queue.splice(insertPos, 0, curId);
      showToast("已加入本轮重背队列，稍后再次巩固");
    } else if (quality === 4) {
      const s = getSrs(curId);
      showToast(s.rounds >= 3 ? "🎉 该考点已完成三轮通关！" : `✓ 已掌握（第 ${s.rounds}/3 轮）`);
    }

    if (ui.fc.index < ui.fc.queue.length - 1) {
      ui.fc.index++;
      resetFlashcardTurn();
    } else {
      showToast("🎉 本轮队列已全部背完！");
      rebuildFlashcardQueue();
    }
    render();
  }

  function bindPeekableKeywords(root) {
    root.querySelectorAll('[data-peekable="1"]').forEach((el) => {
      el.addEventListener("click", () => {
        el.classList.toggle("kw-peeked");
      });
    });
  }

  // =========================================================================
  // Mode 2: Interactive Cloze (Red-Keyword Tap / Type-to-Fill / Full Sentence)
  // =========================================================================
  function extractAutoClozeText(raw) {
    // If the text already has [[...]] markers, keep them!
    if (/\[\[.+?\]\]/.test(raw)) return raw;
    let out = String(raw || "");
    // 1. Key dates & Party congresses
    out = out.replace(/(\d{4}年(?:\d{1,2}月(?:\d{1,2}日)?)?|(?:党的)?[一二三四五六七八九十]+届[一二三四五六七八九十]+中全会|党的[一二三四五六七八九十]+大)/g, "[[$1]]");
    // 2. Quoted political concepts
    out = out.replace(/“([^”\[\]]{2,14})”/g, "“[[$1]]”");
    if (/\[\[.+?\]\]/.test(out)) return out;
    // 3. Key positioning predicates matching complete clause up to punctuation or end-of-line (never split a word mid-clause)
    out = out.replace(
      /(核心是|本质是|根本是|前提是|基础是|关键是|宗旨是|目的是|灵魂是|保证是|标志是|要求是|任务是|目标是|在于|必须|坚持|推进|实现|建成|维护|是)([^，。；：、（）\(\)\[\]]{3,18})(?=[，。；：、（）\(\)\[\]]|$)/g,
      "$1[[$2]]"
    );
    if (/\[\[.+?\]\]/.test(out)) return out;
    // 4. Fallback: blank a complete sub-clause separated by Chinese punctuation
    const clauses = out.split(/([，。；：])/);
    if (clauses.length >= 3) {
      let replaced = false;
      for (let i = 0; i < clauses.length; i += 2) {
        const seg = clauses[i].trim();
        if (!replaced && seg.length >= 4 && seg.length <= 18 && i > 0) {
          clauses[i] = clauses[i].replace(seg, `[[${seg}]]`);
          replaced = true;
        }
      }
      if (replaced) return clauses.join("");
    }
    if (out.length >= 6 && out.length <= 22) {
      return `[[${out}]]`;
    }
    return out;
  }

  function rebuildClozeQueue(preserveId) {
    const base = getFilteredItems({ subject: ui.cloze.subject, chapterId: ui.cloze.chapterId }).filter(
      (it) => (it.points && it.points.length > 0) || (it.tables && it.tables.length > 0)
    );
    let list = base;
    if (ui.cloze.scope === "weak") {
      list = base.filter((it) => store.srs[it.id] && store.srs[it.id].lapses > 0);
    } else if (ui.cloze.scope === "fav") {
      list = base.filter((it) => store.favorites[it.id]);
    } else if (ui.cloze.scope === "unmastered") {
      list = base.filter((it) => !isMastered(it.id));
    }
    ui.cloze.queue = list.map((it) => it.id);
    if (preserveId) {
      const idx = ui.cloze.queue.indexOf(preserveId);
      ui.cloze.index = idx >= 0 ? idx : 0;
    } else if (ui.cloze.index >= ui.cloze.queue.length) {
      ui.cloze.index = 0;
    }
    resetClozeCardState();
  }

  function resetClozeCardState() {
    ui.cloze.revealedSet = new Set();
    ui.cloze.typedValues = {};
    ui.cloze.graded = false;
    ui.cloze.gradeSummary = null;
  }

  function jumpToClozeItem(itemId) {
    const it = ITEM_MAP.get(itemId);
    if (!it) return;
    ui.mode = "cloze";
    ui.cloze.subject = "all";
    ui.cloze.chapterId = "all";
    ui.cloze.scope = "all";
    if (!matchesGoalFilter(it.importance)) {
      store.goalFilter = "90";
      document.getElementById("goal-filter-select").value = "90";
      saveStore();
    }
    rebuildClozeQueue(itemId);
    syncNavTabs();
    render();
  }

  function normalizeForGrade(s) {
    return String(s || "")
      .replace(/[\s，。、；：！？“”‘’（）()《》【】\[\]—·\-,.!?;:'"]/g, "")
      .toLowerCase();
  }

  function scoreClozeMatch(expected, actual) {
    const a = normalizeForGrade(actual);
    const e = normalizeForGrade(expected);
    if (!a) return "wrong";
    if (a === e) return "correct";
    // Compute character overlap ratio
    const eChars = Array.from(e);
    let hits = 0;
    const pool = Array.from(a);
    eChars.forEach((ch) => {
      const idx = pool.indexOf(ch);
      if (idx !== -1) {
        hits++;
        pool.splice(idx, 1);
      }
    });
    const recall = hits / Math.max(1, eChars.length);
    const prec = hits / Math.max(1, a.length);
    const f1 = (2 * recall * prec) / Math.max(0.001, recall + prec);
    if (f1 >= 0.85) return "correct";
    if (f1 >= 0.55) return "partial";
    return "wrong";
  }

  function renderClozeText(raw, blankCounterRef) {
    const prepared = extractAutoClozeText(raw);
    const parts = prepared.split(/(\[\[.*?\]\])/g);
    return parts
      .map((part) => {
        if (part.startsWith("[[") && part.endsWith("]]")) {
          const ans = part.slice(2, -2);
          const bid = `b${blankCounterRef.count++}`;
          blankCounterRef.answers[bid] = ans;

          if (ui.cloze.subMode === "tap") {
            const isRev = ui.cloze.revealedSet.has(bid);
            const placeholder = `${"＿".repeat(Math.min(6, Math.max(2, Math.ceil(ans.length / 2))))}`;
            return `<button type="button" class="cloze-blank${isRev ? " revealed" : ""}" data-cloze-tap="${bid}" title="点击显示/隐藏">${isRev ? escHtml(ans) : placeholder}</button>`;
          } else {
            // type mode
            const val = ui.cloze.typedValues[bid] || "";
            const widthCh = Math.min(26, Math.max(6, ans.length * 1.9 + 2));
            let cls = "cloze-input";
            let correction = "";
            if (ui.cloze.graded) {
              const res = scoreClozeMatch(ans, val);
              cls += ` ${res}`;
              if (res !== "correct") {
                correction = `<span class="cloze-correction">${escHtml(ans)}</span>`;
              }
            }
            return `<span class="cloze-input-wrap"><input type="text" class="${cls}" style="width:${widthCh}ch;" data-cloze-input="${bid}" value="${escHtml(val)}" placeholder="${ans.length}字"${ui.cloze.graded ? " readonly" : ""} />${correction}</span>`;
          }
        }
        return escHtml(part);
      })
      .join("");
  }

  function renderClozeMode(root) {
    if (!ui.cloze.queue.length) rebuildClozeQueue();

    const toolbar = `
      <div class="sub-toolbar">
        <div class="chip-group">
          <button class="chip${ui.cloze.subject === "all" ? " active" : ""}" data-cl-sub="all">全部</button>
          <button class="chip${ui.cloze.subject === "maogai" ? " active-maogai" : ""}" data-cl-sub="maogai">毛概</button>
          <button class="chip${ui.cloze.subject === "xinsixiang" ? " active-xinsixiang" : ""}" data-cl-sub="xinsixiang">新思想</button>
        </div>
        <select id="cl-chap-select" class="select-control">${renderChapterOptions(ui.cloze.subject, ui.cloze.chapterId)}</select>
        <div class="chip-group">
          <button class="chip${ui.cloze.subMode === "tap" ? " active" : ""}" data-cl-mode="tap">👆 点击挖空自测</button>
          <button class="chip${ui.cloze.subMode === "type" ? " active" : ""}" data-cl-mode="type">⌨️ 输入默写判分</button>
          <button class="chip${ui.cloze.subMode === "sentence" ? " active" : ""}" data-cl-mode="sentence">🙈 整条盲背</button>
        </div>
        <div class="toolbar-spacer"></div>
        <div class="chip-group">
          <button class="chip${ui.cloze.scope === "all" ? " active" : ""}" data-cl-scope="all">全部</button>
          <button class="chip${ui.cloze.scope === "unmastered" ? " active" : ""}" data-cl-scope="unmastered">未通关</button>
          <button class="chip${ui.cloze.scope === "weak" ? " active" : ""}" data-cl-scope="weak">易忘</button>
          <button class="chip${ui.cloze.scope === "fav" ? " active" : ""}" data-cl-scope="fav">★收藏</button>
        </div>
      </div>
    `;

    const curId = ui.cloze.queue[ui.cloze.index];
    const item = curId ? ITEM_MAP.get(curId) : null;

    if (!item) {
      root.innerHTML =
        toolbar +
        `<div class="empty-state">
          <div class="empty-icon">✍️</div>
          <h3>当前筛选范围内没有考点</h3>
          <button class="btn btn-primary" id="cl-reset-btn">重置筛选</button>
        </div>`;
      bindClozeEvents(root, {});
      return;
    }

    const blankRef = { count: 0, answers: {} };
    let bodyHtml = "";

    if (item.logic) {
      bodyHtml += `<div class="logic-banner"><strong>💡 背诵逻辑：</strong><span>${escHtml(item.logic)}</span></div>`;
    }

    if (ui.cloze.gradeSummary) {
      const gs = ui.cloze.gradeSummary;
      bodyHtml += `
        <div class="cloze-score-banner">
          <span>🎯 默写结果：完全正确 <strong>${gs.correct}</strong> 空 · 接近 <strong>${gs.partial}</strong> 空 · 漏错 <strong>${gs.wrong}</strong> 空（得分 <strong>${gs.pct}%</strong>）</span>
          <button type="button" class="btn btn-outline btn-sm" id="cl-retry-btn">再默一遍</button>
        </div>
      `;
    }

    bodyHtml += `<div class="points-list">`;
    (item.points || []).forEach((pt, pIdx) => {
      bodyHtml += `<div class="point-item">`;
      if (pt.label) htmlPushLabel();
      function htmlPushLabel() {
        bodyHtml += `<span class="point-label">${escHtml(pt.label)}</span>`;
      }
      if (pt.heading) {
        const sep = pt.text ? "：" : "";
        bodyHtml += `<span class="point-heading">${escHtml(stripMarkers(pt.heading))}${sep}</span>`;
      }
      if (pt.text) {
        if (ui.cloze.subMode === "sentence") {
          const sid = `s${pIdx}`;
          const rev = ui.cloze.revealedSet.has(sid);
          bodyHtml += `<span class="cloze-sentence-masked${rev ? " revealed" : ""}" data-cloze-tap="${sid}" title="点击揭晓整条要点">${renderHighlighted(pt.text)}</span>`;
        } else {
          bodyHtml += `<span>${renderClozeText(pt.text, blankRef)}</span>`;
        }
      }
      if (pt.mnemonic) {
        const cleanM = String(pt.mnemonic).replace(/^[【\[]?(?:记忆|口诀)[:：]?\s*/, "").replace(/[】\]]$/, "");
        bodyHtml += `<span class="point-mnemonic">口诀：${escHtml(cleanM)}</span>`;
      }
      if (pt.subpoints && pt.subpoints.length) {
        bodyHtml += `<div class="subpoints-list">`;
        pt.subpoints.forEach((sp, spIdx) => {
          bodyHtml += `<div class="subpoint-item">`;
          if (sp.label) bodyHtml += `<span class="subpoint-label">${escHtml(sp.label)}</span>`;
          if (ui.cloze.subMode === "sentence") {
            const sid = `s${pIdx}_${spIdx}`;
            const rev = ui.cloze.revealedSet.has(sid);
            bodyHtml += `<span class="cloze-sentence-masked${rev ? " revealed" : ""}" data-cloze-tap="${sid}">${renderHighlighted(sp.text)}</span>`;
          } else {
            bodyHtml += `<span>${renderClozeText(sp.text, blankRef)}</span>`;
          }
          bodyHtml += `</div>`;
        });
        bodyHtml += `</div>`;
      }
      bodyHtml += `</div>`;
    });
    bodyHtml += `</div>`;

    if (item.tables && item.tables.length) {
      item.tables.forEach((tbl) => {
        bodyHtml += `<div class="note-table-wrap">`;
        if (tbl.title) bodyHtml += `<div class="note-table-title">📊 ${escHtml(tbl.title)}</div>`;
        bodyHtml += `<table class="note-table">`;
        if (tbl.headers && tbl.headers.length) {
          bodyHtml += `<thead><tr>${tbl.headers.map((h) => `<th>${escHtml(stripMarkers(h))}</th>`).join("")}</tr></thead>`;
        }
        bodyHtml += `<tbody>${(tbl.rows || [])
          .map(
            (r) =>
              `<tr>${r
                .map((cell, ci) => `<td>${ci === 0 ? escHtml(stripMarkers(cell)) : ui.cloze.subMode === "sentence" ? renderHighlighted(cell) : renderClozeText(cell, blankRef)}</td>`)
                .join("")}</tr>`
          )
          .join("")}</tbody></table></div>`;
      });
    }

    const totalBlanks =
      ui.cloze.subMode === "sentence"
        ? (item.points || []).reduce((acc, pt) => acc + (pt.text ? 1 : 0) + (pt.subpoints ? pt.subpoints.length : 0), 0)
        : blankRef.count;

    const pct = Math.round(((ui.cloze.index + 1) / ui.cloze.queue.length) * 100);

    const cardHtml = `
      <div class="stage-grid">
        <section class="flashcard-shell">
          <div class="fc-top-bar">
            <div class="fc-meta-left">
              ${renderSubjectBadge(item)}
              ${renderImpBadge(item)}
              ${renderPagesBadge(item)}
              <span class="badge badge-imp-normal">共 ${totalBlanks} 处挖空</span>
            </div>
            <div class="fc-meta-right">
              <button type="button" class="btn btn-ghost btn-sm" id="cl-speak-btn">🔊 朗读</button>
              <button type="button" class="btn btn-ghost btn-sm" id="cl-fav-btn">${store.favorites[item.id] ? "★ 已收藏" : "☆ 收藏"}</button>
            </div>
          </div>
          <div class="fc-progress-line"><div class="fc-progress-fill" style="width:${pct}%"></div></div>
          <div class="fc-body">
            ${item.examTopic ? `<div class="fc-exam-topic">${escHtml(item.examTopic)}</div>` : ""}
            <h2 class="fc-title">${escHtml(item.title)}</h2>
            ${bodyHtml}
          </div>
          <div class="fc-footer">
            <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px;">
              <div style="display:flex; flex-wrap:wrap; gap:8px;">
                ${
                  ui.cloze.subMode === "type"
                    ? `<button type="button" class="btn btn-primary" id="cl-grade-btn"${ui.cloze.graded ? " disabled" : ""}>✓ 交卷判分</button>
                       <button type="button" class="btn btn-outline" id="cl-hint-first-btn">💡 提示首字</button>
                       <button type="button" class="btn btn-outline" id="cl-retry-btn-2">重置清空</button>`
                    : `<button type="button" class="btn btn-primary" id="cl-reveal-next-btn">逐个揭晓 (Space)</button>
                       <button type="button" class="btn btn-outline" id="cl-reveal-all-btn">全部显示</button>
                       <button type="button" class="btn btn-outline" id="cl-hide-all-btn">重新遮挡</button>`
                }
              </div>
              <div style="display:flex; flex-wrap:wrap; gap:8px;">
                <button type="button" class="btn btn-danger-outline btn-sm" id="cl-mark-weak-btn">没记住 (+1易忘)</button>
                <button type="button" class="btn btn-success btn-sm" id="cl-mark-done-btn">已掌握，下一题 →</button>
              </div>
            </div>
            <div class="fc-nav-row">
              <button type="button" class="btn btn-outline btn-sm" id="cl-prev-btn">← 上一考点</button>
              <span>第 <strong>${ui.cloze.index + 1}</strong> / ${ui.cloze.queue.length} 个考点</span>
              <button type="button" class="btn btn-outline btn-sm" id="cl-next-btn">下一考点 →</button>
            </div>
          </div>
        </section>

        <aside class="side-panel">
          <div class="side-section-head" style="margin-top:0;">
            <span>挖空进度卡 (${ui.cloze.queue.length})</span>
          </div>
          <div class="card-index-grid">
            ${ui.cloze.queue
              .map((id, i) => {
                const st = store.srs[id];
                let cls = "idx-cell";
                if (i === ui.cloze.index) cls += " current";
                else if (st && st.rounds >= 3) cls += " mastered";
                else if (st && st.lapses > 0) cls += " lapsed";
                return `<button type="button" class="${cls}" data-cl-jump="${i}">${i + 1}</button>`;
              })
              .join("")}
          </div>
        </aside>
      </div>
    `;

    root.innerHTML = toolbar + cardHtml;
    bindClozeEvents(root, blankRef.answers);
  }

  function bindClozeEvents(root, blankAnswers) {
    root.querySelectorAll("[data-cl-sub]").forEach((b) =>
      b.addEventListener("click", () => {
        ui.cloze.subject = b.dataset.clSub;
        ui.cloze.chapterId = "all";
        rebuildClozeQueue();
        render();
      })
    );
    const chapSel = root.querySelector("#cl-chap-select");
    if (chapSel) {
      chapSel.addEventListener("change", () => {
        ui.cloze.chapterId = chapSel.value;
        rebuildClozeQueue();
        render();
      });
    }
    root.querySelectorAll("[data-cl-mode]").forEach((b) =>
      b.addEventListener("click", () => {
        ui.cloze.subMode = b.dataset.clMode;
        resetClozeCardState();
        render();
      })
    );
    root.querySelectorAll("[data-cl-scope]").forEach((b) =>
      b.addEventListener("click", () => {
        ui.cloze.scope = b.dataset.clScope;
        rebuildClozeQueue();
        render();
      })
    );
    const resetBtn = root.querySelector("#cl-reset-btn");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        ui.cloze.scope = "all";
        ui.cloze.subject = "all";
        ui.cloze.chapterId = "all";
        rebuildClozeQueue();
        render();
      });
    }

    root.querySelectorAll("[data-cloze-tap]").forEach((el) =>
      el.addEventListener("click", () => {
        const id = el.dataset.clozeTap;
        if (ui.cloze.revealedSet.has(id)) ui.cloze.revealedSet.delete(id);
        else ui.cloze.revealedSet.add(id);
        render();
      })
    );

    root.querySelectorAll("[data-cloze-input]").forEach((inp) => {
      inp.addEventListener("input", () => {
        ui.cloze.typedValues[inp.dataset.clozeInput] = inp.value;
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !ui.cloze.graded) {
          gradeClozeInputs(blankAnswers);
        }
      });
    });

    const revealNext = root.querySelector("#cl-reveal-next-btn");
    if (revealNext) {
      revealNext.addEventListener("click", () => revealNextClozeBlank(root));
    }
    const revealAll = root.querySelector("#cl-reveal-all-btn");
    if (revealAll) {
      revealAll.addEventListener("click", () => {
        root.querySelectorAll("[data-cloze-tap]").forEach((el) => ui.cloze.revealedSet.add(el.dataset.clozeTap));
        render();
      });
    }
    const hideAll = root.querySelector("#cl-hide-all-btn");
    if (hideAll) {
      hideAll.addEventListener("click", () => {
        ui.cloze.revealedSet.clear();
        render();
      });
    }

    const gradeBtn = root.querySelector("#cl-grade-btn");
    if (gradeBtn) {
      gradeBtn.addEventListener("click", () => gradeClozeInputs(blankAnswers));
    }
    const hintFirst = root.querySelector("#cl-hint-first-btn");
    if (hintFirst) {
      hintFirst.addEventListener("click", () => {
        Object.keys(blankAnswers).forEach((bid) => {
          if (!ui.cloze.typedValues[bid]) {
            ui.cloze.typedValues[bid] = blankAnswers[bid].slice(0, 1);
          }
        });
        render();
      });
    }
    [root.querySelector("#cl-retry-btn"), root.querySelector("#cl-retry-btn-2")].forEach((b) => {
      if (b) {
        b.addEventListener("click", () => {
          resetClozeCardState();
          render();
        });
      }
    });

    const curId = ui.cloze.queue[ui.cloze.index];
    const markWeak = root.querySelector("#cl-mark-weak-btn");
    if (markWeak && curId) {
      markWeak.addEventListener("click", () => {
        markCardLapse(curId);
        showToast("已计入薄弱考点本，艾宾浩斯将优先安排复习");
        render();
      });
    }
    const markDone = root.querySelector("#cl-mark-done-btn");
    if (markDone && curId) {
      markDone.addEventListener("click", () => {
        rateCard(curId, 3);
        if (ui.cloze.index < ui.cloze.queue.length - 1) ui.cloze.index++;
        resetClozeCardState();
        showToast("✓ 挖空过关！");
        render();
      });
    }
    const favBtn = root.querySelector("#cl-fav-btn");
    if (favBtn && curId) {
      favBtn.addEventListener("click", () => {
        if (store.favorites[curId]) delete store.favorites[curId];
        else store.favorites[curId] = true;
        saveStore();
        render();
      });
    }
    const speakBtn = root.querySelector("#cl-speak-btn");
    if (speakBtn && curId) {
      speakBtn.addEventListener("click", () => startAudioPlaylist(ui.cloze.queue, ui.cloze.index));
    }
    const prevBtn = root.querySelector("#cl-prev-btn");
    if (prevBtn) {
      prevBtn.addEventListener("click", () => {
        if (ui.cloze.index > 0) {
          ui.cloze.index--;
          resetClozeCardState();
          render();
        }
      });
    }
    const nextBtn = root.querySelector("#cl-next-btn");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        if (ui.cloze.index < ui.cloze.queue.length - 1) {
          ui.cloze.index++;
          resetClozeCardState();
          render();
        }
      });
    }
    root.querySelectorAll("[data-cl-jump]").forEach((btn) =>
      btn.addEventListener("click", () => {
        ui.cloze.index = Number(btn.dataset.clJump);
        resetClozeCardState();
        render();
      })
    );
  }

  function revealNextClozeBlank(root) {
    const els = Array.from(root.querySelectorAll("[data-cloze-tap]"));
    for (const el of els) {
      const id = el.dataset.clozeTap;
      if (!ui.cloze.revealedSet.has(id)) {
        ui.cloze.revealedSet.add(id);
        render();
        return;
      }
    }
    showToast("当前考点的所有挖空已全部揭晓");
  }

  function gradeClozeInputs(blankAnswers) {
    const keys = Object.keys(blankAnswers);
    if (!keys.length) return;
    let correct = 0;
    let partial = 0;
    let wrong = 0;
    keys.forEach((k) => {
      const res = scoreClozeMatch(blankAnswers[k], ui.cloze.typedValues[k] || "");
      if (res === "correct") correct++;
      else if (res === "partial") partial++;
      else wrong++;
    });
    const pct = Math.round(((correct + partial * 0.5) / keys.length) * 100);
    ui.cloze.graded = true;
    ui.cloze.gradeSummary = { correct, partial, wrong, pct };

    const curId = ui.cloze.queue[ui.cloze.index];
    if (curId) {
      if (pct >= 80) rateCard(curId, 3);
      else markCardLapse(curId);
    }
    render();
  }

  // =========================================================================
  // Mode 3: Smart Multi-Type Quiz & Essay Mock Exam
  // =========================================================================
  function rebuildQuizQueue() {
    let list = QUIZ_BANK.filter((q) => {
      if (ui.quiz.subject !== "all" && q.subject !== ui.quiz.subject) return false;
      if (ui.quiz.chapterId !== "all" && q.chapterId !== ui.quiz.chapterId) return false;
      if (ui.quiz.qType === "wrong") {
        const st = store.quizStats[q.id];
        return Boolean(st && st.wrong > 0);
      }
      if (ui.quiz.qType !== "all" && q.type !== ui.quiz.qType) return false;
      return true;
    });
    if (ui.quiz.shuffle) list = shuffleArr(list);
    ui.quiz.queue = list.map((q) => q.id);
    ui.quiz.index = 0;
    resetQuizTurn();
  }

  function resetQuizTurn() {
    ui.quiz.selectedKeys = new Set();
    ui.quiz.submitted = false;
    ui.quiz.matchLeftPicked = null;
    ui.quiz.matchPairsDone = new Set();
    ui.quiz.matchWrongFlash = null;
    const q = getCurrentQuiz();
    if (q && q.type === "match" && q.pairs) {
      ui.quiz.matchRightOrder = shuffleArr(q.pairs.map((_, idx) => idx));
    } else {
      ui.quiz.matchRightOrder = [];
    }
  }

  function getCurrentQuiz() {
    const id = ui.quiz.queue[ui.quiz.index];
    return QUIZ_BANK.find((q) => q.id === id) || null;
  }

  function startEssayMock(count) {
    const pool = getFilteredItems({ subject: ui.quiz.subject, chapterId: ui.quiz.chapterId }).filter(
      (it) => it.points && it.points.length >= 2
    );
    // Weight higher importance cards first when randomizing
    const weighted = [];
    pool.forEach((it) => {
      const w = it.importance === "extreme" ? 4 : it.importance === "super" ? 3 : it.importance === "key" ? 2 : 1;
      for (let i = 0; i < w; i++) weighted.push(it.id);
    });
    const picked = [];
    const shuffled = shuffleArr(weighted);
    for (const id of shuffled) {
      if (!picked.includes(id)) picked.push(id);
      if (picked.length >= count) break;
    }
    ui.quiz.essayQueue = picked;
    ui.quiz.essayIndex = 0;
    ui.quiz.essayRevealed = false;
    ui.quiz.essayChecked = new Set();
    ui.quiz.essayResults = [];
    ui.quiz.essayFinished = false;
    render();
  }

  function renderQuizMode(root) {
    const wrongTotal = QUIZ_BANK.filter((q) => store.quizStats[q.id] && store.quizStats[q.id].wrong > 0).length;

    const toolbar = `
      <div class="sub-toolbar">
        <div class="chip-group">
          <button class="chip${ui.quiz.subMode === "bank" ? " active" : ""}" data-qz-submode="bank">🎯 考点客观题刷题 (${QUIZ_BANK.length}题)</button>
          <button class="chip${ui.quiz.subMode === "essay" ? " active" : ""}" data-qz-submode="essay">📝 大题踩点模拟抽背</button>
        </div>
        <div class="chip-group">
          <button class="chip${ui.quiz.subject === "all" ? " active" : ""}" data-qz-sub="all">全部</button>
          <button class="chip${ui.quiz.subject === "maogai" ? " active-maogai" : ""}" data-qz-sub="maogai">毛概</button>
          <button class="chip${ui.quiz.subject === "xinsixiang" ? " active-xinsixiang" : ""}" data-qz-sub="xinsixiang">新思想</button>
        </div>
        <select id="qz-chap-select" class="select-control">${renderChapterOptions(ui.quiz.subject, ui.quiz.chapterId)}</select>
        ${
          ui.quiz.subMode === "bank"
            ? `<div class="chip-group">
                <button class="chip${ui.quiz.qType === "all" ? " active" : ""}" data-qz-type="all">全部题型</button>
                <button class="chip${ui.quiz.qType === "single" ? " active" : ""}" data-qz-type="single">单选</button>
                <button class="chip${ui.quiz.qType === "multiple" ? " active" : ""}" data-qz-type="multiple">多选</button>
                <button class="chip${ui.quiz.qType === "match" ? " active" : ""}" data-qz-type="match">连线配对</button>
                <button class="chip${ui.quiz.qType === "wrong" ? " active" : ""}" data-qz-type="wrong">错题本 <span class="chip-count">${wrongTotal}</span></button>
              </div>
              <div class="toolbar-spacer"></div>
              <label class="audio-auto-wrap">
                <input type="checkbox" id="qz-shuffle-cb"${ui.quiz.shuffle ? " checked" : ""} />
                <span>乱序刷题</span>
              </label>`
            : ""
        }
      </div>
    `;

    if (ui.quiz.subMode === "essay") {
      renderEssayDrill(root, toolbar);
      return;
    }

    if (!ui.quiz.queue.length) rebuildQuizQueue();
    const q = getCurrentQuiz();
    if (!q) {
      root.innerHTML =
        toolbar +
        `<div class="empty-state">
          <div class="empty-icon">✅</div>
          <h3>${ui.quiz.qType === "wrong" ? "太棒了，当前范围内暂无错题！" : "该筛选下暂无题目"}</h3>
          <button class="btn btn-primary" id="qz-reset-btn">查看全部题目</button>
        </div>`;
      bindQuizEvents(root, null);
      return;
    }

    const qStat = store.quizStats[q.id] || { attempts: 0, wrong: 0 };
    const typeLabel = q.type === "single" ? "单选题" : q.type === "multiple" ? "多选题" : "逻辑配对题";
    const chap = CHAPTER_MAP.get(q.chapterId);
    const srcItem = q.itemId ? ITEM_MAP.get(q.itemId) : null;

    let bodyHtml = "";
    if (q.type === "match") {
      bodyHtml = `
        <div style="font-size:13px; color:var(--text-muted); margin-bottom:10px;">先点击左侧概念/时期，再点击右侧对应的核心论断完成配对（已配对 ${ui.quiz.matchPairsDone.size}/${q.pairs.length} 组）</div>
        <div class="match-grid">
          <div class="match-col">
            ${q.pairs
              .map((p, idx) => {
                const done = ui.quiz.matchPairsDone.has(idx);
                const picked = ui.quiz.matchLeftPicked === idx;
                const wrongFl = ui.quiz.matchWrongFlash && ui.quiz.matchWrongFlash.left === idx;
                return `<button type="button" class="match-item${done ? " paired" : picked ? " picked" : ""}${wrongFl ? " wrong-flash" : ""}" data-match-left="${idx}"${done ? " disabled" : ""}><strong>${idx + 1}.</strong> ${escHtml(p.left)}</button>`;
              })
              .join("")}
          </div>
          <div class="match-col">
            ${ui.quiz.matchRightOrder
              .map((origIdx) => {
                const p = q.pairs[origIdx];
                const done = ui.quiz.matchPairsDone.has(origIdx);
                const wrongFl = ui.quiz.matchWrongFlash && ui.quiz.matchWrongFlash.right === origIdx;
                return `<button type="button" class="match-item${done ? " paired" : ""}${wrongFl ? " wrong-flash" : ""}" data-match-right="${origIdx}"${done ? " disabled" : ""}>${escHtml(p.right)}</button>`;
              })
              .join("")}
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="quiz-options">
          ${q.options
            .map((opt) => {
              let cls = "quiz-opt";
              const isSel = ui.quiz.selectedKeys.has(opt.key);
              const isAns = q.answer.includes(opt.key);
              if (!ui.quiz.submitted) {
                if (isSel) cls += " selected";
              } else {
                if (isAns) cls += " correct";
                else if (isSel && !isAns) cls += " wrong";
              }
              return `<button type="button" class="${cls}" data-qz-opt="${opt.key}"${ui.quiz.submitted ? " disabled" : ""}>
                <span class="quiz-opt-key">${escHtml(opt.key)}</span>
                <span>${escHtml(opt.text)}</span>
              </button>`;
            })
            .join("")}
        </div>
        ${
          !ui.quiz.submitted && q.type === "multiple"
            ? `<div style="margin-top:16px;"><button type="button" class="btn btn-primary" id="qz-submit-multi-btn"${ui.quiz.selectedKeys.size === 0 ? " disabled" : ""}>确认提交多选 (${Array.from(ui.quiz.selectedKeys).sort().join("") || "未选"})</button></div>`
            : ""
        }
      `;
    }

    let expHtml = "";
    if (ui.quiz.submitted) {
      const userAns = Array.from(ui.quiz.selectedKeys).sort().join("");
      const rightAns = (q.answer || []).slice().sort().join("");
      const isRight = q.type === "match" ? true : userAns === rightAns;
      expHtml = `
        <div class="quiz-explanation">
          <div class="quiz-exp-head">
            <span style="color:${isRight ? "var(--success)" : "var(--danger)"};">${isRight ? "✅ 回答正确！" : `❌ 回答有误 · 正确答案：${rightAns}`}</span>
            ${srcItem ? `<button type="button" class="btn btn-outline btn-sm" id="qz-goto-source-btn">📖 精读原考点 (P.${(srcItem.pages && srcItem.pages[0]) || ""})</button>` : ""}
          </div>
          <div style="font-size:14px; line-height:1.72;">${renderHighlighted(q.explanation || "")}</div>
          ${srcItem && srcItem.logic ? `<div class="logic-banner" style="margin-top:10px; margin-bottom:0;"><strong>💡 原书口诀：</strong><span>${escHtml(srcItem.logic)}</span></div>` : ""}
        </div>
      `;
    }

    const doneCount = ui.quiz.queue.filter((id) => store.quizStats[id] && store.quizStats[id].attempts > 0).length;
    const rightCount = ui.quiz.queue.filter((id) => store.quizStats[id] && store.quizStats[id].lastCorrect).length;

    const mainHtml = `
      <div class="stage-grid">
        <section class="quiz-card">
          <div class="fc-meta-left">
            <span class="badge ${q.subject === "maogai" ? "badge-maogai" : "badge-xinsixiang"}">${q.subject === "maogai" ? "毛概" : "新思想"}${chap ? ` · ${escHtml(chap.num)}` : ""}</span>
            <span class="badge badge-imp-super">${typeLabel}</span>
            ${qStat.wrong > 0 ? `<span class="badge badge-lapse">累计错 ${qStat.wrong} 次</span>` : ""}
          </div>
          <div class="quiz-stem">${escHtml(q.stem)}</div>
          ${bodyHtml}
          ${expHtml}
          <div class="fc-nav-row" style="margin-top:20px; padding-top:14px; border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-outline btn-sm" id="qz-prev-btn">← 上一题</button>
            <span>第 <strong>${ui.quiz.index + 1}</strong> / ${ui.quiz.queue.length} 题</span>
            <button type="button" class="btn btn-primary btn-sm" id="qz-next-btn">下一题 →</button>
          </div>
        </section>

        <aside class="side-panel">
          <div class="side-stats-row">
            <div class="mini-stat">
              <div class="mini-stat-val">${doneCount}/${ui.quiz.queue.length}</div>
              <div class="mini-stat-lbl">已刷题目</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-val" style="color:var(--success);">${doneCount ? Math.round((rightCount / doneCount) * 100) + "%" : "—"}</div>
              <div class="mini-stat-lbl">当前正确率</div>
            </div>
          </div>
          <div class="side-section-head"><span>答题卡 (${ui.quiz.queue.length})</span></div>
          <div class="card-index-grid">
            ${ui.quiz.queue
              .map((id, i) => {
                const st = store.quizStats[id];
                let cls = "idx-cell";
                if (i === ui.quiz.index) cls += " current";
                else if (st && st.attempts > 0) cls += st.lastCorrect ? " mastered" : " lapsed";
                return `<button type="button" class="${cls}" data-qz-jump="${i}">${i + 1}</button>`;
              })
              .join("")}
          </div>
        </aside>
      </div>
    `;

    root.innerHTML = toolbar + mainHtml;
    bindQuizEvents(root, q);
  }

  function renderEssayDrill(root, toolbar) {
    if (!ui.quiz.essayQueue.length) {
      root.innerHTML =
        toolbar +
        `<div class="empty-state">
          <div class="empty-icon">📝</div>
          <h3>主观大题模拟抽背（按 极重点/超重点 加权抽题）</h3>
          <p style="color:var(--text-muted); max-width:520px; margin:8px auto 20px;">
            系统将按真实专升本大题设问方式抽取考点，你先在脑中或纸上作答，再对照评分标准逐条勾选踩中的得分点，自动打分并将漏背考点加入薄弱本。
          </p>
          <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-lg" data-start-essay="5">开始 5 题小测（约 5 分钟）</button>
            <button type="button" class="btn btn-outline btn-lg" data-start-essay="10">开始 10 题冲刺卷（模拟真题量）</button>
          </div>
        </div>`;
      bindQuizEvents(root, null);
      return;
    }

    if (ui.quiz.essayFinished) {
      const totalPts = ui.quiz.essayResults.reduce((s, r) => s + r.total, 0);
      const hitPts = ui.quiz.essayResults.reduce((s, r) => s + r.hit, 0);
      const score = totalPts ? Math.round((hitPts / totalPts) * 100) : 0;
      root.innerHTML =
        toolbar +
        `<section class="quiz-card" style="max-width:780px; margin:0 auto;">
          <div style="text-align:center; padding:10px 0 18px;">
            <div style="font-size:44px; font-weight:900; color:${score >= 80 ? "var(--success)" : score >= 60 ? "var(--amber)" : "var(--danger)"};">${score} 分</div>
            <div style="font-size:15px; color:var(--text-secondary);">本次大题抽背共踩中 <strong>${hitPts} / ${totalPts}</strong> 个核心得分点</div>
          </div>
          <div class="weak-list">
            ${ui.quiz.essayResults
              .map((r) => {
                const it = ITEM_MAP.get(r.itemId);
                return `<div class="weak-row">
                  <div>
                    <div style="font-weight:700;">${escHtml(it ? it.title : "")}</div>
                    <div style="font-size:12.5px; color:var(--text-muted);">踩点命中：${r.hit} / ${r.total} 要点</div>
                  </div>
                  <div style="display:flex; gap:6px;">
                    <span class="badge ${r.hit === r.total ? "badge-round" : "badge-lapse"}">${Math.round((r.hit / Math.max(1, r.total)) * 100)}%</span>
                    <button type="button" class="btn btn-outline btn-sm" data-jump-reader="${r.itemId}">精读巩固</button>
                  </div>
                </div>`;
              })
              .join("")}
          </div>
          <div style="display:flex; gap:10px; justify-content:center; margin-top:22px;">
            <button type="button" class="btn btn-primary" data-start-essay="5">再抽 5 题</button>
            <button type="button" class="btn btn-outline" data-start-essay="10">再抽 10 题</button>
          </div>
        </section>`;
      bindQuizEvents(root, null);
      return;
    }

    const item = ITEM_MAP.get(ui.quiz.essayQueue[ui.quiz.essayIndex]);
    const angles = item.questionAngles && item.questionAngles.length ? item.questionAngles : [item.autoPrompt || `简述：${item.title}`];
    const pts = item.points || [];

    root.innerHTML =
      toolbar +
      `<section class="quiz-card" style="max-width:860px; margin:0 auto;">
        <div class="fc-meta-left">
          <span class="badge badge-imp-extreme">大题模拟 ${ui.quiz.essayIndex + 1} / ${ui.quiz.essayQueue.length}</span>
          ${renderSubjectBadge(item)}
          ${renderImpBadge(item)}
          ${renderPagesBadge(item)}
        </div>
        <h2 class="fc-title" style="margin-top:14px;">${escHtml(angles[0])}</h2>
        <div style="font-size:13.5px; color:var(--text-secondary); margin-bottom:14px;">
          考点：<strong>${escHtml(item.title)}</strong> · 本题共 <strong>${pts.length}</strong> 个采分点
        </div>
        <textarea class="fc-scratchpad" placeholder="先口述或在草稿区默写要点关键词（如写下口诀框架与红字得分词）..."></textarea>

        ${
          !ui.quiz.essayRevealed
            ? `<div style="margin-top:18px; text-align:center;">
                <button type="button" class="btn btn-primary btn-lg" id="essay-reveal-btn">核对评分标准并逐条打分</button>
              </div>`
            : `<div style="margin-top:18px;">
                ${item.logic ? `<div class="logic-banner"><strong>💡 背诵逻辑：</strong><span>${escHtml(item.logic)}</span></div>` : ""}
                <div style="font-weight:700; font-size:14px; margin-bottom:8px;">请勾选你成功背出的采分点（已勾 ${ui.quiz.essayChecked.size}/${pts.length}）：</div>
                <div class="essay-checklist">
                  ${pts
                    .map((pt, idx) => {
                      const chk = ui.quiz.essayChecked.has(idx);
                      return `<label class="essay-check-row${chk ? " checked" : ""}">
                        <input type="checkbox" data-essay-chk="${idx}"${chk ? " checked" : ""} />
                        <div>
                          ${pt.label ? `<span class="point-label">${escHtml(pt.label)}</span>` : ""}
                          ${pt.heading ? `<span class="point-heading">${renderHighlighted(pt.heading)}：</span>` : ""}
                          <span>${renderHighlighted(pt.text || "")}</span>
                          ${
                            pt.subpoints && pt.subpoints.length
                              ? `<div class="subpoints-list">${pt.subpoints
                                  .map((sp) => `<div class="subpoint-item"><span class="subpoint-label">${escHtml(sp.label || "")}</span>${renderHighlighted(sp.text)}</div>`)
                                  .join("")}</div>`
                              : ""
                          }
                        </div>
                      </label>`;
                    })
                    .join("")}
                </div>
                <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
                  <button type="button" class="btn btn-outline btn-sm" id="essay-check-all">全选得分点</button>
                  <button type="button" class="btn btn-primary" id="essay-next-btn">${ui.quiz.essayIndex + 1 >= ui.quiz.essayQueue.length ? "完成交卷查看总分" : "保存本题得分，下一大题 →"}</button>
                </div>
              </div>`
        }
      </section>`;
    bindQuizEvents(root, null);
  }

  function bindQuizEvents(root, q) {
    root.querySelectorAll("[data-qz-submode]").forEach((b) =>
      b.addEventListener("click", () => {
        ui.quiz.subMode = b.dataset.qzSubmode;
        render();
      })
    );
    root.querySelectorAll("[data-qz-sub]").forEach((b) =>
      b.addEventListener("click", () => {
        ui.quiz.subject = b.dataset.qzSub;
        ui.quiz.chapterId = "all";
        rebuildQuizQueue();
        render();
      })
    );
    const chapSel = root.querySelector("#qz-chap-select");
    if (chapSel) {
      chapSel.addEventListener("change", () => {
        ui.quiz.chapterId = chapSel.value;
        rebuildQuizQueue();
        render();
      });
    }
    root.querySelectorAll("[data-qz-type]").forEach((b) =>
      b.addEventListener("click", () => {
        ui.quiz.qType = b.dataset.qzType;
        rebuildQuizQueue();
        render();
      })
    );
    const shuf = root.querySelector("#qz-shuffle-cb");
    if (shuf) {
      shuf.addEventListener("change", () => {
        ui.quiz.shuffle = shuf.checked;
        rebuildQuizQueue();
        render();
      });
    }
    const resetBtn = root.querySelector("#qz-reset-btn");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        ui.quiz.qType = "all";
        ui.quiz.subject = "all";
        ui.quiz.chapterId = "all";
        rebuildQuizQueue();
        render();
      });
    }

    // Bank options
    if (q) {
      root.querySelectorAll("[data-qz-opt]").forEach((btn) =>
        btn.addEventListener("click", () => {
          if (ui.quiz.submitted) return;
          const k = btn.dataset.qzOpt;
          if (q.type === "single") {
            ui.quiz.selectedKeys = new Set([k]);
            submitQuizAnswer(q);
          } else {
            if (ui.quiz.selectedKeys.has(k)) ui.quiz.selectedKeys.delete(k);
            else ui.quiz.selectedKeys.add(k);
            render();
          }
        })
      );
      const submitMulti = root.querySelector("#qz-submit-multi-btn");
      if (submitMulti) {
        submitMulti.addEventListener("click", () => submitQuizAnswer(q));
      }

      // Match events
      root.querySelectorAll("[data-match-left]").forEach((btn) =>
        btn.addEventListener("click", () => {
          ui.quiz.matchLeftPicked = Number(btn.dataset.matchLeft);
          ui.quiz.matchWrongFlash = null;
          render();
        })
      );
      root.querySelectorAll("[data-match-right]").forEach((btn) =>
        btn.addEventListener("click", () => {
          const rIdx = Number(btn.dataset.matchRight);
          if (ui.quiz.matchLeftPicked === null) {
            showToast("请先点击左侧条目");
            return;
          }
          if (ui.quiz.matchLeftPicked === rIdx) {
            ui.quiz.matchPairsDone.add(rIdx);
            ui.quiz.matchLeftPicked = null;
            ui.quiz.matchWrongFlash = null;
            if (ui.quiz.matchPairsDone.size === q.pairs.length) {
              recordQuizResult(q, true);
              ui.quiz.submitted = true;
            }
            render();
          } else {
            ui.quiz.matchWrongFlash = { left: ui.quiz.matchLeftPicked, right: rIdx };
            recordQuizResult(q, false);
            showToast("配对不正确，再仔细看一次！");
            render();
          }
        })
      );

      const gotoSrc = root.querySelector("#qz-goto-source-btn");
      if (gotoSrc && q.itemId) {
        gotoSrc.addEventListener("click", () => jumpToReaderItem(q.itemId));
      }
      const prevBtn = root.querySelector("#qz-prev-btn");
      if (prevBtn) {
        prevBtn.addEventListener("click", () => {
          if (ui.quiz.index > 0) {
            ui.quiz.index--;
            resetQuizTurn();
            render();
          }
        });
      }
      const nextBtn = root.querySelector("#qz-next-btn");
      if (nextBtn) {
        nextBtn.addEventListener("click", () => {
          if (ui.quiz.index < ui.quiz.queue.length - 1) {
            ui.quiz.index++;
            resetQuizTurn();
            render();
          } else {
            showToast("已经是最后一题了！");
          }
        });
      }
      root.querySelectorAll("[data-qz-jump]").forEach((btn) =>
        btn.addEventListener("click", () => {
          ui.quiz.index = Number(btn.dataset.qzJump);
          resetQuizTurn();
          render();
        })
      );
    }

    // Essay drill events
    root.querySelectorAll("[data-start-essay]").forEach((btn) =>
      btn.addEventListener("click", () => startEssayMock(Number(btn.dataset.startEssay)))
    );
    const essayReveal = root.querySelector("#essay-reveal-btn");
    if (essayReveal) {
      essayReveal.addEventListener("click", () => {
        ui.quiz.essayRevealed = true;
        render();
      });
    }
    root.querySelectorAll("[data-essay-chk]").forEach((inp) =>
      inp.addEventListener("change", () => {
        const idx = Number(inp.dataset.essayChk);
        if (inp.checked) ui.quiz.essayChecked.add(idx);
        else ui.quiz.essayChecked.delete(idx);
        render();
      })
    );
    const chkAll = root.querySelector("#essay-check-all");
    if (chkAll) {
      chkAll.addEventListener("click", () => {
        const it = ITEM_MAP.get(ui.quiz.essayQueue[ui.quiz.essayIndex]);
        (it.points || []).forEach((_, idx) => ui.quiz.essayChecked.add(idx));
        render();
      });
    }
    const essayNext = root.querySelector("#essay-next-btn");
    if (essayNext) {
      essayNext.addEventListener("click", () => {
        const it = ITEM_MAP.get(ui.quiz.essayQueue[ui.quiz.essayIndex]);
        const total = (it.points || []).length;
        const hit = ui.quiz.essayChecked.size;
        ui.quiz.essayResults.push({ itemId: it.id, hit, total });
        if (hit >= Math.ceil(total * 0.8)) rateCard(it.id, 3);
        else markCardLapse(it.id);

        if (ui.quiz.essayIndex + 1 >= ui.quiz.essayQueue.length) {
          ui.quiz.essayFinished = true;
          const tPts = ui.quiz.essayResults.reduce((s, r) => s + r.total, 0);
          const hPts = ui.quiz.essayResults.reduce((s, r) => s + r.hit, 0);
          store.essayHistory.push({
            date: todayStr(),
            total: ui.quiz.essayResults.length,
            hitPoints: hPts,
            totalPoints: tPts,
            score: tPts ? Math.round((hPts / tPts) * 100) : 0,
          });
          saveStore();
        } else {
          ui.quiz.essayIndex++;
          ui.quiz.essayRevealed = false;
          ui.quiz.essayChecked = new Set();
        }
        render();
      });
    }
    root.querySelectorAll("[data-jump-reader]").forEach((btn) =>
      btn.addEventListener("click", () => jumpToReaderItem(btn.dataset.jumpReader))
    );
  }

  function submitQuizAnswer(q) {
    ui.quiz.submitted = true;
    const userAns = Array.from(ui.quiz.selectedKeys).sort().join("");
    const rightAns = (q.answer || []).slice().sort().join("");
    const isRight = userAns === rightAns;
    recordQuizResult(q, isRight);
    render();
  }

  function recordQuizResult(q, isRight) {
    const st = store.quizStats[q.id] || { attempts: 0, wrong: 0, lastCorrect: false, lastAt: 0 };
    st.attempts += 1;
    if (!isRight) st.wrong += 1;
    st.lastCorrect = isRight;
    st.lastAt = Date.now();
    store.quizStats[q.id] = st;
    if (!isRight && q.itemId) {
      markCardLapse(q.itemId);
    }
    recordDailyActivity(q.itemId || null, true);
    saveStore();
  }

  // =========================================================================
  // Mode 4: Full Study Reader & Red-Film Mask
  // =========================================================================
  function jumpToReaderItem(itemId) {
    const it = ITEM_MAP.get(itemId);
    if (!it) return;
    ui.mode = "reader";
    ui.reader.chapterId = it.chapterId;
    ui.reader.highlightItemId = itemId;
    if (!matchesGoalFilter(it.importance)) {
      store.goalFilter = "90";
      document.getElementById("goal-filter-select").value = "90";
      saveStore();
    }
    syncNavTabs();
    render();
    setTimeout(() => {
      const el = document.getElementById(`reader-item-${itemId}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  }

  function renderReaderMode(root) {
    const curChap = CHAPTER_MAP.get(ui.reader.chapterId) || NOTES.chapters[0];
    const chapItems = getFilteredItems({ chapterId: curChap.id });

    // Build chapter tree grouped by subject & 新思想四大逻辑块
    const mgChaps = NOTES.chapters.filter((c) => c.subject === "maogai");
    const xsxChaps = NOTES.chapters.filter((c) => c.subject === "xinsixiang");

    function chapPct(cid) {
      const its = getFilteredItems({ chapterId: cid });
      if (!its.length) return "0%";
      const m = its.filter((it) => store.srs[it.id] && store.srs[it.id].rounds >= 1).length;
      return `${Math.round((m / its.length) * 100)}%`;
    }

    function renderChapBtn(c) {
      return `<button type="button" class="chap-nav-btn${c.id === curChap.id ? " active" : ""}" data-rd-chap="${c.id}">
        <span class="chap-nav-title">${c.isKeyChapter ? `<span class="chap-key-star" title="原书标注重点章">★</span>` : ""}${escHtml(c.num)} ${escHtml(c.title)}</span>
        <span class="chap-nav-pct">${chapPct(c.id)}</span>
      </button>`;
    }

    let xsxBlocksHtml = "";
    let lastBlock = "";
    xsxChaps.forEach((c) => {
      if (c.logicBlock && c.logicBlock !== lastBlock) {
        lastBlock = c.logicBlock;
        xsxBlocksHtml += `<div class="chap-block-label">${escHtml(c.logicBlock)}</div>`;
      }
      xsxBlocksHtml += renderChapBtn(c);
    });

    const sidebarHtml = `
      <aside class="chapter-sidebar">
        <div class="chap-group-title mg"><span>📘 毛概 (P.1-31)</span><span>${mgChaps.length}章</span></div>
        ${mgChaps.map(renderChapBtn).join("")}
        <div class="chap-group-title xsx" style="margin-top:12px;"><span>📗 新思想 (P.32-100)</span><span>${xsxChaps.length}章</span></div>
        ${xsxBlocksHtml}
      </aside>
    `;

    const chapHeadHtml = `
      <div class="reader-chapter-head ${curChap.subject === "maogai" ? "mg" : "xsx"}">
        <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px;">
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:6px;">
              <span class="badge ${curChap.subject === "maogai" ? "badge-maogai" : "badge-xinsixiang"}">${curChap.subject === "maogai" ? "毛概" : "新思想"}</span>
              ${curChap.isKeyChapter ? `<span class="badge badge-imp-super">★ 重点章</span>` : ""}
              ${curChap.logicBlock ? `<span class="badge badge-imp-normal">${escHtml(curChap.logicBlock)}</span>` : ""}
              <span class="badge-page">第 ${curChap.pageStart}-${curChap.pageEnd} 页</span>
            </div>
            <h2 style="margin:0; font-size:21px;">${escHtml(curChap.num)} ${escHtml(curChap.title)}</h2>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:8px;">
            <button type="button" class="btn ${ui.reader.redMask ? "btn-primary" : "btn-outline"} btn-sm" id="rd-red-mask-btn">
              ${ui.reader.redMask ? "🔴 红膜已开启（点击红块偷看）" : "🔴 开启红膜遮挡"}
            </button>
            <button type="button" class="btn btn-outline btn-sm" id="rd-logic-btn">${ui.reader.showLogic ? "隐藏口诀" : "显示口诀"}</button>
            <button type="button" class="btn btn-outline btn-sm" id="rd-play-chap-btn">🔊 整章连播听背</button>
            <button type="button" class="btn btn-outline btn-sm" id="rd-drill-chap-btn">🎴 本章闪卡</button>
          </div>
        </div>
      </div>
    `;

    const cardsHtml = chapItems.length
      ? chapItems
          .map((item) => {
            const isFav = Boolean(store.favorites[item.id]);
            const isSpeaking = ui.audio.speakingItemId === item.id;
            const isHl = ui.reader.highlightItemId === item.id;
            return `<article id="reader-item-${item.id}" class="reader-card${isSpeaking ? " speaking" : ""}" style="${isHl ? "border-color:var(--crimson); box-shadow:0 0 0 3px var(--crimson-soft);" : ""}">
              <div class="reader-card-head">
                <div>
                  <div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px;">
                    ${item.examTopic ? `<span style="font-size:12.5px; font-weight:700; color:var(--text-muted);">${escHtml(item.examTopic)}</span>` : ""}
                    ${renderImpBadge(item)}
                    ${renderPagesBadge(item)}
                    ${renderRoundBadge(item.id)}
                  </div>
                  <h3 class="reader-card-title">${escHtml(item.title)}</h3>
                </div>
                <div class="reader-card-actions">
                  <button type="button" class="btn btn-ghost btn-sm" data-rd-speak="${item.id}" title="从本条开始朗读">🔊</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-rd-cloze="${item.id}">挖空</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-rd-fav="${item.id}">${isFav ? "★" : "☆"}</button>
                  <button type="button" class="btn btn-outline btn-sm" data-rd-master="${item.id}">✓ 记一轮</button>
                </div>
              </div>
              ${
                item.questionAngles && item.questionAngles.length
                  ? `<div class="angle-box" style="margin-top:6px;"><div class="angle-label">设问角度</div><ul class="angle-list">${item.questionAngles.map((a) => `<li>${escHtml(a)}</li>`).join("")}</ul></div>`
                  : ""
              }
              ${renderItemBodyHtml(item, { showLogic: ui.reader.showLogic, redMask: ui.reader.redMask })}
            </article>`;
          })
          .join("")
      : `<div class="empty-state"><div class="empty-icon">📖</div><h3>本章在当前目标分数分层下无考点</h3><p style="color:var(--text-muted);">可将顶部目标分数切换为“冲90+ 全本背诵”查看全部内容。</p></div>`;

    root.innerHTML = `<div class="reader-layout">${sidebarHtml}<div>${chapHeadHtml}${cardsHtml}</div></div>`;

    // Bind events
    root.querySelectorAll("[data-rd-chap]").forEach((btn) =>
      btn.addEventListener("click", () => {
        ui.reader.chapterId = btn.dataset.rdChap;
        ui.reader.highlightItemId = null;
        render();
        window.scrollTo({ top: 0, behavior: "smooth" });
      })
    );
    const redBtn = root.querySelector("#rd-red-mask-btn");
    if (redBtn) {
      redBtn.addEventListener("click", () => {
        ui.reader.redMask = !ui.reader.redMask;
        render();
      });
    }
    const logBtn = root.querySelector("#rd-logic-btn");
    if (logBtn) {
      logBtn.addEventListener("click", () => {
        ui.reader.showLogic = !ui.reader.showLogic;
        render();
      });
    }
    const playChapBtn = root.querySelector("#rd-play-chap-btn");
    if (playChapBtn) {
      playChapBtn.addEventListener("click", () => {
        if (!chapItems.length) return;
        startAudioPlaylist(
          chapItems.map((it) => it.id),
          0
        );
      });
    }
    const drillChapBtn = root.querySelector("#rd-drill-chap-btn");
    if (drillChapBtn) {
      drillChapBtn.addEventListener("click", () => {
        ui.mode = "flashcard";
        ui.fc.subject = curChap.subject;
        ui.fc.chapterId = curChap.id;
        ui.fc.scope = "all";
        rebuildFlashcardQueue();
        syncNavTabs();
        render();
      });
    }
    root.querySelectorAll("[data-rd-speak]").forEach((b) =>
      b.addEventListener("click", () => {
        const ids = chapItems.map((it) => it.id);
        const pos = Math.max(0, ids.indexOf(b.dataset.rdSpeak));
        startAudioPlaylist(ids, pos);
      })
    );
    root.querySelectorAll("[data-rd-cloze]").forEach((b) =>
      b.addEventListener("click", () => jumpToClozeItem(b.dataset.rdCloze))
    );
    root.querySelectorAll("[data-rd-fav]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.rdFav;
        if (store.favorites[id]) delete store.favorites[id];
        else store.favorites[id] = true;
        saveStore();
        render();
      })
    );
    root.querySelectorAll("[data-rd-master]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.rdMaster;
        rateCard(id, 3);
        const r = getSrs(id).rounds;
        showToast(r >= 3 ? "🎉 已达成三轮通关！" : `✓ 已记录完成第 ${r}/3 轮背诵`);
        render();
      })
    );
    bindPeekableKeywords(root);
  }

  // =========================================================================
  // Mode 5: Dashboard, 3-Round Progress & Weakness Book
  // =========================================================================
  function renderDashboardMode(root) {
    const items = getFilteredItems();
    const total = items.length || 1;
    const now = Date.now();

    let r1 = 0,
      r2 = 0,
      r3 = 0,
      dueNow = 0;
    const weakItems = [];

    items.forEach((it) => {
      const s = store.srs[it.id];
      if (s) {
        if (s.rounds >= 1) r1++;
        if (s.rounds >= 2) r2++;
        if (s.rounds >= 3) r3++;
        if (s.lastRatedAt && s.dueAt <= now) dueNow++;
        if (s.lapses > 0) weakItems.push({ item: it, lapses: s.lapses, rounds: s.rounds || 0 });
      }
    });
    weakItems.sort((a, b) => b.lapses - a.lapses);

    const quizAttempted = Object.values(store.quizStats).filter((s) => s.attempts > 0);
    const quizRight = quizAttempted.filter((s) => s.lastCorrect).length;
    const quizAcc = quizAttempted.length ? `${Math.round((quizRight / quizAttempted.length) * 100)}%` : "—";
    const todayStudied = (store.dailyLog[todayStr()] && store.dailyLog[todayStr()].studiedIds.length) || 0;

    const p1 = Math.round((r1 / total) * 100);
    const p2 = Math.round((r2 / total) * 100);
    const p3 = Math.round((r3 / total) * 100);

    root.innerHTML = `
      <div class="dash-hero">
        <section class="dash-card">
          <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px;">
            <div>
              <h2 style="margin:0; font-size:20px;">📊 2027 政治背诵总览</h2>
              <div style="font-size:13px; color:var(--text-muted); margin-top:3px;">当前目标分层共 <strong>${items.length}</strong> 个核心考点 · 建议按艾宾浩斯完成三轮背诵</div>
            </div>
            <button type="button" class="btn btn-primary" id="dash-start-due-btn">
              ${dueNow > 0 ? `🔥 复习到期考点 (${dueNow}个)` : "🎴 开始今日闪卡背诵"}
            </button>
          </div>

          <div class="dash-kpi-grid">
            <div class="dash-kpi">
              <div class="dash-kpi-num" style="color:var(--crimson);">${store.streak.days} 天</div>
              <div class="dash-kpi-lbl">连续打卡</div>
            </div>
            <div class="dash-kpi">
              <div class="dash-kpi-num" style="color:var(--maogai);">${todayStudied}/${store.settings.dailyGoal}</div>
              <div class="dash-kpi-lbl">今日背诵数</div>
            </div>
            <div class="dash-kpi">
              <div class="dash-kpi-num" style="color:var(--success);">${r3}/${items.length}</div>
              <div class="dash-kpi-lbl">三轮通关数</div>
            </div>
            <div class="dash-kpi">
              <div class="dash-kpi-num" style="color:var(--amber);">${quizAcc}</div>
              <div class="dash-kpi-lbl">刷题正确率 (${quizAttempted.length}题)</div>
            </div>
          </div>
        </section>

        <section class="dash-card">
          <h3 style="margin:0 0 4px; font-size:16.5px;">🏆 三轮背诵通关进度</h3>
          <div style="font-size:12.5px; color:var(--text-muted);">“起码要三轮背诵完成后，大脑才会形成清晰的逻辑结构”</div>
          <div class="rounds-bars">
            <div class="round-bar-row">
              <div class="round-bar-head"><span>第一轮 · 建框架识记</span><span>${r1}/${items.length} (${p1}%)</span></div>
              <div class="progress-track"><div class="progress-bar" style="width:${p1}%; background:var(--maogai);"></div></div>
            </div>
            <div class="round-bar-row">
              <div class="round-bar-head"><span>第二轮 · 强化红字词</span><span>${r2}/${items.length} (${p2}%)</span></div>
              <div class="progress-track"><div class="progress-bar" style="width:${p2}%; background:var(--amber);"></div></div>
            </div>
            <div class="round-bar-row">
              <div class="round-bar-head"><span>第三轮 · 考场秒输出</span><span>${r3}/${items.length} (${p3}%)</span></div>
              <div class="progress-track"><div class="progress-bar" style="width:${p3}%; background:var(--success);"></div></div>
            </div>
          </div>
        </section>
      </div>

      <section class="dash-card" style="margin-bottom:20px;">
        <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px;">
          <div>
            <h3 style="margin:0; font-size:17px;">🔥 薄弱考点本 · 高频遗忘排行 (${weakItems.length})</h3>
            <div style="font-size:12.5px; color:var(--text-muted); margin-top:2px;">自动汇总闪卡点击“完全忘了”、挖空失误或刷题做错的考点</div>
          </div>
          ${weakItems.length ? `<button type="button" class="btn btn-primary btn-sm" id="dash-drill-weak-btn">专攻全部薄弱考点 →</button>` : ""}
        </div>
        ${
          weakItems.length
            ? `<div class="weak-list">
                ${weakItems
                  .slice(0, 15)
                  .map(
                    ({ item, lapses }) => `<div class="weak-row">
                      <div style="min-width:0;">
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:3px;">
                          ${renderSubjectBadge(item)}
                          ${renderImpBadge(item)}
                          <span class="badge badge-lapse">遗忘/失误 ${lapses} 次</span>
                        </div>
                        <div style="font-weight:700; font-size:14.5px;">${escHtml(item.title)}</div>
                      </div>
                      <div style="display:flex; gap:6px; flex-shrink:0;">
                        <button type="button" class="btn btn-outline btn-sm" data-dash-cloze="${item.id}">挖空</button>
                        <button type="button" class="btn btn-outline btn-sm" data-dash-read="${item.id}">精读</button>
                      </div>
                    </div>`
                  )
                  .join("")}
              </div>`
            : `<div style="padding:20px 0 4px; color:var(--text-muted); font-size:14px;">目前还没有高频遗忘考点，开始背诵与刷题后系统会自动为你追踪薄弱点！</div>`
        }
      </section>

      <section class="dash-card">
        <h3 style="margin:0 0 4px; font-size:17px;">🗺️ 全书 27 章掌握热力图（点击直达精读）</h3>
        <div style="font-size:12.5px; color:var(--text-muted); margin-bottom:14px;">★ 为原书《复习重点指南》标出的核心重点章</div>
        <div class="chapter-matrix">
          ${NOTES.chapters
            .map((c) => {
              const cItems = getFilteredItems({ chapterId: c.id });
              const cDone = cItems.filter((it) => store.srs[it.id] && store.srs[it.id].rounds >= 1).length;
              const cPct = cItems.length ? Math.round((cDone / cItems.length) * 100) : 0;
              return `<button type="button" class="matrix-tile" data-dash-chap="${c.id}">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:5px;">
                  <span class="badge ${c.subject === "maogai" ? "badge-maogai" : "badge-xinsixiang"}">${c.subject === "maogai" ? "毛概" : "新思想"} · ${escHtml(c.num)}</span>
                  <span style="font-size:11.5px; color:var(--text-muted);">${c.isKeyChapter ? "★重点章 · " : ""}${cDone}/${cItems.length}</span>
                </div>
                <div style="font-weight:700; font-size:13.8px; margin-bottom:8px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escHtml(c.title)}</div>
                <div class="progress-track" style="height:6px;"><div class="progress-bar" style="width:${cPct}%; background:${c.subject === "maogai" ? "var(--maogai)" : "var(--xinsixiang)"};"></div></div>
              </button>`;
            })
            .join("")}
        </div>
      </section>

      <section class="dash-card" style="margin-top:20px;">
        <h3 style="margin:0 0 10px; font-size:17px;">🧭 原书《复习重点指南》速查（2027 专升本政治）</h3>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:12px; font-size:13.5px; line-height:1.68;">
          <div style="padding:12px 14px; border-radius:10px; background:var(--bg-surface); border:1px solid var(--border-subtle);">
            <div style="font-weight:700; color:var(--crimson); margin-bottom:4px;">📌 重要度五层排序</div>
            <div><strong>极重点 &gt; 超重点 &gt; 重点背诵 &gt; 正常背诵 &gt; 选择性背诵</strong>。可在顶部随时一键按目标分数筛选：冲90+全本背；冲80+可隐藏选背；保70+主攻重点以上！</div>
          </div>
          <div style="padding:12px 14px; border-radius:10px; background:var(--bg-surface); border:1px solid var(--border-subtle);">
            <div style="font-weight:700; color:var(--xinsixiang); margin-bottom:4px;">📗 新思想四大逻辑块</div>
            <div>第1块：<strong>导论</strong>（6大考点）· 第2块：<strong>第1-5章</strong>（总论根本保证）· 第3块：<strong>第6-12章</strong>（五位一体战略支撑）· 第4块：<strong>第13-17章</strong>（安全国防统一外交党建）。重点章：导论、1、2、3、5、6、7、10、14、15、16章。</div>
          </div>
          <div style="padding:12px 14px; border-radius:10px; background:var(--bg-surface); border:1px solid var(--border-subtle);">
            <div style="font-weight:700; color:var(--maogai); margin-bottom:4px;">📘 毛概重点与三轮背诵法</div>
            <div>毛概重点章：<strong>第1、2、3、4、6、7章</strong>。第一轮、第二轮记不住很正常，坚持用<strong>闪卡+挖空默写+语音连播</strong>完成三轮通关，考场才能条件反射般无盲点输出！</div>
          </div>
        </div>
      </section>
    `;

    const startDue = root.querySelector("#dash-start-due-btn");
    if (startDue) {
      startDue.addEventListener("click", () => {
        ui.mode = "flashcard";
        ui.fc.scope = "due";
        rebuildFlashcardQueue();
        syncNavTabs();
        render();
      });
    }
    const drillWeak = root.querySelector("#dash-drill-weak-btn");
    if (drillWeak) {
      drillWeak.addEventListener("click", () => {
        ui.mode = "flashcard";
        ui.fc.subject = "all";
        ui.fc.chapterId = "all";
        ui.fc.scope = "weak";
        rebuildFlashcardQueue();
        syncNavTabs();
        render();
      });
    }
    root.querySelectorAll("[data-dash-cloze]").forEach((b) =>
      b.addEventListener("click", () => jumpToClozeItem(b.dataset.dashCloze))
    );
    root.querySelectorAll("[data-dash-read]").forEach((b) =>
      b.addEventListener("click", () => jumpToReaderItem(b.dataset.dashRead))
    );
    root.querySelectorAll("[data-dash-chap]").forEach((b) =>
      b.addEventListener("click", () => {
        ui.mode = "reader";
        ui.reader.chapterId = b.dataset.dashChap;
        syncNavTabs();
        render();
      })
    );
  }

  // =========================================================================
  // Audio TTS Player (Web Speech API, chunked for Chrome stability)
  // =========================================================================
  function buildSpeechChunks(item) {
    const chunks = [];
    const chap = CHAPTER_MAP.get(item.chapterId);
    chunks.push(`${chap ? chap.num + "，" : ""}${item.title}。`);
    if (item.logic) chunks.push(`背诵逻辑：${item.logic}。`);
    (item.points || []).forEach((pt, idx) => {
      const head = pt.heading ? `${stripMarkers(pt.heading)}：` : "";
      const body = stripMarkers(pt.text || "");
      const line = `第${idx + 1}点，${head}${body}`;
      if (line.length > 75) {
        line.split(/[。；]/).forEach((seg) => {
          if (seg.trim()) chunks.push(seg.trim() + "。");
        });
      } else {
        chunks.push(line);
      }
      (pt.subpoints || []).forEach((sp) => {
        chunks.push(stripMarkers(sp.text || ""));
      });
    });
    return chunks.filter(Boolean);
  }

  function startAudioPlaylist(itemIds, startIdx) {
    if (!("speechSynthesis" in window)) {
      showToast("当前浏览器不支持语音朗读，建议使用 Chrome / Edge / Safari");
      return;
    }
    ui.audio.playlist = itemIds.slice();
    ui.audio.pos = Math.max(0, Math.min(startIdx, itemIds.length - 1));
    ui.audio.visible = true;
    document.getElementById("audio-bar").hidden = false;
    playAudioAt(ui.audio.pos);
  }

  function playAudioAt(pos) {
    if (!ui.audio.playlist.length) return;
    window.speechSynthesis.cancel();
    ui.audio.pos = Math.max(0, Math.min(pos, ui.audio.playlist.length - 1));
    const item = ITEM_MAP.get(ui.audio.playlist[ui.audio.pos]);
    if (!item) return;

    ui.audio.speakingItemId = item.id;
    ui.audio.chunks = buildSpeechChunks(item);
    ui.audio.chunkIdx = 0;
    ui.audio.playing = true;
    updateAudioBarUi(item);
    if (ui.mode === "reader") render();
    speakNextChunk();
  }

  function speakNextChunk() {
    if (!ui.audio.playing) return;
    if (ui.audio.chunkIdx >= ui.audio.chunks.length) {
      if (ui.audio.autoNext && ui.audio.pos < ui.audio.playlist.length - 1) {
        playAudioAt(ui.audio.pos + 1);
      } else {
        ui.audio.playing = false;
        ui.audio.speakingItemId = null;
        updateAudioBarUi(ITEM_MAP.get(ui.audio.playlist[ui.audio.pos]));
        if (ui.mode === "reader") render();
      }
      return;
    }
    const text = ui.audio.chunks[ui.audio.chunkIdx];
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    u.rate = ui.audio.rate;
    u.onend = () => {
      if (!ui.audio.playing) return;
      ui.audio.chunkIdx++;
      speakNextChunk();
    };
    u.onerror = () => {
      ui.audio.playing = false;
      updateAudioBarUi(ITEM_MAP.get(ui.audio.playlist[ui.audio.pos]));
    };
    window.speechSynthesis.speak(u);
  }

  function stopAudio() {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    ui.audio.playing = false;
    ui.audio.speakingItemId = null;
    updateAudioBarUi(ITEM_MAP.get(ui.audio.playlist[ui.audio.pos]));
    if (ui.mode === "reader") render();
  }

  function updateAudioBarUi(item) {
    const titleEl = document.getElementById("audio-now-title");
    const subEl = document.getElementById("audio-now-sub");
    const playBtn = document.getElementById("audio-play-btn");
    const pulse = document.getElementById("audio-pulse");
    const rateBtn = document.getElementById("audio-rate-btn");
    if (item) {
      const chap = CHAPTER_MAP.get(item.chapterId);
      titleEl.textContent = item.title;
      subEl.textContent = `${chap ? chap.num + " " + chap.title : ""} · 第 ${ui.audio.pos + 1}/${ui.audio.playlist.length} 条`;
    }
    playBtn.textContent = ui.audio.playing ? "⏸" : "▶";
    pulse.classList.toggle("playing", ui.audio.playing);
    rateBtn.textContent = `${ui.audio.rate.toFixed(1)}x`;
  }

  // =========================================================================
  // Global Search Modal (Ctrl+K)
  // =========================================================================
  function openSearchModal() {
    const modal = document.getElementById("search-modal");
    const inp = document.getElementById("global-search-input");
    modal.hidden = false;
    inp.value = "";
    renderSearchResults("");
    setTimeout(() => inp.focus(), 30);
  }

  function closeSearchModal() {
    document.getElementById("search-modal").hidden = true;
  }

  function renderSearchResults(query) {
    const metaEl = document.getElementById("global-search-meta");
    const resEl = document.getElementById("global-search-results");
    const q = query.trim();

    if (!q) {
      metaEl.textContent = `全书共收录 ${NOTES.items.length} 个核心考点（毛概+新思想 100 页），支持搜关键词、口诀、设问或页码（如 P44）`;
      const hot = NOTES.items.filter((it) => it.importance === "extreme" || it.importance === "super").slice(0, 12);
      resEl.innerHTML = hot.map((it) => renderSearchRow(it, "")).join("");
      bindSearchRowEvents(resEl);
      return;
    }

    const pageMatch = q.match(/^[pP第]?\s*(\d{1,3})\s*页?$/);
    let hits = [];
    if (pageMatch) {
      const pNum = Number(pageMatch[1]);
      hits = NOTES.items.filter((it) => it.pages && it.pages.includes(pNum));
    } else {
      const ql = q.toLowerCase();
      hits = NOTES.items.filter((it) => {
        const blob = [
          it.title,
          it.examTopic,
          it.logic,
          it.notes,
          ...(it.questionAngles || []),
          ...(it.points || []).map((p) => `${p.heading || ""} ${p.text || ""} ${p.mnemonic || ""} ${(p.subpoints || []).map((s) => s.text).join(" ")}`),
          ...(it.callouts || []).map((c) => `${c.title} ${c.content}`),
        ]
          .join(" ")
          .toLowerCase();
        return blob.includes(ql);
      });
    }

    metaEl.textContent = `找到 ${hits.length} 个匹配考点`;
    if (!hits.length) {
      resEl.innerHTML = `<div style="padding:28px; text-align:center; color:var(--text-muted);">未找到包含“${escHtml(q)}”的考点</div>`;
      return;
    }
    resEl.innerHTML = hits.slice(0, 40).map((it) => renderSearchRow(it, q)).join("");
    bindSearchRowEvents(resEl);
  }

  function highlightMatch(text, q) {
    const safe = escHtml(stripMarkers(text));
    if (!q) return safe;
    const escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return safe.replace(new RegExp(escapedQ, "gi"), (m) => `<span class="search-hit">${m}</span>`);
  }

  function renderSearchRow(it, q) {
    const snippet = (it.points && it.points[0] && stripMarkers(it.points[0].text || it.points[0].heading || "")) || "";
    return `<button type="button" class="search-result-row" data-sr-id="${it.id}">
      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
        ${renderSubjectBadge(it)}
        ${renderImpBadge(it)}
        ${renderPagesBadge(it)}
      </div>
      <div style="font-weight:700; font-size:14.5px;">${highlightMatch(it.title, q)}</div>
      <div style="font-size:12.5px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${highlightMatch(snippet.slice(0, 80), q)}</div>
    </button>`;
  }

  function bindSearchRowEvents(resEl) {
    resEl.querySelectorAll("[data-sr-id]").forEach((btn) =>
      btn.addEventListener("click", () => {
        closeSearchModal();
        jumpToReaderItem(btn.dataset.srId);
      })
    );
  }

  // =========================================================================
  // Master Render & Navigation Binding
  // =========================================================================
  function syncNavTabs() {
    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === ui.mode);
    });
  }

  function render() {
    const root = document.getElementById("app-root");
    if (!root) return;
    updateNavBadges();
    if (ui.mode === "flashcard") renderFlashcardMode(root);
    else if (ui.mode === "cloze") renderClozeMode(root);
    else if (ui.mode === "quiz") renderQuizMode(root);
    else if (ui.mode === "reader") renderReaderMode(root);
    else if (ui.mode === "dashboard") renderDashboardMode(root);
  }

  function init() {
    applyTheme();

    // Sync goal filter select
    const goalSel = document.getElementById("goal-filter-select");
    goalSel.value = store.goalFilter;
    goalSel.addEventListener("change", () => {
      store.goalFilter = goalSel.value;
      saveStore();
      rebuildFlashcardQueue();
      rebuildClozeQueue();
      render();
      showToast(`已切换目标分层：${goalSel.options[goalSel.selectedIndex].text}`);
    });

    // Mode tabs (desktop + mobile)
    document.querySelectorAll("[data-mode]").forEach((btn) =>
      btn.addEventListener("click", () => {
        ui.mode = btn.dataset.mode;
        syncNavTabs();
        render();
        window.scrollTo({ top: 0, behavior: "instant" });
      })
    );

    document.getElementById("brand-home-btn").addEventListener("click", () => {
      ui.mode = "flashcard";
      syncNavTabs();
      render();
    });

    // Theme toggle
    document.getElementById("theme-toggle-btn").addEventListener("click", () => {
      store.theme = store.theme === "dark" ? "light" : "dark";
      applyTheme();
      saveStore();
    });

    // Search modal
    document.getElementById("open-search-btn").addEventListener("click", openSearchModal);
    document.getElementById("close-search-modal").addEventListener("click", closeSearchModal);
    document.getElementById("search-modal").addEventListener("click", (e) => {
      if (e.target.id === "search-modal") closeSearchModal();
    });
    document.getElementById("global-search-input").addEventListener("input", (e) => renderSearchResults(e.target.value));

    // Audio bar controls
    document.getElementById("open-audio-btn").addEventListener("click", () => {
      const bar = document.getElementById("audio-bar");
      if (bar.hidden) {
        const list = ui.mode === "reader" ? getFilteredItems({ chapterId: ui.reader.chapterId }).map((i) => i.id) : ui.fc.queue.length ? ui.fc.queue : getFilteredItems().map((i) => i.id);
        startAudioPlaylist(list, ui.mode === "flashcard" ? ui.fc.index : 0);
      } else {
        stopAudio();
        bar.hidden = true;
      }
    });
    document.getElementById("audio-play-btn").addEventListener("click", () => {
      if (ui.audio.playing) stopAudio();
      else playAudioAt(ui.audio.pos);
    });
    document.getElementById("audio-prev-btn").addEventListener("click", () => playAudioAt(ui.audio.pos - 1));
    document.getElementById("audio-next-btn").addEventListener("click", () => playAudioAt(ui.audio.pos + 1));
    document.getElementById("audio-rate-btn").addEventListener("click", () => {
      const rates = [0.8, 1.0, 1.2, 1.5];
      const next = rates[(rates.indexOf(ui.audio.rate) + 1) % rates.length];
      ui.audio.rate = next;
      document.getElementById("audio-rate-btn").textContent = `${next.toFixed(1)}x`;
      if (ui.audio.playing) playAudioAt(ui.audio.pos);
    });
    document.getElementById("audio-auto-next").addEventListener("change", (e) => {
      ui.audio.autoNext = e.target.checked;
    });
    document.getElementById("audio-close-btn").addEventListener("click", () => {
      stopAudio();
      document.getElementById("audio-bar").hidden = true;
    });

    // Settings & backup modal
    const settingsModal = document.getElementById("settings-modal");
    const dailySel = document.getElementById("setting-daily-goal");
    const logicSw = document.getElementById("setting-show-logic");

    document.getElementById("open-settings-btn").addEventListener("click", () => {
      dailySel.value = String(store.settings.dailyGoal);
      logicSw.checked = Boolean(store.settings.showLogicByDefault);
      settingsModal.hidden = false;
    });
    document.getElementById("close-settings-modal").addEventListener("click", () => {
      settingsModal.hidden = true;
    });
    settingsModal.addEventListener("click", (e) => {
      if (e.target.id === "settings-modal") settingsModal.hidden = true;
    });
    dailySel.addEventListener("change", () => {
      store.settings.dailyGoal = Number(dailySel.value);
      saveStore();
      render();
    });
    logicSw.addEventListener("change", () => {
      store.settings.showLogicByDefault = logicSw.checked;
      saveStore();
      render();
    });

    document.getElementById("export-progress-btn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(store, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `红笺精背进度备份_${todayStr()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      showToast("已导出学习进度备份文件");
    });

    document.getElementById("import-progress-input").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!parsed || typeof parsed !== "object" || !parsed.srs) throw new Error("invalid");
          store = Object.assign(defaultStore(), parsed);
          saveStore();
          applyTheme();
          goalSel.value = store.goalFilter;
          rebuildFlashcardQueue();
          rebuildClozeQueue();
          rebuildQuizQueue();
          render();
          settingsModal.hidden = true;
          showToast("✓ 学习进度导入成功！");
        } catch (_) {
          showToast("备份文件格式无效，请选择本应用导出的 .json 文件");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    document.getElementById("reset-progress-btn").addEventListener("click", () => {
      if (!window.confirm("确定清空所有艾宾浩斯进度、三轮计数、收藏夹与错题记录吗？此操作不可撤销。")) return;
      store = defaultStore();
      saveStore();
      applyTheme();
      rebuildFlashcardQueue();
      rebuildClozeQueue();
      rebuildQuizQueue();
      render();
      settingsModal.hidden = true;
      showToast("已重置全部学习进度");
    });

    // Global Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSearchModal();
        return;
      }
      if (e.key === "Escape") {
        closeSearchModal();
        settingsModal.hidden = true;
        return;
      }
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (!document.getElementById("search-modal").hidden || !settingsModal.hidden) return;

      if (ui.mode === "flashcard") {
        if (e.code === "Space") {
          e.preventDefault();
          ui.fc.flipped = !ui.fc.flipped;
          render();
        } else if (ui.fc.flipped && ["1", "2", "3", "4"].includes(e.key)) {
          e.preventDefault();
          handleFlashcardRate(Number(e.key));
        } else if (e.key === "ArrowLeft" && ui.fc.index > 0) {
          ui.fc.index--;
          resetFlashcardTurn();
          render();
        } else if (e.key === "ArrowRight" && ui.fc.index < ui.fc.queue.length - 1) {
          ui.fc.index++;
          resetFlashcardTurn();
          render();
        }
      } else if (ui.mode === "cloze" && ui.cloze.subMode !== "type") {
        if (e.code === "Space") {
          e.preventDefault();
          revealNextClozeBlank(document.getElementById("app-root"));
        }
      }
    });

    // Initial queue & render
    rebuildFlashcardQueue();
    rebuildClozeQueue();
    rebuildQuizQueue();
    render();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
