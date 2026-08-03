/* IG Declutter — media.js (v0.3)
 *
 * 原寸取得。DOM の srcset は表示用に縮小された候補しか載っていないので、
 * Instagram 自身の media info API をログイン済みセッションで叩いて
 * image_versions2 / video_versions から最大解像度を取る。
 * （insta-ray 側の instaloader が display_url を取っているのと同じデータ源）
 *
 * 追加のリクエストは「保存/ビューアを開いた投稿1件につき1回」。
 * 通常の閲覧と同程度の頻度に収まるよう、結果はメモリにキャッシュする。
 */

const SHORTCODE_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** shortcode は media_id を base64（IG独自アルファベット）したもの。ローカルで逆算できる */
function shortcodeToMediaId(shortcode) {
  if (!shortcode) return null;
  let id = 0n;
  for (const ch of shortcode) {
    const v = SHORTCODE_ALPHABET.indexOf(ch);
    if (v < 0) return null;
    id = id * 64n + BigInt(v);
  }
  return id.toString();
}

/** App ID はページ内の設定から拾う。取れなければ広く使われている既定値 */
let cachedAppId = null;
function getAppId() {
  if (cachedAppId) return cachedAppId;
  const html = document.documentElement.innerHTML;
  const m =
    html.match(/"X-IG-App-ID"\s*:\s*"(\d+)"/) ||
    html.match(/"APP_ID"\s*:\s*"(\d+)"/) ||
    html.match(/appId["']?\s*[:=]\s*["'](\d{10,})["']/);
  cachedAppId = m ? m[1] : '936619743392459';
  return cachedAppId;
}

function bestCandidate(list) {
  if (!Array.isArray(list) || !list.length) return null;
  return list.reduce((a, b) => ((b.width || 0) > (a.width || 0) ? b : a));
}

/* API が実際に返した候補を全部コンソールに出す。
   「思ったより小さい」ときに、こちらの選び方の問題なのか
   API がその解像度しか持っていないのかを切り分けるため。 */
function logCandidates(shortcode, nodes) {
  try {
    const rows = [];
    nodes.forEach((node, i) => {
      (node.image_versions2?.candidates || []).forEach((c) =>
        rows.push({ 枚目: i + 1, 種別: 'image', 幅: c.width, 高さ: c.height })
      );
      (node.video_versions || []).forEach((c) =>
        rows.push({ 枚目: i + 1, 種別: 'video', 幅: c.width, 高さ: c.height })
      );
    });
    console.groupCollapsed(`[IG Declutter] ${shortcode} の候補 ${rows.length}件`);
    console.table(rows);
    console.groupEnd();
  } catch (_) {
    /* 診断用なので失敗しても無視 */
  }
}

/** API の1メディア（単体 or カルーセルの1枚）を正規化する */
function normalizeItem(node) {
  const isVideo = node.media_type === 2 || !!node.video_versions;
  const still = bestCandidate(node.image_versions2?.candidates);
  const movie = isVideo ? bestCandidate(node.video_versions) : null;
  const pick = movie || still;
  if (!pick?.url) return null;
  return {
    url: pick.url,
    width: pick.width || 0,
    height: pick.height || 0,
    isVideo,
    // 動画でも静止画URL（サムネ）を持っておく。ビューア表示用
    poster: still?.url || null,
  };
}

const apiCache = new Map(); // shortcode -> {items, takenAt, user}

/**
 * shortcode から全メディアを原寸で取得する。
 * 失敗したら null を返す（呼び出し側は DOM 走査にフォールバックする）
 */
async function fetchMedia(shortcode) {
  if (!shortcode) return null;
  if (apiCache.has(shortcode)) return apiCache.get(shortcode);

  const mediaId = shortcodeToMediaId(shortcode);
  if (!mediaId) return null;

  let res;
  try {
    res = await fetch(`https://www.instagram.com/api/v1/media/${mediaId}/info/`, {
      credentials: 'include',
      headers: {
        'X-IG-App-ID': getAppId(),
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
  } catch (err) {
    console.warn('[IG Declutter] media API 通信失敗', err);
    return null;
  }

  if (!res.ok) {
    console.warn('[IG Declutter] media API', res.status, shortcode);
    return null; // 429 等はここで諦める。連打しない
  }

  let json;
  try {
    json = await res.json();
  } catch (err) {
    return null;
  }

  const post = json?.items?.[0];
  if (!post) return null;

  const nodes = Array.isArray(post.carousel_media) ? post.carousel_media : [post];
  logCandidates(shortcode, nodes);
  const items = nodes.map(normalizeItem).filter(Boolean);
  if (!items.length) return null;

  const result = {
    items,
    takenAt: post.taken_at ? post.taken_at * 1000 : null,
    user: post.user?.username || post.owner?.username || null,
  };
  apiCache.set(shortcode, result);
  return result;
}
