// Popup tối thiểu: đọc trạng thái gần nhất mà background/content script
// đã ghi vào chrome.storage.local (khóa museBridgeStatus) và hiện lên.
'use strict';

function yn(v, yesTxt, noTxt) {
  if (v === true) return '<span class="ok">✔ ' + yesTxt + '</span>';
  if (v === false) return '<span class="no">✘ ' + noTxt + '</span>';
  return '<span class="muted">Chưa rõ</span>';
}

document.addEventListener('DOMContentLoaded', function () {
  chrome.storage.local.get(['museBridgeStatus'], function (r) {
    var s = (r && r.museBridgeStatus) || {};
    document.getElementById('stServer').innerHTML =
      'Server demo (localhost:4893): ' + yn(s.connected, 'Đã kết nối', 'Chưa kết nối — hãy chạy node server.js');
    document.getElementById('stTab').innerHTML =
      'Tab Muse.ai: ' + (s.museTabOpen ? '<span class="ok">✔ Đang mở</span>' : '<span class="muted">Chưa thấy — hãy mở 1 tab muse.ai</span>') +
      (s.loggedIn === true ? ' · <span class="ok">đã đăng nhập</span>' : (s.loggedIn === false ? ' · <span class="no">CHƯA đăng nhập</span>' : ''));
    document.getElementById('stBusy').textContent = s.busy ? 'Đang xử lý 1 job chat…' : '';
    document.getElementById('stNote').textContent = (s.note || '') + (s.at ? ' (cập nhật: ' + new Date(s.at).toLocaleTimeString('vi-VN') + ')' : '');
  });
});
