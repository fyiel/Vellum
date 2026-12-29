import DOMPurify from "dompurify";
import { annotateMoney } from "../lib/fx.js";
import {
  getSeries,
  getChapters,
  getChapter,
  getChapterGallery,
  prefetchChapter,
  seriesKey,
} from "../lib/api.js";
import { apiUrl } from "../lib/http.js";
import { go, back, hashSlug } from "../lib/router.js";
import { loadDownloadedNovelChapter, novelDlEntry } from "../lib/dl-novel.js";
import { dlEntries } from "../lib/downloads.js";
import {
  readSet,
  saveRead,
  posGet,
  posSet,
  touchLibrary,
  loadSettings,
  saveSettings,
  SET_DEFAULT,
} from "../lib/store.js";
import { $, $$, esc } from "../lib/dom.js";

let settings = loadSettings();
const THEME_BG = {
  dark: "#181818",
  black: "#000000",
  sepia: "#f4ecd8",
  light: "#fbfbfd",
};
const WIDTHS = { narrow: "34em", normal: "40em", wide: "46em" };
const applySettings = () => {
  const r = $("#reader");
  r.dataset.theme = settings.theme;
  r.style.setProperty("--rsize", settings.size + "px");
  r.style.setProperty("--rlh", settings.lh);
  r.style.setProperty("--rwidth", WIDTHS[settings.width] ?? WIDTHS.normal);
  r.style.setProperty(
    "--rfont",
    settings.font === "sans" ? "var(--font)" : "var(--serif)",
  );

  const bg = THEME_BG[settings.theme];
  document.querySelector("meta[name=theme-color]").content = bg;
  // reader scrolls the document (so Safari minimises its toolbar. paint the page bg to match during rubber band)
  if (state.view === "reader") document.body.style.background = bg;
};

const state = { view: "home", series: null, slug: null, chapters: [], chaptersFromDownloads: false };

const R = $("#reader");
const prose = $("#reader-prose");
const rfoot = $("#reader-foot");
const blockUrls = new WeakMap();
const releaseUrls = urls => { for (const url of urls || []) URL.revokeObjectURL(url); };
const setProse = html => {
  prose.querySelectorAll(".ch-block").forEach(block => releaseUrls(blockUrls.get(block)));
  prose.innerHTML = html;
};
let chromeHidden = false;
const rd = {
  slug: null,
  gen: 0,
  first: 0,
  last: -1,
  cur: -1,
  loading: false,
  ploading: false,
  buffering: false,
  end: false,
  failed: false,
  resumeP: 0,
  ctrl: null,
  coveredCatalog: null,
  coveredSlug: null,
  coveredThrough: -1,
};

const chapterIndex = (n) => state.chapters.findIndex((c) => c.n === n);
const blockFor = (idx) => prose.querySelector(`.ch-block[data-idx="${idx}"]`);

// block geometry is read on every scroll frame, cache it and rebuild only when the
// stream mutates or the viewport changes so layout is not forced per frame
let offCache = new Map();
const rebuildOffsets = () => {
  offCache = new Map();
  for (const b of prose.querySelectorAll(".ch-block")) {
    offCache.set(Number(b.dataset.idx), { top: b.offsetTop, h: b.offsetHeight });
  }
};
const offOf = (idx, b) => offCache.get(idx) ?? { top: b.offsetTop, h: b.offsetHeight };

const scrollY = () => window.scrollY;
const viewH = () => window.innerHeight;
const docH = () => document.documentElement.scrollHeight;

// A touch gesture — and the momentum that keeps running after the finger lifts — both keep
// firing scroll events, so "no scroll event for a moment" is the only reliable sign that the
// page has settled. iOS resolves a programmatic scroll during a gesture differently from a
// wheel, so on touch devices we never move the scroll mid-gesture: corrections are deferred to
// the idle pass, which is gesture-safe precisely because momentum keeps resetting its timer.
const touchDevice = navigator.maxTouchPoints > 0;
let lastScrollAt = 0;
let pendingShift = 0;
const gestureActive = () => touchDevice && performance.now() - lastScrollAt < 250;
const shiftBy = (delta) => {
  if (!delta) return;
  if (gestureActive()) pendingShift += delta;
  else window.scrollBy(0, delta);
};
const flushShift = () => {
  const delta = pendingShift;
  pendingShift = 0;
  if (delta && state.view === "reader") window.scrollBy(0, delta);
};

prose.addEventListener(
  "load",
  (e) => {
    const img = e.target;
    if (img.tagName !== "IMG" || state.view !== "reader") return;
    const r = img.getBoundingClientRect();
    // compensate the full growth so the reading text never drifts, this is exact
    // because chapter images always grow from zero height
    if (r.top < 0) shiftBy(r.bottom - r.top);
    rebuildOffsets();
  },
  true,
);

window.addEventListener("resize", rebuildOffsets);

