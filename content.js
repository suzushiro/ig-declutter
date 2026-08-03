/* IG Declutter — content script (v0.3)
 *
 * 方針:
 *   Instagram のクラス名はビルドごとに変わるハッシュなので一切あてにしない。
 *   href / aria-label / 要素の親子関係だけを手がかりに要素を特定し、
 *   data-igd-* 属性を付けて CSS 側に渡す。壊れたらここの関数だけ直せばいい。
 *
 *   画像URLは media.js の fetchMedia()（API・原寸）を第一手段とし、
 *   失敗したときだけ DOM 走査（縮小版しか取れない）に落とす。
 */

const DEFAULTS = {
  'hide-sidebar': true,
  'hide-stories': false,
  'hide-suggested': true,
  'hide-reels': false,
  wide: true,
  viewer: true,
  grid: true,
  videos: true,
  naming: 'shortcode', // 'shortcode' | 'date'
  feedWidth: 680,
};

const SEL = {
  // UI言語が日本語/英語どちらでも拾えるように併記
  next: ['次へ', 'Next'],
  prev: ['戻る', '前へ', 'Go back', 'Previous'],
  suggested: ['おすすめ', 'Suggested for you', 'あなたへのおすすめ'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cfg = { ...DEFAULTS };

/* ---------- 設定の反映 ---------- */

function applySettings(next) {
  cfg = next;
  const root = document.documentElement;
  root.classList.toggle('igd-hide-sidebar', !!cfg['hide-sidebar']);
  root.classList.toggle('igd-hide-stories', !!cfg['hide-stories']);
  root.classList.toggle('igd-hide-suggested', !!cfg['hide-suggested']);
  root.classList.toggle('igd-hide-reels', !!cfg['hide-reels']);
  root.classList.toggle('igd-wide', !!cfg.wide);
  root.style.setProperty('--igd-feed-width', `${cfg.feedWidth || 680}px`);
}

chrome.storage.sync.get(DEFAULTS, applySettings);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') chrome.storage.sync.get(DEFAULTS, applySettings);
});

/* ---------- 要素のタグ付け ---------- */

