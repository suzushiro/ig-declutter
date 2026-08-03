/* IG Declutter — service worker
 * コンテンツスクリプトからURLを受け取り、downloads API で保存する。
 * downloads API はページのCORSを経由しないので、CDN の画像・動画をそのまま渡せる。 */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'igd-download') return;

  (async () => {
    let ok = 0;
    const failed = [];

    for (const item of msg.items) {
      try {
        await chrome.downloads.download({
          url: item.url,
          filename: item.filename,
          conflictAction: 'uniquify',
          saveAs: false,
        });
        ok++;
      } catch (err) {
        console.error('[IG Declutter] download failed', item.filename, err);
        failed.push(item.filename);
      }
      // 動画は重いので少し長めに間を空ける
      await new Promise((r) => setTimeout(r, item.isVideo ? 400 : 140));
    }

    sendResponse({ ok, total: msg.items.length, failed });
  })();

  return true; // 非同期応答
});