export async function showReader(slug, n) {
  window.__vellumDebug?.('reader', { slug, n });
  // A chapter link can replace the current block before the scroll idle handler
  // runs. Persist the position while the old chapter's geometry still exists.
  if (state.view === "reader") posSave();
  rd.ctrl?.abort();
  const ctrl = new AbortController();
  rd.ctrl = ctrl;
  const routeGen = ++rd.gen;
  state.view = "reader";
  state.series = null; // never carry the previous series metadata into this slug's library entry
  R.classList.add("active");
  // takeover hides the shell and lets the document scroll through the reader
  document.documentElement.classList.add("reading");
  document.body.classList.add("reading");
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  applySettings();

  const useDownloads = () => {
    const saved = dlEntries().filter(entry => entry.kind === "novel" && entry.key === slug && Number.isFinite(Number(entry.id)));
    if (!saved.length) return false;
    state.slug = slug;
    state.chapters = saved.map(entry => ({ n: Number(entry.id), t: entry.label || `Chapter ${entry.id}` })).sort((a, b) => a.n - b.n);
    state.chaptersFromDownloads = true;
    state.series = { key: seriesKey(slug), nfSlug: slug, title: saved[0].title, totalChapters: state.chapters.length };
    return true;
  };
  if (navigator.onLine === false) useDownloads();

  if (state.slug !== slug || !state.chapters.length || (state.chaptersFromDownloads && navigator.onLine !== false)) {
    // Fetch the requested text alongside the list without replacing a saved copy
    if (navigator.onLine !== false && !novelDlEntry(slug, n)) {
      prefetchChapter(slug, n, { signal: ctrl.signal });
    }
    setProse(`<div class="spinner"></div>`);
    rfoot.innerHTML = "";
    try {
      const { chapters } = await getChapters(slug, { signal: ctrl.signal });
      if (routeGen !== rd.gen) return; // closed or re navigated while the list was loading
      if (!Array.isArray(chapters)) throw new Error("couldn't load the chapter list");
      state.slug = slug;
      state.chapters = chapters;
      state.chaptersFromDownloads = false;
    } catch (e) {
      if (routeGen !== rd.gen) return; // a dead route must not render into the live view
      if (!useDownloads()) {
        setProse(`<div class="empty">${esc(e.message)}<button class="btn" id="reader-list-retry">retry</button></div>`);
        $("#reader-list-retry").onclick = () => showReader(slug, n);
        return;
      }
    }
  }
  if (document.fonts?.ready) document.fonts.ready.then(rebuildOffsets);
  if (state.series?.nfSlug !== slug) hydrateSeries(slug, ctrl);

  const idx = chapterIndex(n);
  if (idx < 0) {
    setProse(`<div class="empty">chapter ${esc(n)} isn’t available</div>`);
    rfoot.innerHTML = "";
    return;
  }
  const pos = posGet(slug);
  await startAt(slug, idx, pos && pos.n === n ? pos.p : 0);
}

async function hydrateSeries(slug, ctrl) {
  const key = seriesKey(slug);
  try {
    const s = await getSeries(key, { signal: ctrl.signal });
    if (rd.ctrl !== ctrl || ctrl.signal.aborted || state.view !== "reader") return;
    state.series = { ...s, key: s.key ?? key };
    if (rd.cur >= 0) updateLibrary(rd.cur);
  } catch {}
}

export const closeReader = () => {
  rd.ctrl?.abort();
  rd.ctrl = null;
  pendingShift = 0;
  rd.gen++; // invalidate any pending chapter load so it can't keep mutating the hidden reader
  clearTimeout(idleTimer);
  posSave();
  setProse("");
  closeSheet(false);
  closeDrawer(false);
  R.classList.remove("active");
  document.documentElement.classList.remove("reading");
  document.body.classList.remove("reading");
  document.body.style.background = "";
  state.slug = null;
  state.chapters = [];
  rd.coveredCatalog = null;
  rd.coveredSlug = null;
  rd.coveredThrough = -1;
  if ("scrollRestoration" in history) history.scrollRestoration = "auto";
  if (state.view === "reader") state.view = "home";
};

async function startAt(slug, idx, p = 0) {
  window.__vellumDebug?.('startAt', { slug, idx, p: Math.round(p * 100) / 100 });
  const gen = ++rd.gen;
  pendingShift = 0;
  Object.assign(rd, {
    slug,
    first: idx,
    last: idx - 1,
    cur: -1,
    loading: false,
    ploading: false,
    buffering: false,
    end: false,
    failed: false,
    resumeP: p,
  });
  setProse(`<div class="spinner" id="boot-spin"></div>`);
  rfoot.innerHTML = "";
  setChrome(false);

  const ok = await appendNext(gen);
  if (gen !== rd.gen) return;
  $("#boot-spin")?.remove();
  if (!ok) {
    setProse(`<div class="empty">(x_x)\n\ncouldn’t load this chapter</div>`);
    return;
  }

  renderPrevHint();
  rebuildOffsets(); // the hint button shifts every block top
  const b = blockFor(idx);
  window.scrollTo(
    0,
    p > 0 && b ? Math.max(0, b.offsetTop + p * b.offsetHeight - viewH()) : 0,
  );
  setCurrent(idx);
  updateProgress();
  ensureBuffer();
}

