// ============================================================
//  Muse Bridge — background service worker
//  Vai trò:
//   1) CẦU NỐI MẠNG: content script trên tab muse.ai KHÔNG gọi thẳng
//      http://localhost:4893 được một cách tin cậy (khác origin + chính
//      sách Private Network Access của Chrome). Mọi request tới server
//      demo đều đi qua đây: service worker có host_permissions nên gọi
//      được localhost:4893 không bị CORS/PNA chặn.
//   2) HUY HIỆU (badge): hiện trạng thái kết nối trên icon extension —
//      "ON" xanh lá = đang nối được server demo; "OFF" đỏ = mất nối;
//      "…" xám = chưa rõ.
//   3) Lưu trạng thái gần nhất vào chrome.storage.local cho popup đọc.
// ============================================================
'use strict';

var SERVER = 'http://localhost:4893';

function setBadge(text, color) {
  try {
    chrome.action.setBadgeText({ text: text || '' });
    if (color) chrome.action.setBadgeBackgroundColor({ color: color });
  } catch (e) { /* action API chưa sẵn sàng — bỏ qua */ }
}

function noteStatus(patch) {
  try {
    chrome.storage.local.get(['museBridgeStatus'], function (r) {
      var s = (r && r.museBridgeStatus) || {};
      Object.keys(patch || {}).forEach(function (k) { s[k] = patch[k]; });
      s.at = new Date().toISOString();
      chrome.storage.local.set({ museBridgeStatus: s });
    });
  } catch (e) { /* storage chưa sẵn sàng — bỏ qua */ }
}

setBadge('…', '#5b6675');
noteStatus({ connected: null, note: 'Extension vừa khởi động.' });

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || typeof msg !== 'object') return;

  // ---- Cầu nối mạng cho content script ----
  if (msg.type === 'muse-bridge-fetch') {
    var url = SERVER + String(msg.path || '');
    var opts = { method: msg.method || 'GET', headers: {} };
    if (msg.body !== undefined && msg.body !== null) {
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(msg.body);
    }
    fetch(url, opts).then(function (res) {
      return res.text().then(function (txt) {
        var data = null;
        try { data = JSON.parse(txt); } catch (e) { data = null; }
        if (data && data.ok !== undefined) {
          sendResponse({ ok: true, data: data });
        } else {
          sendResponse({ ok: false, error: 'Server demo trả HTTP ' + res.status + (txt ? ': ' + txt.slice(0, 160) : '') });
        }
        noteStatus({ connected: true, note: 'Đã nối được server demo (' + new Date().toLocaleTimeString('vi-VN') + ').' });
        setBadge('ON', '#1e9e62');
      });
    }).catch(function (e) {
      sendResponse({ ok: false, error: 'Không gọi được server demo ở ' + SERVER + ' — server demo chưa chạy? (' + ((e && e.message) || e) + ')' });
      noteStatus({ connected: false, note: 'Không nối được server demo — hãy chạy demo (node server.js) trước.' });
      setBadge('OFF', '#d92d20');
    });
    return true; // trả lời bất đồng bộ
  }

  // ---- Content script báo trạng thái tab muse.ai ----
  if (msg.type === 'muse-bridge-tab-status') {
    noteStatus({
      museTabOpen: msg.museTabOpen === true,
      loggedIn: (msg.loggedIn === undefined || msg.loggedIn === null) ? null : (msg.loggedIn === true),
      busy: msg.busy === true
    });
    if (msg.busy) setBadge('RUN', '#2673dd');
    return;
  }
});