// el から上へ登り、「article を含む親」の直前まで来たら、そこが本文カラムの兄弟＝サイドバー等
function climbToColumn(el) {
  let cur = el;
  while (cur.parentElement && cur.parentElement !== document.body) {
    if (cur.parentElement.querySelector('article')) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function tagSidebar() {
  if (document.querySelector('[data-igd-sidebar]')) return;
  const link = document.querySelector(
    'main a[href^="/explore/people"], main a[href*="/accounts/activity"]'
  );
  if (!link) return;
  const col = climbToColumn(link);
  if (col && !col.querySelector('article')) col.dataset.igdSidebar = '1';
}

function tagStories() {
  if (document.querySelector('[data-igd-stories]')) return;
  const links = document.querySelectorAll('main a[href^="/stories/"]');
  if (links.length < 2) return;
  const col = climbToColumn(links[0]);
  if (col && !col.querySelector('article')) col.dataset.igdStories = '1';
}

function tagNav() {
  const map = { explore: 'a[href="/explore/"]', reels: 'a[href^="/reels"]' };
  for (const [name, sel] of Object.entries(map)) {
    document.querySelectorAll(`nav ${sel}, [role="navigation"] ${sel}`).forEach((a) => {
      const item = a.closest('div[class]') || a;
      item.dataset.igdNav = name;
    });
  }
}

function tagSuggested(article) {
  const head = article.querySelector('header');
  if (!head) return;
  const text = head.innerText || '';
  if (SEL.suggested.some((t) => text.includes(t))) article.dataset.igdSuggested = '1';
}

/* ---------- DOM フォールバック（縮小版しか取れない） ---------- */

function bestFromSrcset(img) {
  const ss = img.getAttribute('srcset');
  let best = img.currentSrc || img.src || null;
  let bestW = -1;
  if (ss) {
    for (const part of ss.split(',')) {
      const [url, w] = part.trim().split(/\s+/);
      const width = parseInt(w, 10) || 0;
      if (url && width > bestW) {
        best = url;
        bestW = width;
      }
    }
  }
  return best ? { url: best, width: bestW > 0 ? bestW : 0 } : null;
}

function arrow(article, labels) {
  for (const label of labels) {
    const el = article.querySelector(`[aria-label="${label}"]`);
    if (el) return el.closest('button') || el;
  }
  return null;
}

function pathKey(url) {
  try {
    return new URL(url).pathname;
  } catch (_) {
    return url;
  }
}

function visibleMedia(article) {
  const out = [];
  article.querySelectorAll('img').forEach((img) => {
    if (img.closest('header') || img.closest('.igd-viewer')) return;
    const rect = img.getBoundingClientRect();
    if (rect.width < 200 && img.naturalWidth < 200) return;
    const found = bestFromSrcset(img);
    if (found && /^https?:/.test(found.url)) out.push(found);
  });
  return out;
}

/**
 * カルーセルを先頭まで巻き戻してから順に送り、全スライドを順番どおりに集める。
 * 同一パスの候補が複数出たら「大きいほうで置き換える」。
 * （v0.2 は先勝ちだったので、低解像度プレビューが先に出ると縮小版が残っていた）
 */
async function walkCarousel(article, onProgress) {
  const byKey = new Map(); // pathname -> {url,width}
  const order = [];

  const grab = () => {
    let changed = false;
    for (const m of visibleMedia(article)) {
      const key = pathKey(m.url);
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, m);
        order.push(key);
        changed = true;
      } else if (m.width > prev.width) {
        byKey.set(key, m); // 大きいほうを採用
        changed = true;
      }
    }
    if (changed && onProgress) onProgress(order.map((k) => byKey.get(k)));
  };

  // 先頭まで巻き戻す（収集はしない。順序を確定させてから前送りで拾う）
  let guard = 0;
  while (guard++ < 25) {
    const back = arrow(article, SEL.prev);
    if (!back) break;
    back.click();
    await sleep(380);
  }

  grab();

  guard = 0;
  while (guard++ < 25) {
    const fwd = arrow(article, SEL.next);
    if (!fwd) break;
    fwd.click();
    await sleep(420);
    grab();
  }

  return order.map((k) => ({ ...byKey.get(k), isVideo: false, poster: null }));
}

/* ---------- 投稿の同定 ---------- */