// a downloaded chapter reads from disk even online — it is the offline copy;
// on network failure fall back to it as well
const localChapter = async (slug, n, signal) => {
  const chapter = await loadDownloadedNovelChapter(slug, n, { signal }).catch(() => null);
  if (chapter) chapter.objectUrls = [...new Set([...chapter.html.matchAll(/src="(blob:[^"]+)"/g)].map(match => match[1]))];
  return chapter;
};
const fetchGallery = (n) => getChapterGallery(rd.slug, n, { signal: rd.ctrl?.signal })
  .then(data => Array.isArray(data?.items) ? data.items : [])
  .catch(() => []);
const fetchChapter = async (n) => {
  const { slug, ctrl } = rd;
  // Overlay art is an enhancement: never hold up the chapter body on the gallery request.
  const gallery = fetchGallery(n);
  let chapter;
  const local = await localChapter(slug, n, ctrl?.signal);
  if (local) chapter = local;
  else {
    try { chapter = await getChapter(slug, n, { signal: ctrl?.signal }); }
    catch (error) {
      const fallback = await localChapter(slug, n, ctrl?.signal);
      if (!fallback) throw error;
      chapter = fallback;
    }
  }
  chapter.gallery = gallery;
  return chapter;
};

const prefetch = (idx) => {
  const c = state.chapters[idx];
  if (c) prefetchChapter(rd.slug, c.n, { signal: rd.ctrl?.signal });
};

// chapter html is third party scraped content, allow only the formatting the reader styles
// and never event handlers, ids or styles, so a hostile source cannot run script in the app
const CLEAN = {
  ALLOWED_TAGS: [
    "p", "div", "br", "b", "strong", "i", "em", "u", "s", "del", "ins",
    "ul", "ol", "li", "dl", "dt", "dd", "blockquote",
    "h1", "h2", "h3", "h4", "h5", "h6",
    "pre", "code", "hr", "table", "thead", "tbody", "tr", "th", "td",
    "img", "figure", "figcaption", "span", "sub", "sup", "a",
  ],
  ALLOWED_ATTR: ["href", "src", "class"],
  // a data uri may not hide behind an http prefix, fail closed on the whole value;
  // blob: covers downloaded chapter images served from local storage
  ALLOWED_URI_REGEXP: /^(?:(?:https?|blob):(?!.*data:)|(?!\/\/)\/|data:image\/(?:png|jpe?g|gif|webp|avif|bmp))/i,
};

// dompurify's data uri allowlist is additive only, so scrub any data uri that
// is not a raster image after sanitizing (its serializer quotes attrs with ")
const scrubDataUri = s => s.replace(/\s(?:src|href)="data:(?!image\/(?:png|jpe?g|gif|webp|avif|bmp))[^"]*"/gi, "");

// Reuse sanitization for an unchanged body, but a saved chapter can be replaced
// while the reader stays open (and the network cache can refresh after its TTL).
const cleanCache = new Map();
const CLEAN_MAX = 20;
const cleanBody = (slug, n, html) => {
  const key = `${slug}:${n}`;
  const temporary = html.includes("blob:");
  const cached = temporary ? undefined : cleanCache.get(key);
  let body = cached?.html === html ? cached.body : undefined;
  if (body === undefined) {
    body = scrubDataUri(DOMPurify.sanitize(html, CLEAN))
      .replace(/<img\b/g, '<img loading="lazy" decoding="async"');
    if (!temporary) {
      cleanCache.set(key, { html, body });
      if (cleanCache.size > CLEAN_MAX) cleanCache.delete(cleanCache.keys().next().value);
    }
  }
  return body
    .replace(/<p>/g, '<div class="rp">')
    .replace(/<\/p>/g, "</div>");
};

// Lunox marks chat with a leading box-drawing character, but the protagonist's replies
// are plain paragraphs. A plain line between chat lines is almost always him replying,
// so give those a subtle reply style without changing the source text.
const chatBeat = text => {
  if (text.length > 48) return false;
  if (/[?…]$/.test(text)) return true;
  return /^(ah|oh|huh|what|hmm|wow|wait|no|yes|eh)\b/i.test(text);
};

const markChatLines = block => {
  const rows = [...block.querySelectorAll(".rp")];
  for (let i = 0; i < rows.length; i++) {
    const text = rows[i].textContent.trim();
    if (!text) continue;
    if (text.startsWith("└")) {
      rows[i].classList.add("chat");
      continue;
    }
    const prev = rows[i - 1];
    const next = rows[i + 1];
    const prevChat = prev && (prev.classList.contains("chat") || prev.classList.contains("chat-reply"));
    const nextChat = next && next.textContent.trim().startsWith("└");
    if (text.startsWith("-") || (prevChat && nextChat) || ((prevChat || nextChat) && chatBeat(text))) {
      rows[i].classList.add("chat-reply");
    }
  }
};

// some chapters pad every line with <p>&nbsp;</p>; those are spacing, not paragraphs
const dropEmptyRows = block => {
  for (const row of block.querySelectorAll(".rp")) {
    if (row.querySelector("img,figure")) continue;
    if (!row.textContent.replace(/\u00a0/g, " ").trim()) row.remove();
  }
};

// Gallery illustrations arrive separately from the cached chapter HTML. Anchors match
// visible text with the same case/whitespace/quote/dash folding as the backend.
const galleryText = value => String(value ?? "")
  .normalize("NFKC")
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201c\u201d]/g, '"')
  .replace(/[\u2013\u2014]/g, "-")
  .replace(/\s+/g, " ")
  .trim()
  .toLowerCase();

