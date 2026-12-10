// ============================================================
//  Muse Bridge — content script (chạy TRÊN tab muse.ai)
//  Việc của file này:
//   - Mỗi ~5 giây: gửi heartbeat về server demo (tab muse.ai đang mở,
//     có vẻ đã đăng nhập hay chưa).
//   - Mỗi ~3 giây: hỏi server demo có job nào đang chờ không (/next).
//     Có job -> gõ prompt vào khung chat muse.ai -> bấm Gửi -> chờ
//     Muse trả lời XONG (text ngừng thay đổi ổn định >= 3 giây và nút
//     Stop biến mất) -> trích text câu trả lời -> gửi về server demo.
//
//  ⚠ LƯU Ý QUAN TRỌNG VỀ SELECTOR: DOM của muse.ai KHÔNG kiểm chứng
//  được trong môi trường phát triển demo này, nên mọi bước tìm phần tử
//  đều thử NHIỀU selector ứng viên theo thứ tự ưu tiên (phòng thủ nhiều
//  lớp). Nếu một bước thất bại, job bị trả lỗi kèm MÃ CHẨN ĐOÁN rõ ràng
//  (NO_COMPOSER, NO_SEND_BUTTON, NO_RESPONSE, TIMEOUT_RESPONSE,
//  EMPTY_RESPONSE, NOT_LOGGED_IN...) + mô tả ngắn những gì đã thử —
//  hãy gửi mã đó lại cho người bảo trì demo để hiệu chỉnh selector.
//  Đây là bản đầu theo phỏng đoán tốt nhất; có thể cần hiệu chỉnh sau
//  lần chạy thật đầu tiên trên muse.ai.
// ============================================================
(function () {
  'use strict';

  var HEARTBEAT_MS = 5000;
  var POLL_MS = 3000;
  var RESPONSE_TIMEOUT_MS = 150000;  // tối đa chờ Muse trả lời 1 job
  var NO_RESPONSE_MS = 30000;        // sau 30s chưa thấy câu trả lời mới nào -> NO_RESPONSE
  var STABLE_MS = 3000;              // text đứng yên >= 3 giây = trả lời xong

  var busy = false;       // đang xử lý 1 job (chỉ chạy 1 job tại 1 thời điểm)
  var lastDiag = '';      // chẩn đoán gần nhất, đính kèm khi báo trạng thái

  // ------------------------- Cầu nối mạng qua background -------------------------
  function bridgeFetch(path, method, body) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage(
          { type: 'muse-bridge-fetch', path: path, method: method || 'GET', body: (body === undefined ? null : body) },
          function (resp) {
            if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
            if (!resp || !resp.ok) { reject(new Error((resp && resp.error) || 'Cầu nối mạng lỗi không rõ')); return; }
            resolve(resp.data);
          }
        );
      } catch (e) { reject(e); }
    });
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function bridgeError(code, detail) {
    var e = new Error(code + (detail ? ': ' + detail : ''));
    e.code = code;
    return e;
  }

  function isVisible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    var st = window.getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden';
  }

  function firstVisible(selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var els;
      try { els = document.querySelectorAll(selectors[i]); } catch (e) { continue; }
      for (var j = 0; j < els.length; j++) {
        if (isVisible(els[j])) return els[j];
      }
    }
    return null;
  }

  function allVisible(selectors) {
    var out = [], seen = [];
    selectors.forEach(function (sel) {
      var els;
      try { els = document.querySelectorAll(sel); } catch (e) { return; }
      Array.prototype.forEach.call(els, function (el) {
        if (seen.indexOf(el) === -1 && isVisible(el)) { seen.push(el); out.push(el); }
      });
    });
    return out;
  }

  // ------------------------- Tìm ô nhập chat (composer) -------------------------
  // Muse.ai thường dùng ô contenteditable (ProseMirror/Lexical) hoặc
  // textarea. Thử lần lượt từ đặc hiệu tới tổng quát.
  var COMPOSER_SELECTORS = [
    'div[contenteditable="true"][data-testid*="composer" i]',
    '[contenteditable="true"][role="textbox"]',
    'div.ProseMirror[contenteditable="true"]',
    'div[contenteditable="true"][class*="composer" i]',
    'textarea[data-testid*="composer" i]',
    'textarea[placeholder*="chat" i]',
    'textarea[placeholder*="message" i]',
    'textarea[placeholder*="Chat" i]',
    'textarea[placeholder*="Message" i]',
    'textarea[placeholder*="Muse" i]',
    'div[contenteditable="true"]',
    'textarea',
    '[role="textbox"]'
  ];

  function findComposer() {
    return firstVisible(COMPOSER_SELECTORS);
  }

  // Trang có vẻ là trang đăng nhập (chưa đăng nhập muse.ai)?
  function looksLikeLogin() {
    if (/\/login|\/auth|accounts\./i.test(location.href)) return true;
    if (findComposer()) return false;
    var btn = firstVisible([
      'a[href*="/login"]', 'button[data-testid*="login" i]',
      'a[href*="login" i]'
    ]);
    return !!btn;
  }

  // ----------------- Nhận diện ĐÃ ĐĂNG NHẬP (cho heartbeat) -----------------
  // Phòng thủ NHIỀU LỚP — kết hợp các dấu hiệu độc lập, xét theo thứ tự:
  //   1) URL thuộc trang đăng nhập/auth -> false (đang đứng ở trang login).
  //   2) Có ô nhập chat (composer) đang hiển thị -> true (muse.ai chỉ mở
  //      khung chat cho tài khoản đã đăng nhập).
  //   3) Có menu avatar / tài khoản người dùng đang hiển thị -> true.
  //   4) Có nút/đường dẫn "Log in" / "Sign in" / "Đăng nhập" nổi bật mà
  //      KHÔNG có composer -> false.
  //   5) Không dấu hiệu nào đủ mạnh -> null (CHƯA KẾT LUẬN ĐƯỢC) — tuyệt
  //      đối không đoán mò thành true/false; UI phía demo khi gặp null chỉ
  //      dám nói "có vẻ đã sẵn sàng", không khẳng định đã kết nối.
  var AVATAR_SELECTORS = [
    'button[data-testid*="user-menu" i]',
    'button[data-testid*="account-menu" i]',
    'button[data-testid*="profile" i]',
    '[data-testid*="avatar" i]',
    'button[aria-label*="Account" i]',
    'button[aria-label*="account settings" i]',
    'button[aria-label*="Profile" i]',
    'img[alt*="avatar" i]',
    '[class*="avatar" i] img'
  ];
  var LOGIN_CTA_SELECTORS = [
    'a[href*="/login" i]',
    'button[data-testid*="login" i]',
    'a[data-testid*="login" i]',
    'a[href*="login" i]'
  ];
  var LOGIN_CTA_TEXT = /^(log\s?in|sign\s?in|sign\s?up|đăng nhập)$/i;

  function findLoginCta() {
    var bySel = firstVisible(LOGIN_CTA_SELECTORS);
    if (bySel) return bySel;
    var els = document.querySelectorAll('a, button');
    for (var i = 0; i < els.length; i++) {
      var t = String(els[i].innerText || els[i].textContent || '').trim();
      if (t && LOGIN_CTA_TEXT.test(t) && isVisible(els[i])) return els[i];
    }
    return null;
  }

  function detectLoggedIn() {
    try {
      if (/\/login|\/auth|accounts\./i.test(location.href)) return false;
      if (findComposer()) return true;
      if (firstVisible(AVATAR_SELECTORS)) return true;
      if (findLoginCta()) return false;
      return null;
    } catch (e) { return null; }
  }

  // ------------------------- Gõ text vào composer -------------------------
  function setComposerText(el, text) {
    el.focus();
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      // React controlled input: phải dùng setter gốc của prototype thì
      // React mới nhận giá trị mới (gán .value trực tiếp sẽ bị bỏ qua).
      var proto = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      var setter = Object.getOwnPropertyDescriptor(proto, 'value');
      if (setter && setter.set) setter.set.call(el, text);
      else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    // contenteditable (ProseMirror/Lexical...): chọn toàn bộ rồi insertText
    // để editor nhận sự kiện nhập liệu đúng như người gõ.
    var sel = window.getSelection();
    var range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    var ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (!ok) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }

  function composerText(el) {
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input') return String(el.value || '');
    return String(el.innerText || el.textContent || '');
  }

  // ------------------------- Nút Gửi -------------------------
  var SEND_SELECTORS = [
    'button[data-testid="send-button"]',
    'button[data-testid*="send" i]',
    'button[aria-label*="Send" i]',
    'button[aria-label*="send" i]',
    'button[aria-label*="Gửi" i]',
    'button[type="submit"]'
  ];

  function findSendButton(composer) {
    // Ưu tiên nút nằm gần composer (cùng form / cùng khối cha gần nhất)
    var scope = composer;
    for (var up = 0; up < 5 && scope; up++) {
      scope = scope.parentElement;
      if (!scope) break;
      for (var i = 0; i < SEND_SELECTORS.length; i++) {
        var b = null;
        try { b = scope.querySelector(SEND_SELECTORS[i]); } catch (e) { b = null; }
        if (b && isVisible(b) && !b.disabled) return b;
      }
    }
    return firstVisible(SEND_SELECTORS);
  }

  function pressEnter(el) {
    ['keydown', 'keypress', 'keyup'].forEach(function (type) {
      el.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
        bubbles: true, cancelable: true
      }));
    });
  }

  // ------------------------- Câu trả lời của assistant -------------------------
  var ASSISTANT_SELECTORS = [
    '[data-testid="assistant-message"]',
    '[data-testid*="assistant" i]',
    '.font-claude-message',
    '[class*="assistant-message" i]',
    '[data-message-author-role="assistant"]'
  ];
  var ANY_MESSAGE_SELECTORS = [
    '[data-testid*="message" i]',
    '[class*="message" i][class*="turn" i]'
  ];
  var USER_HINT = /user|human/i;

  function findAssistantMessages() {
    var list = allVisible(ASSISTANT_SELECTORS);
    if (list.length) return list;
    // Dự phòng: lấy mọi khối message rồi loại khối của người dùng
    var all = allVisible(ANY_MESSAGE_SELECTORS);
    return all.filter(function (el) {
      var hint = (el.getAttribute('data-testid') || '') + ' ' + (el.className && el.className.baseVal !== undefined ? '' : String(el.className || ''));
      return !USER_HINT.test(hint);
    });
  }

  function findStopButton() {
    return firstVisible([
      'button[data-testid="stop-button"]',
      'button[data-testid*="stop" i]',
      'button[aria-label*="Stop" i]',
      'button[aria-label*="stop" i]'
    ]);
  }

  // Chờ câu trả lời MỚI xuất hiện và ỔN ĐỊNH: dùng MutationObserver để
  // biết DOM đang thay đổi + vòng kiểm tra dự phòng mỗi 600ms. Xong khi:
  // text của message assistant cuối cùng đứng yên >= STABLE_MS và nút
  // Stop không còn. Quá RESPONSE_TIMEOUT_MS -> TIMEOUT_RESPONSE; quá
  // NO_RESPONSE_MS mà chưa thấy câu trả lời mới -> NO_RESPONSE.
  function waitForResponse(beforeCount, beforeText) {
    return new Promise(function (resolve, reject) {
      var start = Date.now();
      var lastText = '';
      var stableSince = null;
      var done = false;
      var observer = null;

      function cleanup() {
        if (observer) { try { observer.disconnect(); } catch (e) {} observer = null; }
      }
      function finish(fn, val) {
        if (done) return;
        done = true;
        cleanup();
        fn(val);
      }
      function tick() {
        if (done) return;
        var now = Date.now();
        var msgs = findAssistantMessages();
        var last = msgs.length ? msgs[msgs.length - 1] : null;
        var txt = last ? String(last.innerText || last.textContent || '').trim() : '';
        var isNew = msgs.length > beforeCount || (txt !== '' && txt !== beforeText);
        var stopVisible = !!findStopButton();
        if (isNew && txt) {
          if (txt === lastText && !stopVisible) {
            if (!stableSince) stableSince = now;
            else if (now - stableSince >= STABLE_MS) { finish(resolve, txt); return; }
          } else {
            lastText = txt;
            stableSince = null;
          }
        }
        if (now - start > RESPONSE_TIMEOUT_MS) {
          finish(reject, bridgeError('TIMEOUT_RESPONSE',
            'Đã chờ ' + Math.round(RESPONSE_TIMEOUT_MS / 1000) + ' giây mà câu trả lời chưa ổn định xong.'));
          return;
        }
        if (now - start > NO_RESPONSE_MS && !isNew) {
          finish(reject, bridgeError('NO_RESPONSE',
            'Sau ' + Math.round(NO_RESPONSE_MS / 1000) + ' giây không thấy câu trả lời mới nào của Muse xuất hiện.'));
          return;
        }
      }
      try {
        observer = new MutationObserver(function () { tick(); });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      } catch (e) { observer = null; }
      var iv = setInterval(function () {
        if (done) { clearInterval(iv); return; }
        tick();
      }, 600);
      tick();
    });
  }

  // ------------------------- Xử lý 1 job -------------------------
  function diagSummary() {
    var parts = [];
    parts.push('url=' + location.pathname);
    parts.push('composerSelectors=' + COMPOSER_SELECTORS.length);
    parts.push('sendSelectors=' + SEND_SELECTORS.length);
    parts.push('assistantSelectors=' + ASSISTANT_SELECTORS.length);
    return parts.join(', ');
  }

  async function runJob(job) {
    if (looksLikeLogin() && !findComposer()) {
      throw bridgeError('NOT_LOGGED_IN', 'Tab muse.ai có vẻ CHƯA ĐĂNG NHẬP (không thấy ô chat, thấy dấu hiệu trang đăng nhập). Hãy đăng nhập muse.ai trong tab này rồi job sẽ tự chạy tiếp. ' + diagSummary());
    }
    var composer = findComposer();
    if (!composer) {
      throw bridgeError('NO_COMPOSER', 'Không tìm thấy ô nhập chat trên muse.ai bằng ' + COMPOSER_SELECTORS.length + ' selector ứng viên. ' + diagSummary());
    }
    var before = findAssistantMessages();
    var beforeLast = before.length ? String(before[before.length - 1].innerText || '').trim() : '';

    setComposerText(composer, job.prompt);
    await sleep(400);
    if (composerText(composer).indexOf(job.prompt.slice(0, 40)) === -1) {
      // Gõ lần 1 chưa vào — thử lại một lần bằng cách khác (gán trực tiếp)
      try { composer.textContent = job.prompt; } catch (e) {}
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(300);
    }

    var sendBtn = findSendButton(composer);
    var sent = false;
    if (sendBtn) {
      sendBtn.click();
      sent = true;
    } else {
      pressEnter(composer);
      sent = true; // Enter là đường gửi dự phòng hợp lệ — chỉ báo NO_SEND_BUTTON khi cả hai đều vô hiệu (kiểm chứng ở bước chờ)
    }
    await sleep(600);
    // Nếu sau khi "gửi" mà prompt VẪN còn nguyên trong ô và không có dấu
    // hiệu đang trả lời -> coi như gửi thất bại cả 2 đường.
    var stillThere = composerText(composer).indexOf(job.prompt.slice(0, 40)) !== -1;
    if (stillThere && !findStopButton() && findAssistantMessages().length === before.length) {
      throw bridgeError('NO_SEND_BUTTON', 'Không bấm được nút Gửi (' + SEND_SELECTORS.length + ' selector ứng viên) và phím Enter cũng không gửi được prompt. ' + diagSummary());
    }

    var text = await waitForResponse(before.length, beforeLast);
    if (!text || !String(text).trim()) {
      throw bridgeError('EMPTY_RESPONSE', 'Câu trả lời trích được rỗng. ' + diagSummary());
    }
    return String(text).trim();
  }

  // ------------------------- Vòng lặp chính -------------------------
  function reportTabStatus() {
    try {
      chrome.runtime.sendMessage({
        type: 'muse-bridge-tab-status',
        museTabOpen: true,
        loggedIn: detectLoggedIn(),
        busy: busy
      });
    } catch (e) {}
  }

  async function heartbeat() {
    reportTabStatus();
    try {
      await bridgeFetch('/api/muse-bridge/heartbeat', 'POST', {
        museTabOpen: true,
        loggedIn: detectLoggedIn()
      });
    } catch (e) { /* server demo chưa chạy — heartbeat sau sẽ thử lại */ }
  }

  async function pollOnce() {
    if (busy) return;
    var data;
    try {
      data = await bridgeFetch('/api/muse-bridge/next', 'GET');
    } catch (e) { return; } // server chưa chạy / mất nối — vòng sau thử lại
    if (!data || !data.jobId) return;
    busy = true;
    reportTabStatus();
    var job = { id: data.jobId, prompt: data.prompt };
    try {
      var text = await runJob(job);
      await bridgeFetch('/api/muse-bridge/result', 'POST', { jobId: job.id, ok: true, text: text });
      lastDiag = '';
    } catch (e) {
      var code = (e && e.code) || 'UNKNOWN';
      var msg = (e && e.message) || String(e);
      lastDiag = code;
      try {
        await bridgeFetch('/api/muse-bridge/result', 'POST', { jobId: job.id, ok: false, error: msg });
      } catch (e2) { /* không gửi được kết quả — server sẽ tự trả job về queued sau timeout */ }
    } finally {
      busy = false;
      reportTabStatus();
    }
  }

  heartbeat();
  setInterval(heartbeat, HEARTBEAT_MS);
  setInterval(pollOnce, POLL_MS);
  // Thử lấy job ngay khi tab vừa tải xong, khỏi chờ vòng poll đầu
  setTimeout(pollOnce, 1200);
})();