function shortcodeFrom(href) {
  const m = (href || '').match(/\/(?:p|reel|tv)\/([^/?#]+)/);
  return m ? m[1] : null;
}

function postMeta(article) {
  let shortcode = shortcodeFrom(location.pathname);
  if (!shortcode && article) {
    const link = article.querySelector('a[href*="/p/"], a[href*="/reel/"]');
    shortcode = shortcodeFrom(link && link.getAttribute('href'));
  }

  let user = null;
  const header = article && article.querySelector('header');
  const userLink = header && header.querySelector('a[href^="/"]');
  if (userLink) {
    user = userLink.getAttribute('href').replace(/^\/|\/$/g, '').split('/')[0] || null;
  }

  return { shortcode: shortcode || 'post', user: user || 'unknown' };
}

/**
 * 投稿のメディア一覧を取る。API（原寸）を優先し、駄目なら DOM 走査に落とす。
 * 返り値: {items:[{url,width,height,isVideo,poster}], user, takenAt, source:'api'|'dom'}
 */
async function collectPost({ article, shortcode, user }, onProgress) {
  const api = await fetchMedia(shortcode);
  if (api) {
    if (onProgress) onProgress(api.items);
    return {
      items: api.items,
      user: api.user || user || 'unknown',
      takenAt: api.takenAt,
      source: 'api',
    };
  }

  if (!article) return { items: [], user: user || 'unknown', takenAt: null, source: 'dom' };

  const items = await walkCarousel(article, onProgress);
  return { items, user: user || 'unknown', takenAt: null, source: 'dom' };
}

/* ---------- ファイル名 ---------- */

function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}`
  );
}

function buildItems(post, shortcode, only = null) {
  const { items, user, takenAt } = post;
  const base =
    cfg.naming === 'date' && takenAt ? `${user}_${stamp(takenAt)}` : `${user}_${shortcode}`;
  const pad = items.length > 9 ? 2 : 1;

  return items
    .map((m, i) => {
      const guess = pathKey(m.url).match(/\.(jpe?g|png|webp|heic|mp4)$/i);
      const ext = guess ? guess[1] : m.isVideo ? 'mp4' : 'jpg';
      return {
        url: m.url,
        isVideo: m.isVideo,
        filename: `instagram/${user}/${base}_${String(i + 1).padStart(pad, '0')}.${ext}`,
      };
    })
    .filter((m, i) => (only === null || i === only) && (cfg.videos || !m.isVideo));
}

async function download(items) {
  if (!items.length) return 0;
  const res = await chrome.runtime.sendMessage({ type: 'igd-download', items });
  return res && typeof res.ok === 'number' ? res.ok : items.length;
}

/* ---------- 保存ボタン ---------- */

async function onSave(article, button) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '取得中…';

  try {
    const meta = postMeta(article);
    const post = await collectPost({ article, shortcode: meta.shortcode, user: meta.user });
    if (!post.items.length) {
      button.textContent = '画像なし';
      return;
    }

    const items = buildItems(post, meta.shortcode);
    const ok = await download(items);
    const px = post.items[0].width ? `${post.items[0].width}px` : '';
    const tag = post.source === 'api' ? px : `${px} 縮小版`;
    button.textContent = `${ok}枚保存 ${tag}`.trim();
  } catch (err) {
    console.error('[IG Declutter]', err);
    button.textContent = '失敗（コンソール参照）';
  } finally {
    setTimeout(() => {
      button.textContent = original;
      button.disabled = false;
    }, 3000);
  }
}

function injectButton(article) {
  if (article.dataset.igdReady) return;
  article.dataset.igdReady = '1';

  const header = article.querySelector('header');
  if (!header) return;

  const btn = document.createElement('button');
  btn.className = 'igd-save';
  btn.type = 'button';
  btn.textContent = '画像を保存';
  btn.title = 'この投稿のメディアを原寸でまとめてダウンロードする';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onSave(article, btn);
  });

  header.appendChild(btn);
}

/* ---------- 原寸ビューア ---------- */

const viewer = {
  el: null,
  img: null,
  video: null,
  stage: null,
  counter: null,
  status: null,
  post: null,
  shortcode: null,
  index: 0,
  zoom: false,
  lastFocus: null,
};

function buildViewer() {
  if (viewer.el) return;

  const el = document.createElement('div');
  el.className = 'igd-viewer';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '原寸ビューア');
  el.tabIndex = -1;
  el.innerHTML = `
    <div class="igd-stage">
      <img alt="" />
      <video controls playsinline hidden></video>
    </div>
    <div class="igd-bar">
      <button type="button" data-act="prev" aria-label="前の画像">‹</button>
      <span class="igd-counter">1 / 1</span>
      <button type="button" data-act="next" aria-label="次の画像">›</button>
      <span class="igd-status"></span>
      <span class="igd-spacer"></span>
      <button type="button" data-act="save">この1枚を保存</button>
      <button type="button" data-act="saveall">全部保存</button>
      <button type="button" data-act="close" aria-label="閉じる">✕</button>
    </div>`;

  viewer.el = el;
  viewer.stage = el.querySelector('.igd-stage');
  viewer.img = el.querySelector('img');
  viewer.video = el.querySelector('video');
  viewer.counter = el.querySelector('.igd-counter');
  viewer.status = el.querySelector('.igd-status');

  el.addEventListener('click', (e) => {
    const hit = e.target.closest('[data-act]');
    if (hit) {
      e.stopPropagation();
      viewerAction(hit.dataset.act, hit);
    } else if (e.target === viewer.img) {
      e.stopPropagation();
      toggleZoom(); // 画像クリックで 画面に収める ↔ 1:1
    } else if (e.target === el || e.target === viewer.stage) {
      closeViewer();
    }
  });

  // 原寸表示中はドラッグでパンできる
  let dragging = false;
  let sx = 0;
  let sy = 0;
  let sl = 0;
  let st = 0;
  viewer.stage.addEventListener('mousedown', (e) => {
    if (!viewer.zoom) return;
    dragging = true;
    sx = e.clientX;
    sy = e.clientY;
    sl = viewer.stage.scrollLeft;
    st = viewer.stage.scrollTop;
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    viewer.stage.scrollLeft = sl - (e.clientX - sx);
    viewer.stage.scrollTop = st - (e.clientY - sy);
  });
  window.addEventListener('mouseup', () => {
    dragging = false;
  });

  document.body.appendChild(el);
}

function viewerAction(act, btn) {
  if (act === 'close') closeViewer();
  else if (act === 'prev') step(-1);
  else if (act === 'next') step(1);
  else if (act === 'save') saveFromViewer(false, btn);
  else if (act === 'saveall') saveFromViewer(true, btn);
}

function render() {
  const items = viewer.post?.items || [];
  const m = items[viewer.index];
  if (!m) return;

  if (m.isVideo) {
    viewer.img.hidden = true;
    viewer.img.removeAttribute('src');
    viewer.video.hidden = false;
    viewer.video.src = m.url;
    if (m.poster) viewer.video.poster = m.poster;
  } else {
    viewer.video.hidden = true;
    viewer.video.pause?.();
    viewer.video.removeAttribute('src');
    viewer.img.hidden = false;
    viewer.img.src = m.url;
  }

  viewer.counter.textContent = `${viewer.index + 1} / ${items.length}`;
  paintStatus();
}

/** 解像度と、いま等倍で見ているかどうかを出す */
function paintStatus() {
  const m = viewer.post?.items[viewer.index];
  if (!m) return;
  const dim = m.width && m.height ? `${m.width}×${m.height}` : '';
  const warn = viewer.post.source === 'dom' ? ' 縮小版' : '';
  const zoom = viewer.zoom ? ' · 等倍' : '';
  viewer.status.textContent = `${dim}${warn}${zoom}`;
}

function step(d) {
  const n = viewer.post?.items.length || 0;
  if (!n) return;
  viewer.index = (viewer.index + d + n) % n;
  setZoom(false);
  render();
}

function setZoom(on) {
  viewer.zoom = on;
  viewer.el.classList.toggle('igd-zoomed', on);
  if (!on) {
    viewer.stage.scrollTop = 0;
    viewer.stage.scrollLeft = 0;
  }
  paintStatus();
}

function toggleZoom() {
  setZoom(!viewer.zoom);
}

async function saveFromViewer(all, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '…';
  try {
    const items = buildItems(viewer.post, viewer.shortcode, all ? null : viewer.index);
    const ok = await download(items);
    btn.textContent = `${ok}枚`;
  } catch (err) {
    console.error('[IG Declutter]', err);
    btn.textContent = '失敗';
  } finally {
    setTimeout(() => {
      btn.textContent = label;
      btn.disabled = false;
    }, 1800);
  }
}

function onKey(e) {
  if (!viewer.el || !viewer.el.classList.contains('igd-open')) return;
  if (e.target === viewer.video) return; // 動画の操作は素通し
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'z' || e.key === 'Z') toggleZoom();
  else if (e.key === 's' || e.key === 'S')
    saveFromViewer(false, viewer.el.querySelector('[data-act="save"]'));
  else return;
  e.preventDefault();
  e.stopPropagation();
}

/**
 * ビューアを開く。
 * previewUrl があれば（フィードの縮小版）即座に出し、API の原寸が来たら差し替える。
 */
async function openViewer({ article, shortcode, user, previewUrl }) {
  buildViewer();
  viewer.shortcode = shortcode;
  viewer.lastFocus = document.activeElement;
  viewer.index = 0;

  viewer.post = previewUrl
    ? {
        items: [{ url: previewUrl, width: 0, height: 0, isVideo: false, poster: null }],
        user: user || 'unknown',
        takenAt: null,
        source: 'dom',
      }
    : { items: [], user: user || 'unknown', takenAt: null, source: 'dom' };

  setZoom(false);
  render();
  viewer.el.classList.add('igd-open');
  document.documentElement.classList.add('igd-modal');
  viewer.el.focus();
  viewer.status.textContent = '原寸を取得中…';

  const token = ++openViewer.token;
  try {
    const post = await collectPost({ article, shortcode, user });
    if (token !== openViewer.token || !viewer.el.classList.contains('igd-open')) return;
    if (post.items.length) {
      // クリックした画像と同じものが何枚目かを探して、そこに合わせる
      let at = 0;
      if (previewUrl) {
        const key = pathKey(previewUrl);
        const found = post.items.findIndex((m) => pathKey(m.url) === key);
        if (found >= 0) at = found;
      }
      viewer.post = post;
      viewer.index = at;
      render();
    } else {
      viewer.status.textContent = '取得できず';
    }
  } catch (err) {
    console.error('[IG Declutter]', err);
    viewer.status.textContent = '取得失敗';
  }
}
openViewer.token = 0;

function closeViewer() {
  if (!viewer.el) return;
  openViewer.token++;
  viewer.el.classList.remove('igd-open');
  document.documentElement.classList.remove('igd-modal');
  viewer.img.removeAttribute('src');
  viewer.video.pause?.();
  viewer.video.removeAttribute('src');
  if (viewer.lastFocus && viewer.lastFocus.focus) viewer.lastFocus.focus();
}

// IGは画像の上に透明なdivを重ねてくるので、クリック座標から実際のimgを引く
function imageAtPoint(x, y) {
  return document
    .elementsFromPoint(x, y)
    .find(
      (el) =>
        el.tagName === 'IMG' &&
        !el.closest('header') &&
        !el.closest('.igd-viewer') &&
        el.getBoundingClientRect().width >= 200
    );
}

function onDocClick(e) {
  if (!cfg.viewer) return;
  if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest('.igd-viewer')) return;

  const article = e.target.closest('article');

  // --- プロフィール／保存済み等のグリッド ---
  if (!article && cfg.grid) {
    const link = e.target.closest('a[href*="/p/"], a[href*="/reel/"]');
    if (link && link.closest('main')) {
      const sc = shortcodeFrom(link.getAttribute('href'));
      if (sc) {
        const user =
          location.pathname.replace(/^\/|\/$/g, '').split('/')[0] || 'unknown';
        e.preventDefault();
        e.stopPropagation();
        openViewer({ article: null, shortcode: sc, user });
        return;
      }
    }
    return;
  }

  if (!article) return;
  if (e.target.closest('button, .igd-save')) return;

  const img = imageAtPoint(e.clientX, e.clientY);
  if (!img || !article.contains(img)) return;

  const found = bestFromSrcset(img);
  const meta = postMeta(article);
  if (meta.shortcode === 'post' && !found) return;

  e.preventDefault();
  e.stopPropagation();
  openViewer({
    article,
    shortcode: meta.shortcode,
    user: meta.user,
    previewUrl: found ? found.url : null,
  });
}

/* ---------- 監視 ---------- */

function scan() {
  tagSidebar();
  tagStories();
  tagNav();
  document.querySelectorAll('article').forEach((a) => {
    tagSuggested(a);
    injectButton(a);
  });
}

function start() {
  scan();
  document.addEventListener('click', onDocClick, true);
  window.addEventListener('keydown', onKey, true);

  let queued = false;
  const obs = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      scan();
    });
  });
  obs.observe(document.body, { childList: true, subtree: true });

  // SPA遷移でDOMごと差し替わるので、URL変化も拾う
  let last = location.href;
  setInterval(() => {
    if (location.href !== last) {
      last = location.href;
      closeViewer();
      scan();
    }
  }, 800);
}

if (document.body) start();
else document.addEventListener('DOMContentLoaded', start, { once: true });