const galleryAnchor = (block, anchor, occurrence = 1) => {
  const needle = galleryText(anchor);
  if (!needle) return null;
  const leaves = ".rp, li, figcaption, td, th, h1, h2, h3, h4, h5, h6, pre";
  const candidates = [];
  for (const el of block.querySelectorAll(`${leaves}, blockquote`)) {
    if (el.matches(":scope > h2") || el.closest(".gallery-illust")) continue;
    if (!galleryText(el.textContent).includes(needle)) continue;
    if (el.matches("blockquote") && [...el.querySelectorAll(leaves)].some(child => galleryText(child.textContent).includes(needle))) continue;
    candidates.push(el);
  }
  return candidates[occurrence - 1] ?? null;
};

const topBlockChild = (block, el) => {
  let node = el;
  while (node.parentElement && node.parentElement !== block) node = node.parentElement;
  return node;
};

const galleryFigure = item => {
  const images = Array.isArray(item?.images) ? item.images : [];
  const media = document.createElement("div");
  media.className = "gallery-illust-media";
  for (const image of images) {
    const url = typeof image?.url === "string" ? image.url : "";
    if (!url.startsWith("/read/api/gallery/image/")) continue;
    const img = document.createElement("img");
    img.src = apiUrl(url);
    img.alt = image.alt || item.caption || (item.kind === "post" ? "Gallery post illustration" : "Illustration");
    img.loading = "lazy";
    img.decoding = "async";
    if (Number.isFinite(image.width) && image.width > 0) img.width = image.width;
    if (Number.isFinite(image.height) && image.height > 0) img.height = image.height;
    media.append(img);
  }
  if (!media.childElementCount) return null;
  const figure = document.createElement("figure");
  figure.className = "gallery-illust";
  figure.dataset.kind = item.kind === "post" ? "post" : "moment";
  figure.dataset.galleryId = item.id || "";
  figure.append(media);
  if (item.caption) {
    const caption = document.createElement("figcaption");
    caption.textContent = item.caption;
    figure.append(caption);
  }
  return figure;
};

const applyGallery = (block, items) => {
  const inserted = [];
  if (!Array.isArray(items) || !items.length) return inserted;
  const ordered = [...items].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.id || "").localeCompare(String(b.id || "")));
  const afterCursor = new Map();
  const insertAfter = (base, figure) => {
    const previous = afterCursor.get(base) || base;
    previous.after(figure);
    afterCursor.set(base, figure);
  };
  for (const item of ordered) {
    if (!item || typeof item !== "object") continue;
    const figure = galleryFigure(item);
    if (!figure) continue;
    const placement = item.placement || "after";
    if (placement === "chapter-end") {
      block.append(figure);
      inserted.push(figure);
      continue;
    }
    if (placement === "chapter-start") {
      const meta = block.querySelector(":scope > .reader-ch-meta");
      const heading = meta?.nextElementSibling;
      const base = heading?.tagName === "H2" ? heading : meta;
      if (base) insertAfter(base, figure);
      else block.prepend(figure);
      inserted.push(figure);
      continue;
    }
    const target = galleryAnchor(block, item.anchor, Number(item.occurrence) || 1);
    if (!target) {
      window.__vellumDebug?.("gallery-unresolved", { id: item.id, anchor: item.anchor });
      continue;
    }
    let base = target;
    if (placement.endsWith("-block")) base = target.closest("blockquote") || topBlockChild(block, target);
    if (placement.startsWith("before")) base.before(figure);
    else insertAfter(base, figure);
    inserted.push(figure);
  }
  return inserted;
};

const attachGallery = (block, value) => {
  if (!value) return;
  const apply = items => {
    if (!block.isConnected) return;
    const inserted = applyGallery(block, items);
    if (!inserted.length) return;
    for (const figure of inserted) {
      const rect = figure.getBoundingClientRect();
      if (rect.top < 0 && rect.height) shiftBy(rect.height);
    }
    rebuildOffsets();
  };
  if (typeof value.then === "function") value.then(apply).catch(() => {});
  else apply(value);
};

const makeBlock = (idx, c, ch) => {
  if (typeof ch?.html !== "string") throw new Error("bad chapter body");
  const block = document.createElement("section");
  block.className = "ch-block";
  block.dataset.idx = idx;
  // paragraphs as <div> not <p> so Safari doesn't flag the page as a Reader article (which kills our JS scroll)
  const body = cleanBody(rd.slug, c.n, ch.html);
  const title = ch.title || c.t;
  block.innerHTML =
    `<div class="reader-ch-meta">chapter ${esc(c.d ?? c.n)} of ${state.chapters.length}</div>` +
    (title ? `<h2>${esc(title)}</h2>` : "") +
    body;
  dropEmptyRows(block);
  markChatLines(block);
  annotateMoney(block);
  blockUrls.set(block, ch.objectUrls);
  attachGallery(block, ch.gallery);
  return block;
};

async function appendNext(gen = rd.gen) {
  if (rd.loading || rd.end || rd.failed) return false;
  const idx = rd.last + 1;
  const c = state.chapters[idx];
  if (!c) {
    rd.end = true;
    renderFoot();
    return false;
  }

  rd.loading = true;
  renderFoot();
  let ch;
  try {
    ch = await fetchChapter(c.n);
  } catch {
    if (gen !== rd.gen) return false;
    rd.loading = false;
    rd.failed = true;
    renderFoot();
    return false;
  }
  if (gen !== rd.gen) { releaseUrls(ch.objectUrls); return false; }
  try {
    prose.appendChild(makeBlock(idx, c, ch));
    rebuildOffsets();
  } catch {
    releaseUrls(ch.objectUrls);
    rd.loading = false;
    if (gen === rd.gen) {
      rd.failed = true;
      renderFoot();
    }
    return false;
  }
  rd.last = idx;
  rd.loading = false;
  renderFoot();
  prefetch(idx + 1);
  prefetch(idx + 2);
  return true;
}

const renderFoot = () => {
  if (rd.failed) {
    const c = state.chapters[rd.last + 1];
    rfoot.innerHTML = `<div class="rfoot-err">(x_x) couldn’t load ${esc(c ? c.t : "the next chapter")}<button class="btn" id="rfoot-retry">retry</button></div>`;
    $("#rfoot-retry").onclick = () => {
      rd.failed = false;
      renderFoot();
      // boot failure never rendered a block, restart it so chrome and progress come up
      if (rd.last < rd.first) startAt(rd.slug, rd.first, rd.resumeP);
      else ensureBuffer();
    };
  } else if (rd.end) {
    const s = state.series;
    const ongoing = /ongoing/i.test(s?.nfStatus || s?.status || "");
    rfoot.innerHTML = `<div class="rfoot-end">
          <div class="rfoot-end-mark">(￣▽￣)b</div>
          <div class="rfoot-end-title">all caught up</div>
          <div class="rfoot-end-sub">${ongoing ? "this novel is ongoing. new chapters will appear here." : `all ${state.chapters.length} chapters read.`}</div>
          <button class="btn" id="rfoot-back">back to series</button></div>`;
    $("#rfoot-back").onclick = exitReader;
  } else if (rd.loading) {
    rfoot.innerHTML = `<div class="rfoot-load"><span class="minispin"></span></div>`;
  } else rfoot.innerHTML = "";
};

async function ensureBuffer() {
  if (state.view !== "reader" || rd.buffering) return;
  const gen = rd.gen;
  rd.buffering = true;
  let guard = 0;
  while (
    gen === rd.gen &&
    state.view === "reader" &&
    !rd.end &&
    !rd.failed &&
    guard++ < 10 &&
    docH() - (scrollY() + viewH()) < viewH() * 2
  ) {
    if (!(await appendNext(gen))) break;
  }
  if (gen === rd.gen) rd.buffering = false;
}

const renderPrevHint = () => {
  $("#ch-prev")?.remove();
  if (rd.first <= 0) return;
  const c = state.chapters[rd.first - 1];
  prose.insertAdjacentHTML(
    "afterbegin",
    `<button class="ch-prev" id="ch-prev">‹ ${esc(c.t)}</button>`,
  );
  $("#ch-prev").onclick = loadPrev;
};

async function loadPrev() {
  if (rd.ploading || rd.first <= 0) return;
  const gen = rd.gen;
  const idx = rd.first - 1;
  const c = state.chapters[idx];
  rd.ploading = true;
  const btn = $("#ch-prev");
  if (btn) btn.disabled = true;

  let ch;
  try {
    ch = await fetchChapter(c.n);
  } catch {
    if (gen !== rd.gen) return;
    rd.ploading = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "couldn’t load · try again";
    }
    return;
  }
  if (gen !== rd.gen) { releaseUrls(ch.objectUrls); return; }

  const h = docH();
  const y = scrollY(); // same reason as trimTop: compensate from the pre-mutation position
  $("#ch-prev")?.remove();
  try {
    prose.prepend(makeBlock(idx, c, ch));
    rebuildOffsets();
  } catch {
    releaseUrls(ch.objectUrls);
    rd.ploading = false;
    renderPrevHint();
    return;
  }
  rd.first = idx;
  renderPrevHint();
  rebuildOffsets(); // the hint button shifts every block top
  window.scrollTo(0, Math.max(0, y + (docH() - h)));
  rd.ploading = false;
}

// Drop the spent chapters that sit more than a viewport above the reader. Pick every block
// from the geometry captured before the pass, then remove them and correct the scroll once:
// per-block removals let the browser clamp the scroll on each shorter intermediate document,
// and a correction issued during a gesture can be ignored, leaving the reader at the bottom
// of the now much shorter buffer.
function trimTop() {
  const y = scrollY();
  const h = docH();
  const limit = y - viewH();
  const drop = [];
  for (const block of prose.querySelectorAll(".ch-block")) {
    if (Number(block.dataset.idx) >= rd.cur - 2) break;
    if (block.offsetTop + block.offsetHeight > limit) break;
    drop.push(block);
  }
  if (!drop.length) return;

  const debug = { drop: drop.length, cur: rd.cur, y: Math.round(y), h };
  for (const block of drop) {
    releaseUrls(blockUrls.get(block));
    block.remove();
  }
  const first = prose.querySelector(".ch-block");
  rd.first = first ? Number(first.dataset.idx) : rd.last + 1;
  renderPrevHint();
  window.scrollTo(0, Math.max(0, y - (h - docH())));
  rebuildOffsets();
  window.__vellumDebug?.('trim', {
    ...debug,
    after: Math.round(scrollY()),
    dh: Math.round(docH()),
    blocks: prose.querySelectorAll(".ch-block").length,
    first: rd.first,
  });
}

function setCurrent(idx) {
  if (idx < 0 || idx === rd.cur) return;
  rd.cur = idx;

  const c = state.chapters[idx];
  window.__vellumDebug?.('chapter', { idx, n: c.n });
  $("#r-title").textContent = c.t;
  history.replaceState(null, "", `#/read/${hashSlug(rd.slug)}/${c.n}`);

  // A deep link still marks every preceding chapter read. Once that prefix has
  // been checked, successive chapter changes need only examine new chapters.
  if (rd.coveredCatalog !== state.chapters || rd.coveredSlug !== rd.slug) {
    rd.coveredCatalog = state.chapters;
    rd.coveredSlug = rd.slug;
    rd.coveredThrough = -1;
  }
  if (idx > rd.coveredThrough) {
    const set = readSet(rd.slug);
    let changed = false;
    for (let i = rd.coveredThrough + 1; i <= idx; i++) {
      const n = state.chapters[i].n;
      if (!set.has(n)) {
        set.add(n);
        changed = true;
      }
    }
    rd.coveredThrough = idx;
    if (changed) {
      saveRead(rd.slug, set);
      updateLibrary(idx, set.size);
    }
  }
}

// Another tab may reset a book's progress while this reader is open.
window.addEventListener('storage', event => {
  if (event.key === null || event.key === `vellum:read:${rd.slug}`) rd.coveredThrough = -1;
});

const topChapterIdx = () => {
  const y = scrollY() + 90;
  const blocks = prose.querySelectorAll(".ch-block");
  if (!blocks.length) return -1;
  let idx = Number(blocks[0].dataset.idx);
  for (const b of blocks) {
    if (offOf(Number(b.dataset.idx), b).top <= y) idx = Number(b.dataset.idx);
    else break;
  }
  return idx;
};

const markChapterRead = (n) => {
  const set = readSet(rd.slug);
  if (set.has(n)) return;
  set.add(n);
  saveRead(rd.slug, set);
};

const updateLibrary = (idx, readSize) => {
  const s = state.series;
  if (!s) return; // nothing is known about this series yet, do not write junk into the library
  const c = state.chapters[idx];
  touchLibrary({
    slug: rd.slug,
    id: s.id,
    title: s.title,
    cover: s.cover,
    lastN: c.n,
    total: state.chaptersFromDownloads ? undefined : state.chapters.length,
    readCount: readSize ?? readSet(rd.slug).size,
  });
};

const chapterProgress = () => {
  const b = blockFor(rd.cur);
  if (!b) return 0;
  const o = offOf(rd.cur, b);
  return Math.min(
    1,
    Math.max(
      0,
      (scrollY() + viewH() - o.top) / Math.max(1, o.h),
    ),
  );
};

const posSave = () => {
  if (state.view !== "reader" || rd.cur < 0) return;
  const c = state.chapters[rd.cur];
  if (c) {
    const p = chapterProgress();
    posSet(rd.slug, { n: c.n, p, at: Date.now() });
    window.__vellumDebug?.('pos', { n: c.n, p: Math.round(p * 100) / 100 });
  }
};

const setChrome = (hide) => {
  chromeHidden = hide;
  R.classList.toggle("hide-chrome", hide);
};
const updateProgress = () => {
  if (rd.cur < 0) return;
  const p = chapterProgress();
  $("#rprogbar").style.width = (p * 100).toFixed(1) + "%";
  $("#r-pos").textContent =
    `${state.chapters[rd.cur].d ?? state.chapters[rd.cur].n} / ${state.chapters.length} · ${Math.round(p * 100)}%`;
};

let ticking = false;
let idleTimer;
window.addEventListener(
  "scroll",
  () => {
    if (state.view !== "reader") return;
    lastScrollAt = performance.now();
    if (!ticking) {
      ticking = true;
      const gen = rd.gen;
      requestAnimationFrame(() => {
        if (state.view !== "reader" || gen !== rd.gen) {
          ticking = false;
          return;
        }
        if (!chromeHidden && scrollY() > 40) setChrome(true);
        setCurrent(topChapterIdx());
        updateProgress();
        ensureBuffer();
        // never trim from here: a scroll correction issued mid-gesture is ignored on some
        // browsers, and the shortened document then clamps the reader to the bottom of the
        // buffer: the trim waits for the idle pass instead
        ticking = false;
      });
    }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(onScrollIdle, 300);
  },
  { passive: true },
);

// a held finger fires no scroll events, so the idle timer can run a trim while the reader
// is still touching the page. Safari resolves the scroll correction against the gesture that
// is still in progress and lands on a chapter boundary, so the trim waits for the touch to end
let touchActive = false;
window.addEventListener("touchstart", () => {
  touchActive = true;
  clearTimeout(idleTimer);
}, { passive: true });
const touchReleased = () => {
  touchActive = false;
  if (state.view !== "reader" || rd.cur < 0) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(onScrollIdle, 300);
};
window.addEventListener("touchend", touchReleased, { passive: true });
window.addEventListener("touchcancel", touchReleased, { passive: true });

const onScrollIdle = () => {
  if (state.view !== "reader" || rd.cur < 0 || touchActive) return;
  // a pending image correction scrolls the page; trim only after that programmatic
  // scroll has settled, or the trim correction can be resolved against it
  const shifting = pendingShift;
  flushShift();
  if (shifting) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(onScrollIdle, 150);
    return;
  }
  trimTop();
  posSave();
  if (chapterProgress() >= 0.98) {
    markChapterRead(state.chapters[rd.cur].n);
    updateLibrary(rd.cur);
  }
};

window.addEventListener("pagehide", posSave);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") posSave();
});

R.addEventListener("click", (e) => {
  if (e.target.closest("a, button")) return;
  if (String(window.getSelection?.() ?? "")) return;
  setChrome(!chromeHidden);
});

const exitReader = () => {
  closeReader();
  if (state.series) go(`#/series/${encodeURIComponent(state.series.key)}`);
  else back();
};
$("#r-back").onclick = exitReader;

const jumpBy = (d) => {
  const c = state.chapters[rd.cur + d];
  if (c) go(`#/read/${hashSlug(rd.slug)}/${c.n}`);
};
window.addEventListener("keydown", (e) => {
  if (state.view !== "reader" || trapDialogFocus(e)) return;
  if (e.target.closest("input, textarea, button, select, [contenteditable]")) return;
  if (e.key === "ArrowRight") jumpBy(1);
  if (e.key === "ArrowLeft") jumpBy(-1);
});

const drawer = $("#drawer"),
  drawerBd = $("#drawer-backdrop");
const dw = { lo: 0, hi: 0, q: "" };
let dialogFocus = null;
const trapDialogFocus = event => {
  const open = drawer.classList.contains("open") ? drawer : sheet.classList.contains("open") ? sheet : null;
  if (!open) return false;
  if (event.key === "Escape") {
    event.preventDefault();
    if (open === drawer) closeDrawer();
    else closeSheet();
  } else if (event.key === "Tab") {
    const focusable = [...open.querySelectorAll('input, a[href], button:not([disabled])')];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
  return true;
};

const openDrawer = () => {
  if (!state.chapters.length) return;
  closeSheet(false);
  dialogFocus = document.activeElement;
  dw.q = "";
  $("#dw-q").value = "";
  dw.lo = Math.max(0, rd.cur - 25);
  dw.hi = Math.min(state.chapters.length, rd.cur + 75);
  renderDrawer();
  drawer.classList.add("open");
  drawerBd.classList.add("open");
  drawer.inert = false;
  drawer.setAttribute("aria-hidden", "false");
  R.inert = true;
  $("#r-list").setAttribute("aria-expanded", "true");
  $("#dw-q").focus({ preventScroll: true });
  $("#drawer-list .chap.current")?.scrollIntoView({ block: "center" });
};
const closeDrawer = (restoreFocus = true) => {
  const wasOpen = drawer.classList.contains("open");
  drawer.classList.remove("open");
  drawerBd.classList.remove("open");
  drawer.inert = true;
  drawer.setAttribute("aria-hidden", "true");
  R.inert = false;
  $("#r-list").setAttribute("aria-expanded", "false");
  if (wasOpen && restoreFocus) dialogFocus?.focus({ preventScroll: true });
  if (wasOpen) dialogFocus = null;
};
$("#r-list").onclick = openDrawer;
drawerBd.onclick = closeDrawer;
$("#drawer-list").addEventListener("click", (e) => {
  if (e.target.closest("a")) closeDrawer();
});
$("#dw-q").addEventListener("input", (e) => {
  dw.q = e.target.value.trim();
  renderDrawer();
});

function renderDrawer() {
  const listEl = $("#drawer-list");
  const set = readSet(rd.slug);
  const total = state.chapters.length;

  let rows;
  if (dw.q) {
    const f = dw.q.toLowerCase();
    const asNum = Number(dw.q);
    const numeric = Number.isFinite(asNum);
    rows = [];
    for (let i = 0; i < total && rows.length < 200; i++) {
      const c = state.chapters[i];
      if ((c.t || "").toLowerCase().includes(f) || (numeric && c.n === asNum)) {
        rows.push({ c, i });
      }
    }
  } else {
    rows = state.chapters
      .slice(dw.lo, dw.hi)
      .map((c, k) => ({ c, i: dw.lo + k }));
  }

  const row = ({
    c,
    i,
  }, read = set) => `<a class="chap${read.has(c.n) ? " read" : ""}${i === rd.cur ? " current" : ""}" href="#/read/${hashSlug(rd.slug)}/${esc(c.n)}">
      <span class="n">#${esc(c.d ?? c.n)}</span><span class="t">${esc(c.t)}</span><span class="dot"></span></a>`;
  const extraRows = (from, to) => {
    const read = readSet(rd.slug);
    return state.chapters.slice(from, to).map((c, index) => row({ c, i: from + index }, read)).join("");
  };
  listEl.innerHTML =
    (!dw.q && dw.lo > 0
      ? `<button class="drawer-more" id="dw-earlier">${dw.lo} earlier…</button>`
      : "") +
    (rows.length
      ? rows.map(item => row(item)).join("")
      : `<div class="empty">(´д｀)\n\nno matching chapters</div>`) +
    (!dw.q && dw.hi < total
      ? `<button class="drawer-more" id="dw-later">${total - dw.hi} later…</button>`
      : "");

  $("#dw-earlier")?.addEventListener("click", (event) => {
    const first = listEl.querySelector(".chap");
    const top = first?.getBoundingClientRect().top;
    const previous = dw.lo;
    dw.lo = Math.max(0, dw.lo - 150);
    const button = event.currentTarget;
    button.insertAdjacentHTML("afterend", extraRows(dw.lo, previous));
    if (dw.lo) button.textContent = `${dw.lo} earlier…`;
    else {
      if (document.activeElement === button) button.nextElementSibling?.focus({ preventScroll: true });
      button.remove();
    }
    if (first) listEl.scrollTop += first.getBoundingClientRect().top - top;
  });
  $("#dw-later")?.addEventListener("click", (event) => {
    const previous = dw.hi;
    dw.hi = Math.min(total, dw.hi + 150);
    const button = event.currentTarget;
    const last = button.previousElementSibling;
    button.insertAdjacentHTML("beforebegin", extraRows(previous, dw.hi));
    if (dw.hi < total) button.textContent = `${total - dw.hi} later…`;
    else {
      if (document.activeElement === button) last?.nextElementSibling?.focus({ preventScroll: true });
      button.remove();
    }
  });
}

const sheet = $("#sheet"),
  backdrop = $("#sheet-backdrop");
const openSheet = () => {
  closeDrawer(false);
  dialogFocus = document.activeElement;
  syncSheet();
  sheet.classList.add("open");
  backdrop.classList.add("open");
  sheet.inert = false;
  sheet.setAttribute("aria-hidden", "false");
  R.inert = true;
  $("#r-settings").setAttribute("aria-expanded", "true");
  (sheet.querySelector("button.on") || sheet.querySelector("button"))?.focus({ preventScroll: true });
};
const closeSheet = (restoreFocus = true) => {
  const wasOpen = sheet.classList.contains("open");
  sheet.classList.remove("open");
  backdrop.classList.remove("open");
  sheet.inert = true;
  sheet.setAttribute("aria-hidden", "true");
  R.inert = false;
  $("#r-settings").setAttribute("aria-expanded", "false");
  if (wasOpen && restoreFocus) dialogFocus?.focus({ preventScroll: true });
  if (wasOpen) dialogFocus = null;
};
$("#r-settings").onclick = openSheet;
backdrop.onclick = closeSheet;

// seven taps on the build id toggles the scroll trace, useful when a jump only shows up on
// one device and there is no console to read
let buildTaps = 0;
const buildLabel = $("#set-build");
if (buildLabel) {
  buildLabel.textContent = typeof __BUILD_SHA__ === "string" ? __BUILD_SHA__ : "dev";
  buildLabel.onclick = () => {
    if (++buildTaps < 7) return;
    buildTaps = 0;
    try {
      if (localStorage.getItem("vellum:debug") === "1") localStorage.removeItem("vellum:debug");
      else localStorage.setItem("vellum:debug", "1");
    } catch {}
    location.reload();
  };
}

// fullscreen is unavailable in some embedded contexts (iPhone Safari); hide the button there
const fullscreenBtn = $("#r-fullscreen");
if (fullscreenBtn && document.fullscreenEnabled) {
    fullscreenBtn.hidden = false;
    fullscreenBtn.onclick = async () => {
        try {
            if (document.fullscreenElement) await document.exitFullscreen?.();
            else await document.documentElement.requestFullscreen?.();
        } catch {}
    };
}

const syncSheet = () => {
  $$("#set-theme .swatch").forEach((b) =>
    b.classList.toggle("on", b.dataset.theme === settings.theme),
  );
  $$("#set-font button").forEach((b) =>
    b.classList.toggle("on", b.dataset.font === settings.font),
  );
  $$("#set-lh button").forEach((b) =>
    b.classList.toggle("on", Number(b.dataset.lh) === settings.lh),
  );
  $$("#set-width button").forEach((b) =>
    b.classList.toggle("on", b.dataset.width === settings.width),
  );
};
$("#set-theme").onclick = (e) => {
  const b = e.target.closest("[data-theme]");
  if (!b) return;
  settings.theme = b.dataset.theme;
  commit();
};
$("#set-font").onclick = (e) => {
  const b = e.target.closest("[data-font]");
  if (!b) return;
  settings.font = b.dataset.font;
  commit();
};
$("#set-lh").onclick = (e) => {
  const b = e.target.closest("[data-lh]");
  if (!b) return;
  settings.lh = Number(b.dataset.lh);
  commit();
};
$("#set-width").onclick = (e) => {
  const b = e.target.closest("[data-width]");
  if (!b) return;
  settings.width = b.dataset.width;
  commit();
};
$("#set-size").onclick = (e) => {
  const b = e.target.closest("[data-size]");
  if (!b) return;
  if (b.dataset.size === "reset") settings.size = SET_DEFAULT.size;
  else
    settings.size = Math.max(
      14,
      Math.min(28, settings.size + (b.dataset.size === "+" ? 1 : -1)),
    );
  commit();
};
const commit = () => {
  saveSettings(settings);
  applySettings();
  rebuildOffsets(); // size and spacing changes reflow every block
  syncSheet();
  updateProgress();
};
