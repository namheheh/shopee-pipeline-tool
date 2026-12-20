// ============================================================
//  Shopee Pipeline Demo — server.js (Node.js thuần, không thư viện ngoài)
//  Mô hình ĐA LUỒNG: mỗi "Luồng" là 1 phiên chạy ĐỘC LẬP gồm toàn bộ thông
//  số riêng (cookie, maxProducts, từ khóa, ngưỡng lọc, số luồng check ảnh),
//  tự chạy dây chuyền: cào -> lọc 3 tầng -> check ảnh -> tải file.
//  Các luồng chạy ĐỒNG THỜI được; API key đối tác dùng CHUNG cho mọi luồng.
//  2 file xuất cho TỪNG luồng: "đã lọc" 5 cột (ngay sau lọc) và "file cuối"
//  6 cột kiểu tool Check Ảnh (sau check ảnh, chỉ SP đạt mức C).
//  Chạy: node server.js  ->  mở http://localhost:4893
//
//  Tiến độ của TỪNG luồng được LƯU RA FILE RIÊNG (state/thread-<id>.json)
//  sau từng công đoạn và sau TỪNG LINK check ảnh. Lỗi ở đâu thì DỪNG ở đó;
//  bấm "Chạy tiếp" trong cụm luồng đó để đi tiếp từ đúng điểm dừng.
// ============================================================
'use strict';

var http = require('http');
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var crypto = require('crypto');
var childProcess = require('child_process');
var Readable = require('stream').Readable;
var XLSX = require('./xlsx-mini.js');

var PORT = 4893;
var ROOT = __dirname;
var PUBLIC_DIR = path.join(ROOT, 'public');
var STATE_DIR = path.join(ROOT, 'state');
// URL API check ảnh — ghi đè bằng biến môi trường IMAGE_API_URL khi cần
// test với mock cục bộ (cùng kiểu với PARTNER_API_BASE / SHOPEE_API_BASE).
var IMAGE_API = process.env.IMAGE_API_URL || 'https://apicheckvideoshopee.videoshopee.com/api/shopee/batch-analyze-images';
var CHECK_CONCURRENCY_DEFAULT = 50; // số luồng check ảnh mặc định — chọn được 1..50 trong từng cụm (mặc định 50 từ bản -19)
var CHECK_CONCURRENCY_MAX = 50;
var CRAWL_CONCURRENCY_DEFAULT = 1; // từ khóa cào song song mặc định — chọn được 1..20 (mặc định 10 từ bản -19)
var CRAWL_CONCURRENCY_MAX = 5;
var CHECK_TIMEOUT_MS = 120000;
var CHECK_ATTEMPTS = 3;
var MAX_CONSECUTIVE_NET_FAIL = 50; // lỗi mạng liên tiếp rất nhiều lần mới dừng (50 luồng song song thì timeout dồn cục là bình thường, link lỗi được check lại ở vòng sau)

// ------------------------- STATE CỦA 1 LUỒNG -------------------------

function emptyState() {
  return {
    version: 1,
    createdAt: null,
    updatedAt: null,
    startedAt: null,           // thời điểm BẮT ĐẦU phiên (đặt ở /api/run khi tạo phiên mới; giữ nguyên qua Dừng/Chạy tiếp và restart — chỉ Làm mới mới đặt lại)
    finishedAt: null,          // thời điểm HOÀN TẤT phiên (đặt khi dây chuyền chạy xong thật)
    input: null,               // { keywords:[], minSold, minCommission, productType, checkLimit, checkConcurrency, maxProducts }
    hotKeywords: null,         // { fetchedAt, list:[{rank, query}] } — danh sách từ khóa hot Shopee SG đã lấy cho luồng này (lưu đĩa, F5/restart không mất)
    stage: 'idle',             // idle | running | stopped | error | done
    runningStage: null,        // crawl | filter | check
    errorStage: null,
    error: '',
    crawl: {
      done: false, perKeyword: {}, totalRaw: 0, products: [], apiInfo: null, note: '',
      // Tiến độ cào TỪNG TỪ KHÓA (cập nhật + lưu đĩa sau mỗi từ khóa xong):
      // perKeyword[kw] = { count, pages, done:true } cho từ khóa đã xong.
      pagesFetched: 0,      // tổng số trang đã cào (cộng dồn summary.pages_fetched)
      pagesReported: 0,     // số từ khóa mà API có báo pages_fetched
      totalKeywords: 0,     // tổng số từ khóa của phiên (sau khi bỏ trùng)
      currentIndex: 0,      // thứ tự (1-based) của từ khóa đang cào
      currentKeyword: null, // từ khóa đang cào (null = không có từ nào đang dở)
      startedAt: null       // thời điểm bắt đầu lượt cào hiện tại (cho dòng "Thời gian")
    },
    log: [],                   // nhật ký chạy của luồng: [{ at, msg }]
    filter: { done: false, funnel: null, products: [] },
    check: { done: false, results: {}, recheckArmed: false },  // results[url] = { image_count, first_image, title, description, ok, error, ghi_chu, checkedAt }; recheckArmed: lượt này đã check link mới nên còn nợ vòng tự check lại link không đạt (giữ qua Dừng/lỗi/restart, Chạy tiếp chạy nốt; ↻ Check tiếp xóa dấu này)
    autoLoop: null,            // vòng lặp ⚡ Tự động đủ link final: { target, round, maxRounds, status, keywords:[], topic, startedAt, finishedAt, lastError }
    finished: false
  };
}

function stateFileFor(id) { return path.join(STATE_DIR, 'thread-' + id + '.json'); }
function rawFileFor(id) { return path.join(STATE_DIR, 'last-api-raw-' + id + '.json'); }

// ------------------------- CẤU HÌNH LOCAL (API key dùng chung + các luồng) -------------------------
// File config.local.json nằm NGAY TRÊN MÁY CHẠY demo, chứa API key đối tác
// (1 trường duy nhất, dùng chung) + mảng threads: mỗi phần tử là 1 cụm Luồng
// { id, cookie, maxProducts }. File này TUYỆT ĐỐI không được đóng vào file
// zip / chia sẻ cho người khác.

var CONFIG_FILE = path.join(ROOT, 'config.local.json');
// Địa chỉ API đối tác — ghi đè bằng biến môi trường PARTNER_API_BASE khi cần
// (vd để test với mock server cục bộ). Mặc định là địa chỉ thật của đối tác.
var PARTNER_API = (process.env.PARTNER_API_BASE || 'https://viet69.phmax.vn').replace(/\/+$/, '');
var PARTNER_TIMEOUT_MS = Number(process.env.PARTNER_TIMEOUT_MS) || 600000; // cào sâu phía đối tác có thể mất vài phút
// Địa chỉ Shopee (lấy TỪ KHÓA ĐANG HOT qua search_suggestion) — ghi đè bằng
// biến môi trường SHOPEE_API_BASE khi cần test với mock cục bộ.
var SHOPEE_API = (process.env.SHOPEE_API_BASE || 'https://shopee.sg').replace(/\/+$/, '');
var SHOPEE_TIMEOUT_MS = Number(process.env.SHOPEE_TIMEOUT_MS) || 20000; // timeout lấy từ khóa hot từ Shopee
var PARTNER_PROBE_TIMEOUT_MS = Number(process.env.PARTNER_PROBE_TIMEOUT_MS) || 120000; // timeout cho nút Kiểm tra cookie

// ------------------------- MUSE2API (Chat Bot Muse qua API cục bộ) -------------------------
// Từ bản 2026.12.10-5, Chat Bot Muse KHÔNG còn lái phiên muse.ai qua
// extension nữa: server demo gọi thẳng Muse2API — server FastAPI chạy trên
// chính máy người dùng (mặc định http://localhost:18610), xác thực bằng API
// key dạng m2a_... (header Authorization: Bearer). Địa chỉ + key lưu trong
// config.local.json (key là bí mật như API key đối tác — chỉ trả masked).
// Từ bản 2026.12.10-6: demo TỰ QUẢN Muse2API — tự tìm thư mục Muse2API,
// tự spawn nó chạy NGẦM (detached) và TỰ SINH API key truyền qua biến môi
// trường MUSE2API_KEY khi spawn (Muse2API đọc key từ env này — đã đối
// chiếu config.py của nó). Người dùng không phải tự mở Muse2API, không
// phải lấy/dán key nữa; key thủ công (nếu người dùng tự đặt ở Cài đặt nâng
// cao) vẫn được tôn trọng và TẮT chế độ key tự quản.
// Từ bản 2026.12.10-7: máy CHƯA có Muse2API thì demo TỰ TẢI bản portable
// chính thức từ GitHub Releases của dự án Muse2API (URL gắn cứng bên
// dưới — đúng bản v1.6.8 mà README của nó chỉ định) và TỰ CÀI vào thư mục
// con "muse2api/" trong thư mục demo, rồi tự chạy ngầm như bản -6. Người
// dùng không phải tự tải/giải nén/đặt thư mục nữa. Biến môi trường
// MUSE2API_DOWNLOAD_URL ghi đè URL tải (chỉ để test bằng mock server).
var MUSE2API_DEFAULT_BASE = 'http://localhost:18610';
var MUSE2API_TIMEOUT_MS = Number(process.env.MUSE2API_TIMEOUT_MS) || 300000; // chat qua Muse2API có thể chậm (timeout phía nó mặc định 600s)
var MUSE2API_PROBE_TIMEOUT_MS = 8000; // timeout cho nút Kiểm tra kết nối Muse2API
var MUSE2API_DOWNLOAD_URL = String(process.env.MUSE2API_DOWNLOAD_URL || 'https://github.com/bitgacon/muse2api/releases/download/v1.6.8/Muse2API_VI_Portable_1.6.8.zip').trim();
var MUSE2API_DOWNLOAD_DIR = path.join(STATE_DIR, 'downloads'); // nơi tải dở (state/downloads/) — dọn sạch mỗi lần server khởi động
var MUSE2API_TARGET_DIR = path.join(ROOT, 'muse2api'); // thư mục cài đặt đích = vị trí tìm kiếm số 1 của findMuse2api()
var MUSE2API_DOWNLOAD_STALL_MS = 90000; // tải mà 90 giây không có thêm byte nào -> coi như mạng treo, hủy lượt tải

// Chuẩn hoá địa chỉ Muse2API người dùng nhập: bỏ "/" cuối, bắt buộc có
// http:// hoặc https:// — sai dạng thì quay về mặc định.
function normalizeMuse2apiBase(v) {
  var s = String(v || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) return MUSE2API_DEFAULT_BASE;
  return s;
}

// ------------------------- TỰ CẬP NHẬT QUA GITHUB -------------------------
// Địa chỉ GitHub API — ghi đè bằng biến môi trường GITHUB_API_BASE khi cần
// test với mock cục bộ. Mặc định là địa chỉ thật của GitHub.
var GITHUB_API = (process.env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');
// Repo chính thức của dự án — CÀI SẴN trong code: người dùng phổ thông KHÔNG
// cần nhập repo, bấm "Kiểm tra cập nhật" là chạy ngay với repo này. Chỉ khi
// config có githubRepo khác (dev đổi repo) thì giá trị đã lưu được ưu tiên.
var DEFAULT_GITHUB_REPO = 'namheheh/shopee-pipeline-tool';
var GITHUB_TIMEOUT_MS = Number(process.env.GITHUB_TIMEOUT_MS) || 60000; // timeout gọi GitHub API + tải gói cập nhật
var VERSION_FILE = path.join(ROOT, 'VERSION');
var BACKUP_DIR = path.join(ROOT, 'backup');
var UPDATE_WORK_DIR = path.join(ROOT, '.update-work');
// Chỉ các file/thư mục CODE này được thay khi cập nhật — config.local.json
// và state/ TUYỆT ĐỐI không nằm trong danh sách này.
var UPDATE_CODE_FILES = ['server.js', 'xlsx-mini.js', 'HUONG-DAN.md', 'start.bat', 'VERSION'];
var UPDATE_CODE_DIRS = ['public'];
var MAX_BACKUPS = 3;

function readAppVersion() {
  try {
    var v = fs.readFileSync(VERSION_FILE, 'utf8').trim();
    return v || '0';
  } catch (e) { return '0'; }
}
var APP_VERSION = readAppVersion();
var updateRuntime = { applying: false, lastCheckAt: null, lastCheck: null };
// Độ sâu cào theo TRANG THẬT (người dùng chốt 2026-12-17: chỉ 1/3/5/10
// trang). API đối tác chỉ nhận maxProducts nên quy đổi ~24 SP/trang
// (số đo thật: 289 SP/12 trang, 541/23, 714/31): Trang 1 = 24,
// Trang 3 = 72, Trang 5 = 120, Trang 10 = 240 SP/từ khóa.
var MAX_PRODUCTS_CHOICES = ['24', '72', '120', '240'];
var MAX_PRODUCTS_LEVELS = [24, 72, 120, 240];
// Giá trị cũ (nhãn Trang nhưng mức SP lớn) di trú về cùng nhãn trang thật
var MAX_PRODUCTS_LEGACY = { '150': '24', '600': '72', '1200': '120', '3000': '240', '5000': '240', 'max': '240' };

function sanitizeId(id) {
  id = String(id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return id || null;
}
function genThreadId() {
  return 't' + Date.now().toString(36) + Math.floor(Math.random() * 1e5).toString(36);
}
// Chuẩn hoá maxProducts về 1 trong 4 mức trang thật (24/72/120/240).
// Mức cũ di trú theo cùng nhãn trang qua MAX_PRODUCTS_LEGACY; giá trị lạ
// kẹp LÊN mức hợp lệ gần nhất phía trên, vượt mức cao nhất về 240; rỗng/
// rác trả null để nơi gọi dùng fallback. Áp dụng khi đọc config/state cũ
// lẫn khi validate giá trị client gửi lên.
function normalizeMaxProducts(v) {
  var s = String(v == null ? '' : v).trim();
  if (MAX_PRODUCTS_LEGACY[s]) return MAX_PRODUCTS_LEGACY[s];
  var n = Number(s);
  if (!s || !isFinite(n) || n <= 0) return null;
  for (var i = 0; i < MAX_PRODUCTS_LEVELS.length; i++) {
    if (n <= MAX_PRODUCTS_LEVELS[i]) return String(MAX_PRODUCTS_LEVELS[i]);
  }
  return '240';
}
function validMaxProducts(v, fallback) {
  return normalizeMaxProducts(v) || normalizeMaxProducts(fallback) || '72';
}

// Đọc config — tương thích ngược các format cũ:
//  - mới:   { apiKey, threads: [{ id, cookie, maxProducts }] }
//  - trước: { apiKey, cookies: [...], maxProducts } -> mỗi cookie = 1 luồng
//  - cũ:    { apiKey, cookie: "...", maxProducts }  -> 1 luồng duy nhất
function loadConfig() {
  var cfg = { apiKey: '', threads: [], githubRepo: '', githubToken: '', autoCheckUpdate: true, muse2apiBase: MUSE2API_DEFAULT_BASE, muse2apiKey: '', muse2apiKeyManaged: false, muse2apiDir: '', muse2apiChatAccountId: '', muse2apiKeywordAccountId: '' };
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      var c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      cfg.apiKey = String(c.apiKey || '');
      cfg.githubRepo = String(c.githubRepo || '');
      cfg.githubToken = String(c.githubToken || '');
      cfg.muse2apiBase = normalizeMuse2apiBase(c.muse2apiBase);
      cfg.muse2apiKey = String(c.muse2apiKey || '');
      // Từ bản 2026.12.10-6: demo TỰ SINH + TỰ QUẢN key Muse2API
      // (muse2apiKeyManaged=true). Config cũ (bản -5) chưa có cờ này ->
      // false, và key người dùng đã dán tay ở bản -5 được TÔN TRỌNG
      // nguyên vẹn (không ghi đè, không tự sinh đè lên).
      cfg.muse2apiKeyManaged = c.muse2apiKeyManaged === true;
      cfg.muse2apiDir = String(c.muse2apiDir || '');
      // Ghim tài khoản Muse2API theo làn việc (bản 2026.12.10-13):
      // chat thường / từ khóa. Rỗng = Tự động (Muse2API tự chọn).
      cfg.muse2apiChatAccountId = sanitizeAccountId(c.muse2apiChatAccountId);
      cfg.muse2apiKeywordAccountId = sanitizeAccountId(c.muse2apiKeywordAccountId);
      cfg.autoCheckUpdate = c.autoCheckUpdate !== false; // mặc định BẬT tự kiểm tra cập nhật khi mở web
      var defMp = validMaxProducts(c.maxProducts, '72'); // mặc định Trang 3 thật
      if (Array.isArray(c.threads) && c.threads.length) {
        cfg.threads = c.threads.map(function (th, i) {
          th = th || {};
          return {
            id: sanitizeId(th.id) || ('t' + (i + 1)),
            cookie: String(th.cookie || ''),
            maxProducts: validMaxProducts(th.maxProducts, defMp),
            schedule: sanitizeSchedule(th.schedule)
          };
        });
      } else if (Array.isArray(c.cookies) && c.cookies.length) {
        cfg.threads = c.cookies
          .filter(function (s) { return String(s || '').trim(); })
          .map(function (s, i) { return { id: 't' + (i + 1), cookie: String(s), maxProducts: defMp }; });
      } else if (c.cookie) {
        cfg.threads = [{ id: 't1', cookie: String(c.cookie), maxProducts: defMp }];
      }
    }
  } catch (e) { console.error('Lỗi đọc config.local.json:', e.message); }
  if (!cfg.threads.length) cfg.threads = [{ id: 't1', cookie: '', maxProducts: '72' }];
  return cfg;
}

var localConfig = loadConfig();

function saveConfig() {
  // Ghi NGUYÊN TỬ: ghi file tạm rồi rename đè — đang ghi mà mất điện cũng
  // không hỏng config (cùng cơ chế với saveThreadState).
  try {
    var tmp = CONFIG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({
      apiKey: localConfig.apiKey,
      githubRepo: localConfig.githubRepo || '',
      githubToken: localConfig.githubToken || '',
      muse2apiBase: normalizeMuse2apiBase(localConfig.muse2apiBase),
      muse2apiKey: localConfig.muse2apiKey || '',
      muse2apiKeyManaged: localConfig.muse2apiKeyManaged === true,
      muse2apiDir: String(localConfig.muse2apiDir || ''),
      muse2apiChatAccountId: sanitizeAccountId(localConfig.muse2apiChatAccountId),
      muse2apiKeywordAccountId: sanitizeAccountId(localConfig.muse2apiKeywordAccountId),
      autoCheckUpdate: localConfig.autoCheckUpdate !== false,
      threads: localConfig.threads.map(function (th) {
        return { id: th.id, cookie: th.cookie, maxProducts: th.maxProducts, schedule: sanitizeSchedule(th.schedule) };
      })
    }, null, 1), 'utf8');
    fs.renameSync(tmp, CONFIG_FILE);
  } catch (e) { console.error('Lỗi lưu config.local.json:', e.message); }
}

function maskKey(k) {
  k = String(k || '');
  if (!k) return '';
  if (k.length <= 12) return '••••••';
  return k.slice(0, 8) + '…' + k.slice(-4);
}

// ------------------------- RUNTIME THEO LUỒNG -------------------------

var threads = {};     // id -> { id, cookie, maxProducts, state, running, stopRequested, dead }
var threadOrder = []; // thứ tự hiển thị các luồng

function sanitizeSchedule(s) {
  if (!s || typeof s !== 'object') return null;
  var time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s.time || '')) ? String(s.time) : '07:00';
  var days = ['daily', 'weekdays', 'mon-sat'].indexOf(s.days) !== -1 ? s.days : 'daily';
  var target = Math.floor(Number(s.target) || 0);
  return {
    enabled: s.enabled === true,
    time: time,
    days: days,
    topic: typeof s.topic === 'string' ? s.topic.trim().slice(0, 500) : '',
    target: (target >= 1 && target <= 10000) ? target : 100,
    minSold: Math.max(0, Number(s.minSold) || 0),
    minCommission: Math.max(0, Number(s.minCommission) || 0),
    productType: ['Nội địa', 'Ngoài nước (CB)', 'Cả hai'].indexOf(s.productType) !== -1 ? s.productType : 'Cả hai',
    crawlConcurrency: clampCrawlConcurrency(Number(s.crawlConcurrency), CRAWL_CONCURRENCY_DEFAULT),
    checkConcurrency: clampCheckConcurrency(Number(s.checkConcurrency), CHECK_CONCURRENCY_DEFAULT),
    maxProducts: validMaxProducts(s.maxProducts, 'max'),
    lastRunDate: /^\d{4}-\d{2}-\d{2}$/.test(String(s.lastRunDate || '')) ? String(s.lastRunDate) : ''
  };
}

function makeThread(cfgTh) {
  return {
    id: cfgTh.id,
    schedule: sanitizeSchedule(cfgTh.schedule),
    cookie: cfgTh.cookie || '',
    maxProducts: cfgTh.maxProducts || 'max',
    state: emptyState(),
    running: false,
    stopRequested: false,
    abortCtrls: new Set(), // request cào/check đang bay của luồng — nút Dừng hủy ngay tại đây
    dead: false
  };
}

function saveThreadState(t) {
  if (t.dead) return;
  t.state.updatedAt = new Date().toISOString();
  try {
    var f = stateFileFor(t.id);
    var tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(t.state, null, 1), 'utf8');
    fs.renameSync(tmp, f);
  } catch (e) { console.error('Lỗi lưu state luồng ' + t.id + ':', e.message); }
}

function loadThreadState(t) {
  try {
    var f = stateFileFor(t.id);
    if (fs.existsSync(f)) {
      var s = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (s && s.version === 1) {
        t.state = s;
        if (t.state.startedAt === undefined) t.state.startedAt = null;   // state phiên cũ (bản trước) chưa có 2 trường này
        if (t.state.finishedAt === undefined) t.state.finishedAt = null;
        if (t.state.hotKeywords === undefined) t.state.hotKeywords = null; // state cũ chưa có danh sách từ khóa hot
        if (!Array.isArray(t.state.log)) t.state.log = [];
        if (t.state.crawl && t.state.crawl.apiInfo === undefined) t.state.crawl.apiInfo = null;
        // Chuẩn hoá các trường tiến độ cào từng từ khóa cho state format cũ
        if (t.state.crawl) {
          var cr0 = t.state.crawl;
          if (typeof cr0.pagesFetched !== 'number') cr0.pagesFetched = 0;
          if (typeof cr0.pagesReported !== 'number') cr0.pagesReported = 0;
          if (typeof cr0.totalKeywords !== 'number') cr0.totalKeywords = 0;
          if (typeof cr0.currentIndex !== 'number') cr0.currentIndex = 0;
          if (cr0.currentKeyword === undefined) cr0.currentKeyword = null;
          if (cr0.startedAt === undefined) cr0.startedAt = null;
          if (!cr0.perKeyword || typeof cr0.perKeyword !== 'object') cr0.perKeyword = {};
        }
        // Nếu server bị tắt giữa lúc đang chạy: đánh dấu là "stopped" để chạy tiếp được
        if (t.state.stage === 'running') t.state.stage = 'stopped';
        return true;
      }
    }
  } catch (e) { console.error('Lỗi đọc state luồng ' + t.id + ':', e.message); }
  return false;
}

function initThreads() {
  localConfig.threads.forEach(function (cfgTh) {
    var t = makeThread(cfgTh);
    threads[t.id] = t;
    threadOrder.push(t.id);
    loadThreadState(t);
  });
  // Di trú state format cũ (1 phiên duy nhất: state/run-state.json) -> luồng đầu tiên
  var legacy = path.join(STATE_DIR, 'run-state.json');
  var first = threads[threadOrder[0]];
  if (first && fs.existsSync(legacy) && !fs.existsSync(stateFileFor(first.id))) {
    try {
      fs.renameSync(legacy, stateFileFor(first.id));
      loadThreadState(first);
    } catch (e) { console.error('Lỗi di trú state cũ:', e.message); }
  }
}

// Áp dụng danh sách luồng ĐẦY ĐỦ từ giao diện (theo đúng thứ tự hiển thị):
// luồng mới -> tạo runtime; luồng bị xóa -> dừng, xóa state + file raw.
function applyConfigThreads(list) {
  var newOrder = [];
  var seen = {};
  list.forEach(function (cfgTh) {
    var t = threads[cfgTh.id];
    if (!t) {
      t = makeThread(cfgTh);
      threads[t.id] = t;
      loadThreadState(t);
    } else {
      t.cookie = cfgTh.cookie;
      t.maxProducts = cfgTh.maxProducts;
      if (cfgTh.schedule !== undefined) t.schedule = sanitizeSchedule(cfgTh.schedule);
    }
    newOrder.push(t.id);
    seen[t.id] = true;
  });
  Object.keys(threads).forEach(function (id) {
    if (!seen[id]) {
      var t = threads[id];
      t.stopRequested = true;
      t.dead = true;
      delete threads[id];
      try { if (fs.existsSync(stateFileFor(id))) fs.unlinkSync(stateFileFor(id)); } catch (e) {}
      try { if (fs.existsSync(rawFileFor(id))) fs.unlinkSync(rawFileFor(id)); } catch (e) {}
    }
  });
  threadOrder = newOrder;
  localConfig.threads = list.map(function (cfgTh) {
    var rt = threads[cfgTh.id];
    return { id: cfgTh.id, cookie: cfgTh.cookie, maxProducts: cfgTh.maxProducts, schedule: sanitizeSchedule(cfgTh.schedule !== undefined ? cfgTh.schedule : (rt ? rt.schedule : null)) };
  });
}

function findThread(id) {
  id = sanitizeId(id);
  return id ? (threads[id] || null) : null;
}

function addLog(t, msg) {
  t.state.log.push({ at: new Date().toISOString(), msg: String(msg) });
  if (t.state.log.length > 300) t.state.log = t.state.log.slice(-300);
}

// Tổng thời gian chạy phiên, format dễ đọc kiểu Việt:
// < 60 giây -> "X giây"; < 60 phút -> "X phút Y giây"; >= 1 giờ -> "X giờ Y phút".
function fmtDurationVi(ms) {
  if (!isFinite(ms) || ms < 0) ms = 0;
  var s = Math.floor(ms / 1000);
  if (s < 60) return s + ' giây';
  var m = Math.floor(s / 60);
  if (m < 60) return m + ' phút ' + (s % 60) + ' giây';
  return Math.floor(m / 60) + ' giờ ' + (m % 60) + ' phút';
}

// ------------------------- ÁNH XẠ DỮ LIỆU API -> 5 CỘT CHUẨN -------------------------
// Format response thật của API đối tác ĐÃ được kiểm chứng bằng file response
// thật (219 SP, từ khóa "bag") — mapping dưới đây viết theo đúng format đó.
// Vẫn giữ: lưu nguyên văn response vào state/last-api-raw-<luồng>.json, và
// BÁO RÕ trường chuẩn nào bị thiếu nếu API đổi format — tuyệt đối không tự
// điền số 0 giả cho trường thiếu (ngoại lệ duy nhất: SP không có hoa hồng
// thì commission_amount = 0 theo đúng nghĩa, kèm ghi chú "không có hoa hồng").

function pickField(obj, names) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (var i = 0; i < names.length; i++) {
    var v = obj[names[i]];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

// Tìm trường ở cấp 1, không thấy thì tìm trong các object lồng 1 cấp
function deepPick(obj, names) {
  var v = pickField(obj, names);
  if (v !== undefined) return v;
  if (!obj || typeof obj !== 'object') return undefined;
  var ks = Object.keys(obj);
  for (var i = 0; i < ks.length; i++) {
    var val = obj[ks[i]];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      var v2 = pickField(val, names);
      if (v2 !== undefined) return v2;
    }
  }
  return undefined;
}

function toNum(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string') {
    v = v.replace(/[^0-9.\-]/g, ''); // "16%" -> 16, "1,234" -> 1234
    if (v === '' || v === '-' || v === '.') return null;
  }
  var n = Number(v);
  return isNaN(n) ? null : n;
}

function findProductArray(data, depth) {
  depth = depth || 0;
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object' || depth > 3) return null;
  var keys = ['products', 'items', 'data', 'results', 'list', 'product_list', 'search_result', 'searchResult', 'rows'];
  for (var i = 0; i < keys.length; i++) {
    var v = data[keys[i]];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var inner = findProductArray(v, depth + 1);
      if (inner) return inner;
    }
  }
  var ks = Object.keys(data);
  for (var j = 0; j < ks.length; j++) {
    var val = data[ks[j]];
    if (Array.isArray(val) && val.length && val[0] && typeof val[0] === 'object') return val;
  }
  return null;
}

// Map 1 sản phẩm thô của API về đúng 5 cột chuẩn — theo FORMAT THẬT đã kiểm
// chứng và quyết định của người dùng:
//   name              <- name
//   url               <- product_link (thiếu thì dựng từ shop_id/item_id)
//   historical_sold   <- sold   (số lũy kế; KHÔNG dùng monthly_sold)
//   product_type      <- suy từ shop_location: "SG" -> Nội địa, còn lại -> CB
//   commission_amount <- price x commission.seller_commission_rate / 100
//                        (hoa hồng THỰC NHẬN — chỉ phần % của shop trả)
function mapApiProduct(raw) {
  var missing = [];

  var name = deepPick(raw, ['name', 'title', 'product_name', 'item_name']);
  name = (name === undefined) ? '' : String(name);
  if (!name) missing.push('name');

  var shopId = deepPick(raw, ['shop_id', 'shopid', 'shopId']);
  var itemId = deepPick(raw, ['item_id', 'itemid', 'itemId']);
  var url = deepPick(raw, ['product_link', 'url', 'product_url', 'link', 'affiliate_link', 'long_link']);
  url = (url === undefined) ? '' : String(url);
  if ((!url || url.indexOf('shopee') === -1) && shopId !== undefined && itemId !== undefined) {
    url = 'https://shopee.sg/product/' + shopId + '/' + itemId;
  }
  if (!url) missing.push('url');

  var sold = toNum(deepPick(raw, ['sold', 'historical_sold', 'historicalSold', 'total_sold', 'sold_count']));
  if (sold === null) missing.push('historical_sold');

  var productType = '';
  var ptype = deepPick(raw, ['product_type', 'productType']);
  if (ptype !== undefined && String(ptype).trim()) productType = String(ptype);
  if (!productType) {
    var cb = deepPick(raw, ['cb_option', 'cbOption', 'is_cb', 'cross_border', 'is_cross_border']);
    if (cb !== undefined) {
      var cbNum = (cb === true) ? 1 : (cb === false ? 0 : Number(cb));
      if (cbNum === 1) productType = 'Ngoài nước (CB)';
      else if (cbNum === 0) productType = 'Nội địa';
    }
  }
  if (!productType) {
    var loc = deepPick(raw, ['shop_location', 'shopLocation', 'location']);
    if (loc !== undefined && String(loc).trim()) {
      productType = (String(loc).trim().toUpperCase() === 'SG') ? 'Nội địa' : 'Ngoài nước (CB)';
    }
  }
  if (!productType) missing.push('product_type');

  var commObj = (raw && raw.commission && typeof raw.commission === 'object') ? raw.commission : null;
  var offerLink = '';
  var commAmt = null;
  var commNote = '';
  if (commObj && commObj.offer_link) offerLink = String(commObj.offer_link);
  if (!commObj || commObj.checked === false || commObj.has_commission === false) {
    commAmt = 0;
    commNote = 'không có hoa hồng';
  } else {
    var rate = toNum(commObj.seller_commission_rate);
    var price = toNum(deepPick(raw, ['price', 'price_min', 'current_price', 'sale_price']));
    if (rate !== null && price !== null) {
      commAmt = Math.round(price * rate) / 100; // price*rate/100, làm tròn 2 số lẻ
      if (commAmt === 0) commNote = 'không có hoa hồng';
    } else {
      missing.push('commission_amount');
    }
  }

  return {
    product: {
      name: name, url: url, historical_sold: sold,
      product_type: productType, commission_amount: commAmt,
      offer_link: offerLink,
      _missing: missing, _commNote: commNote
    },
    missing: missing
  };
}

// ------------------------- PHÂN LOẠI LỖI API ĐỐI TÁC -------------------------

function stageError(msg, type) {
  var e = new Error(msg);
  e.isStageError = true;
  e.errType = type || 'unknown';
  return e;
}

function threadLabel(t) {
  var i = threadOrder.indexOf(t.id);
  return 'Luồng ' + (i >= 0 ? (i + 1) : '?');
}

function shortMsg(s, n) {
  s = String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim();
  n = n || 200;
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// Lỗi key dùng CHUNG cho mọi luồng -> banner đỏ toàn trang (lưu trong RAM,
// tự hết khi kiểm tra key thành công hoặc có 1 lượt cào thành công).
var keyAlert = null;
function setKeyAlert(msg) { keyAlert = { message: msg, at: new Date().toISOString() }; }
function clearKeyAlert() { keyAlert = null; }

// Phân loại lỗi từ tín hiệu thật của API đối tác. Trả { type, message } với
// type: 'cookie' | 'key' | 'quota' | 'network' | 'unknown' — hoặc null nếu
// KHÔNG phải lỗi. o = { httpStatus, data, rawText, listLen, netError }
function classifyPartnerError(t, o) {
  var label = threadLabel(t);
  if (o.netError) {
    return {
      type: 'network',
      message: 'Không gọi được API đối tác (mạng hoặc máy chủ của họ): ' + shortMsg(o.netError, 120) +
        ' — ' + label + ' đã dừng ở khâu cào, tiến độ đã lưu. Thử bấm "Chạy tiếp" sau ít phút.'
    };
  }
  var status = o.httpStatus || 0;
  var data = (o.data && typeof o.data === 'object') ? o.data : null;
  var apiMsg = data ? (data.message || data.error || '') : '';
  var summary = (data && data.summary && typeof data.summary === 'object') ? data.summary : null;
  var low = String(apiMsg || '').toLowerCase();

  // 1) API key sai / hết hạn (dùng chung -> còn hiện banner toàn trang)
  if (status === 401 || status === 403) {
    return {
      type: 'key',
      message: 'API key không hợp lệ hoặc đã hết hạn (API đối tác trả HTTP ' + status +
        (apiMsg ? ': ' + shortMsg(apiMsg, 120) : '') +
        '). Key dùng chung cho mọi luồng — kiểm tra lại key ở mục 1, bấm Lưu cấu hình rồi bấm "Chạy tiếp" trong ' + label + '.'
    };
  }
  // 2) Hết hạn mức / quota
  if (/quota|hạn mức|limit|credits|exceeded|hết lượt|out of/.test(low)) {
    return {
      type: 'quota',
      message: 'Đã hết hạn mức cào của gói hôm nay (API đối tác báo: ' + shortMsg(apiMsg, 140) +
        '). ' + label + ' đã dừng ở khâu cào. Đợi qua ngày mới hoặc nâng gói rồi bấm "Chạy tiếp".'
    };
  }
  // 2a) Giới hạn luồng đồng thời của API key (HTTP 429)
  if (status === 429) {
    return {
      type: 'quota',
      message: 'API key đang vượt giới hạn luồng chạy đồng thời của đối tác (HTTP 429' +
        (apiMsg ? ': ' + shortMsg(apiMsg, 140) : '') + '). Giới hạn tính theo KEY dùng chung — Luồng khác/tool khác/máy khác dùng cùng key cũng tính vào, không riêng ' + label +
        '. ' + label + ' đã dừng ở khâu cào, tiến độ đã lưu — chờ ít phút hoặc giảm song song rồi bấm "Chạy tiếp".'
    };
  }
  // 2b) Shopee gate 418: cổng chống bot chặn tìm kiếm trên phiên/IP này.
  // Không phải cookie hết hạn — chờ gate nhả, đăng nhập lại lấy cookie
  // mới, giảm song song/độ sâu, hoặc gắn proxy đổi IP.
  if (/gate\s*418|\b418\b/.test(low)) {
    return {
      type: 'gate',
      message: 'Shopee đang chặn tìm kiếm (gate 418) trên phiên/IP của ' + label +
        ' — đây là cổng chống bot, không phải cookie hết hạn. ' + label +
        ' đã dừng ở khâu cào, tiến độ đã lưu. Cách xử lý: chờ 30–60 phút rồi bấm "Chạy tiếp"; hoặc đăng nhập lại Shopee bằng trình duyệt, tìm kiếm thử vài từ rồi lấy cookie mới dán vào; giảm Từ khóa cào song song xuống 3–5 và Số trang cào xuống Trang 1–3; có proxy thì gắn dạng cookie | host:port:user:pass để đổi IP.'
    };
  }
  // 3) Cookie hết hạn / không hợp lệ
  var cookieSignal =
    /cookie|login|đăng nhập|session|unauthor|token expired|invalid cookie/.test(low) ||
    (summary && summary.cookies_loaded === 0) ||
    (summary && Number(summary.blocked_attempts) > 0 && o.listLen === 0);
  if (cookieSignal) {
    var detail = '';
    if (summary) {
      detail = ' (API nạp được ' + (summary.cookies_loaded == null ? '?' : summary.cookies_loaded) +
        ' cookie, blocked_attempts=' + (summary.blocked_attempts == null ? '?' : summary.blocked_attempts) + ')';
    }
    return {
      type: 'cookie',
      message: 'Cookie của ' + label + ' đã hết hạn hoặc không hợp lệ' + detail +
        (apiMsg ? ' — API báo: ' + shortMsg(apiMsg, 120) : '') +
        '. Đăng nhập lại Shopee trên trình duyệt, lấy cookie mới dán vào ' + label +
        ' rồi bấm "Chạy tiếp". Các luồng khác không bị ảnh hưởng.'
    };
  }
  // 4) Lỗi còn lại: hiện NGUYÊN thông điệp gốc của API + HTTP status
  if (status >= 400 || (data && data.success === false)) {
    return {
      type: 'unknown',
      message: 'API đối tác trả lỗi HTTP ' + status +
        (apiMsg ? ': ' + shortMsg(apiMsg, 200) : (o.rawText ? ': ' + shortMsg(o.rawText, 200) : '')) +
        '. ' + label + ' đã dừng ở khâu cào, tiến độ đã lưu — xử lý xong thì bấm "Chạy tiếp".'
    };
  }
  return null;
}

// Tách chuỗi cookie của 1 luồng thành mảng các dòng "cookie | proxy"
function threadCookies(t) {
  var out = [];
  String(t.cookie || '').split(/\r?\n/).forEach(function (s) {
    s = s.trim();
    if (s) out.push(s);
  });
  return out;
}

// Gọi POST /api/partner/search-products 1 lần. Trả { httpStatus, data, rawText }
// hoặc ném lỗi mạng/timeout (AbortError) để nơi gọi phân loại.
// Nút Dừng phải dừng NGAY: hủy mọi request cào/check đang bay của luồng
// (trước đây chỉ ngừng phóng việc mới và CHỜ request đang bay xong —
// cào song song 10 từ khóa Trang 5 thì mỗi request vài phút, bấm dừng
// trông như không có tác dụng). Từ khóa/link bị hủy KHÔNG ghi lỗi,
// không ghi sổ — Chạy tiếp sẽ làm lại đúng phần chưa xong.
function abortThreadRequests(t) {
  if (!t || !t.abortCtrls) return;
  t.abortCtrls.forEach(function (c) { try { c.abort(); } catch (e) {} });
}

var partnerActive = 0;
var partnerWaiters = [];
function partnerAcquire(t) {
  return new Promise(function (resolve) {
    function tryGo() {
      if (t && t.stopRequested) { resolve(false); return; }
      if (partnerActive < 4) { partnerActive++; resolve(true); return; }
      partnerWaiters.push(tryGo);
    }
    tryGo();
  });
}
function partnerRelease() {
  partnerActive = Math.max(0, partnerActive - 1);
  var next = partnerWaiters.shift();
  if (next) next();
}

async function callSearchProducts(apiKey, payload, timeoutMs, t) {
  var acquired = await partnerAcquire(t);
  if (!acquired) { var e0 = new Error('stopped'); e0.name = 'AbortError'; throw e0; }
  try {
    return await callSearchProductsOnce(apiKey, payload, timeoutMs, t);
  } finally {
    partnerRelease();
  }
}

async function callSearchProductsOnce(apiKey, payload, timeoutMs, t) {
  var ctrl = new AbortController();
  if (t && t.abortCtrls) t.abortCtrls.add(ctrl);
  var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || PARTNER_TIMEOUT_MS);
  try {
    var res = await fetch(PARTNER_API + '/api/partner/search-products', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    var rawText = await res.text();
    var data = null;
    try { data = JSON.parse(rawText); } catch (e) { data = null; }
    return { httpStatus: res.status, data: data, rawText: rawText };
  } finally {
    clearTimeout(timer);
    if (t && t.abortCtrls) t.abortCtrls.delete(ctrl);
  }
}

// ------------------------- CÔNG ĐOẠN 1: CÀO (theo luồng) -------------------------

// Cào LẦN LƯỢT TỪNG TỪ KHÓA MỘT (mỗi từ khóa 1 request riêng) để:
//  - UI hiện được tiến độ thật: đang cào từ khóa thứ mấy, đã lấy bao nhiêu
//    SP, đã cào bao nhiêu trang (giống các tool mẫu của người dùng);
//  - sau MỖI từ khóa xong là cộng dồn + LƯU ĐĨA NGAY — lỗi/tắt máy ở từ
//    khóa thứ k thì Chạy tiếp chỉ cào tiếp từ từ khóa k, KHÔNG cào lại
//    các từ khóa đã xong (perKeyword[kw].done === true).
async function stageCrawlApi(t) {
  var state = t.state;
  var apiKey = String(localConfig.apiKey || '').trim();
  if (!apiKey) {
    throw stageError('CHƯA NHẬP API KEY đối tác. Hãy nhập API key ở mục "1) Kết nối API đối tác", bấm Lưu cấu hình, rồi bấm "Chạy tiếp" trong ' + threadLabel(t) + '.', 'key');
  }
  var cookies = threadCookies(t);
  if (!cookies.length) {
    throw stageError('CHƯA DÁN COOKIE Shopee cho ' + threadLabel(t) + '. Hãy dán cookie vào cụm ' + threadLabel(t) + ', bấm Lưu cấu hình, rồi bấm "Chạy tiếp".', 'cookie');
  }
  // Chuẩn hoá cả ở đây: state phiên cũ còn mức SP cũ (vd 600) -> di trú
  // thành mức trang thật cùng nhãn (72 = Trang 3) trước khi gửi API.
  var mpRaw = validMaxProducts(state.input.maxProducts || t.maxProducts, '72');
  var maxProducts = (mpRaw === 'max') ? 'max' : Number(mpRaw);

  // Danh sách từ khóa của phiên — bỏ trùng, giữ thứ tự nhập. Vòng lặp
  // ⚡ Tự động cộng thêm từ khóa các vòng vào autoLoop.keywords (không
  // đụng ô nhập tay, trần tổng 400); chạy tay thường vẫn tối đa 20.
  var keywords = [], kwSeen = {};
  var kwSource = (state.input.keywords || []).slice(0, 20);
  if (state.autoLoop && Array.isArray(state.autoLoop.keywords)) {
    kwSource = kwSource.concat(state.autoLoop.keywords).slice(0, 400);
  }
  kwSource.forEach(function (kw) {
    if (!kwSeen[kw]) { kwSeen[kw] = true; keywords.push(kw); }
  });

  // ---- Chuẩn hoá bộ tích lũy cào (tương thích state cũ / phiên chạy tiếp) ----
  var cr = state.crawl;
  if (!cr.perKeyword || typeof cr.perKeyword !== 'object') cr.perKeyword = {};
  if (!Array.isArray(cr.products)) cr.products = [];
  if (typeof cr.totalRaw !== 'number') cr.totalRaw = 0;
  if (typeof cr.pagesFetched !== 'number') cr.pagesFetched = 0;
  if (typeof cr.pagesReported !== 'number') cr.pagesReported = 0;
  cr.totalKeywords = keywords.length;
  cr.startedAt = new Date().toISOString();
  if (!cr._acc || typeof cr._acc !== 'object') {
    cr._acc = { fieldsSeen: {}, missingUnion: {}, noUrl: 0, noComm: 0, threadsUsed: null, cookiesLoaded: null, httpStatus: null };
  }
  var acc = cr._acc;
  var doneCount = 0;
  keywords.forEach(function (kw) { if (cr.perKeyword[kw] && cr.perKeyword[kw].done) doneCount++; });

  // ---- CÀO SONG SONG NHIỀU TỪ KHÓA (bản -13) ----
  // Mỗi từ khóa giữ RIÊNG 1 "xô" SP đã map (perKeyword[kw].items);
  // cr.products là bản GỘP dựng lại XÁC ĐỊNH theo thứ tự danh sách từ
  // khóa gốc (KHÔNG theo thứ tự hoàn thành) — kết quả giữa các lần chạy
  // không xáo trộn. State do bản cũ lưu (từ khóa đã xong nhưng chưa có
  // items) được gom vào xô _legacyItems đặt TRƯỚC mọi xô từ khóa: bản
  // cũ cào tuần tự nên các từ khóa đã xong luôn là 1 tiền tố của danh
  // sách, thứ tự gộp giữ nguyên y hệt.
  var parallelN = crawlConcurrency(t);
  var hasDoneNoItems = keywords.some(function (kw) {
    var rec = cr.perKeyword[kw];
    return rec && rec.done && !Array.isArray(rec.items);
  });
  if (hasDoneNoItems && !Array.isArray(cr._legacyItems)) {
    cr._legacyItems = cr.products.slice();
    keywords.forEach(function (kw) {
      var rec = cr.perKeyword[kw];
      if (rec && rec.done && !Array.isArray(rec.items)) rec.items = null; // SP đã nằm trong _legacyItems
    });
  }
  function rebuildProducts() {
    var seenUrls = {};
    var out = [];
    function eat(items) {
      (items || []).forEach(function (p) {
        if (p && p.url && !seenUrls[p.url]) { seenUrls[p.url] = true; out.push(p); }
      });
    }
    if (Array.isArray(cr._legacyItems)) eat(cr._legacyItems);
    keywords.forEach(function (kw) {
      var rec = cr.perKeyword[kw];
      if (rec && rec.done && Array.isArray(rec.items)) eat(rec.items);
    });
    cr.products = out;
  }
  if (hasDoneNoItems) rebuildProducts();

  // Response gốc: tích lũy theo từng từ khóa vào cùng 1 file của luồng.
  // Phiên mới tinh (chưa có từ khóa nào xong, chưa có SP) -> bắt đầu file mới;
  // phiên chạy tiếp -> đọc lại file cũ để nối tiếp.
  var rawResponses = [];
  if (doneCount > 0 || cr.products.length > 0) {
    try {
      var oldRaw = JSON.parse(fs.readFileSync(rawFileFor(t.id), 'utf8'));
      if (oldRaw && Array.isArray(oldRaw.responses)) rawResponses = oldRaw.responses;
    } catch (e) { rawResponses = []; }
  }
  function saveRawFile() {
    try {
      fs.writeFileSync(rawFileFor(t.id), JSON.stringify({
        at: new Date().toISOString(), mode: 'per-keyword', maxProducts: maxProducts,
        responses: rawResponses
      }, null, 1), 'utf8');
    } catch (e) { console.error('Lỗi lưu last-api-raw:', e.message); }
  }
  function refreshApiInfo(httpStatus) {
    cr.apiInfo = {
      at: new Date().toISOString(), httpStatus: httpStatus,
      rawCount: cr.totalRaw, keptCount: cr.products.length, noUrl: acc.noUrl,
      fieldsSeen: Object.keys(acc.fieldsSeen).sort(),
      missingFields: Object.keys(acc.missingUnion),
      threadsUsed: acc.threadsUsed,
      cookiesLoaded: acc.cookiesLoaded,
      pagesFetched: cr.pagesFetched,
      rawFile: 'state/last-api-raw-' + t.id + '.json'
    };
  }

  if (doneCount === 0) {
    addLog(t, 'Đã nạp ' + cookies.length + ' cookie = tối đa ' + cookies.length + ' luồng cào song song.');
    if (parallelN > 1) {
      addLog(t, 'Cào THẬT qua API đối tác: ' + keywords.length + ' từ khóa — cào SONG SONG tối đa ' + parallelN + ' từ khóa cùng lúc (maxProducts=' + maxProducts + '/từ khóa, sortBy=sales, checkCommission=true). Xong từ khóa nào lưu đĩa ngay từ khóa đó.');
    } else {
      addLog(t, 'Cào THẬT qua API đối tác: ' + keywords.length + ' từ khóa — gọi LẦN LƯỢT từng từ khóa một (maxProducts=' + maxProducts + '/từ khóa, sortBy=sales, checkCommission=true). Xong từ khóa nào lưu đĩa ngay từ khóa đó.');
    }
  } else {
    addLog(t, 'Chạy tiếp khâu cào: đã xong ' + doneCount + '/' + keywords.length + ' từ khóa từ trước — chỉ cào tiếp các từ khóa còn lại, không cào lại.');
  }
  saveThreadState(t);

  // Cào 1 từ khóa: gọi API → lưu response gốc → map vào "xô" riêng của
  // từ khóa → dựng lại bản gộp theo thứ tự gốc → lưu đĩa ngay. Lỗi đã
  // phân loại NÉM ra ngoài; pool hứng lại, dừng phóng từ khóa mới, chờ
  // các request đang bay hoàn thành rồi mới kết thúc khâu ở trạng thái
  // lỗi (đúng ngữ nghĩa "lỗi ở đâu dừng ở đó").
  async function crawlOneKeyword(ki) {
    var kw = keywords[ki];
    var kwCtx = ' (lỗi khi cào từ khóa "' + kw + '" — từ khóa ' + (ki + 1) + '/' + keywords.length +
      (parallelN > 1
        ? '. Các từ khóa đã xong vẫn được lưu đĩa; bấm "Chạy tiếp" để cào tiếp các từ khóa chưa xong.)'
        : '. Các từ khóa trước đã cào xong và đã lưu đĩa; bấm "Chạy tiếp" để cào tiếp từ từ khóa này.)');
    var r;
    var kwStartedAt = Date.now();
    try {
      var freshCookies = threadCookies(t);
      if (freshCookies.length && freshCookies.join('\n') !== cookies.join('\n')) {
        cookies = freshCookies;
        addLog(t, '🍪 Cookie của ' + threadLabel(t) + ' vừa được thay (' + cookies.length + ' cookie) — các từ khóa tiếp theo dùng cookie mới ngay.');
        saveThreadState(t);
      }
      for (var attempt429 = 0; ; attempt429++) {
        r = await callSearchProducts(apiKey, {
          country: 'sg',
          keywords: [kw],
          cookies: cookies,
          maxProducts: maxProducts,
          sortBy: 'sales',
          checkCommission: true,
          onlyWithCommission: false
        }, PARTNER_TIMEOUT_MS, t);
        if (r.httpStatus !== 429 || attempt429 >= 8 || t.stopRequested) break;
        addLog(t, '⏳ API đối tác báo quá giới hạn luồng đồng thời (HTTP 429) ở từ khóa "' + kw + '" — chờ 8 giây rồi thử lại (lần ' + (attempt429 + 1) + '/8), không dừng Luồng.');
        saveThreadState(t);
        await new Promise(function (res2) { setTimeout(res2, 8000); });
        if (t.stopRequested) throw { stopped: true };
      }
    } catch (e) {
      if (t.stopRequested) throw { stopped: true };
      var netMsg = (e && e.name === 'AbortError')
        ? 'quá thời gian chờ — API đối tác không phản hồi (timeout ' +
          (PARTNER_TIMEOUT_MS >= 60000 ? Math.round(PARTNER_TIMEOUT_MS / 60000) + ' phút' : Math.round(PARTNER_TIMEOUT_MS / 1000) + ' giây') + ')'
        : ((e && e.message) || String(e));
      var ce0 = classifyPartnerError(t, { netError: netMsg });
      addLog(t, '✘ Lỗi khâu cào [' + ce0.type + '] ở từ khóa "' + kw + '": ' + ce0.message);
      throw stageError(ce0.message + kwCtx, ce0.type);
    }
    var httpStatus = r.httpStatus, data = r.data, rawText = r.rawText;

    // Lưu NGUYÊN VĂN response của từ khóa này (chỉ chứa phần API TRẢ VỀ —
    // không chứa API key, không chứa cookie).
    rawResponses = rawResponses.filter(function (x) { return x.keyword !== kw; });
    rawResponses.push({
      keyword: kw, httpStatus: httpStatus, at: new Date().toISOString(),
      response: (data !== null ? data : rawText.slice(0, 5000))
    });
    saveRawFile();

    if (data === null) {
      var msgNull = 'API đối tác trả HTTP ' + httpStatus + ' nhưng dữ liệu không đọc được (không phải JSON): ' +
        shortMsg(rawText, 160) + '. Response gốc đã lưu ở state/last-api-raw-' + t.id + '.json.';
      addLog(t, '✘ Lỗi khâu cào [unknown] ở từ khóa "' + kw + '": ' + msgNull);
      throw stageError(msgNull + kwCtx, 'unknown');
    }

    var list = findProductArray(data);
    var ce = classifyPartnerError(t, {
      httpStatus: httpStatus, data: data, rawText: rawText,
      listLen: list ? list.length : 0
    });
    if (ce) {
      if (ce.type === 'key') setKeyAlert(ce.message);
      addLog(t, '✘ Lỗi khâu cào [' + ce.type + '] ở từ khóa "' + kw + '": ' + ce.message);
      throw stageError(ce.message + kwCtx, ce.type);
    }
    if (!list) {
      var msgFmt = 'API trả về HTTP ' + httpStatus + ' nhưng KHÔNG tìm thấy danh sách sản phẩm trong response. Response gốc đã lưu ở state/last-api-raw-' + t.id + '.json — hãy gửi file đó lại để đối chiếu format thật của API.';
      addLog(t, '✘ Lỗi khâu cào [unknown] ở từ khóa "' + kw + '": ' + msgFmt);
      throw stageError(msgFmt + kwCtx, 'unknown');
    }
    clearKeyAlert(); // có 1 lượt cào thành công -> key chắc chắn còn dùng được

    // Map SP của từ khóa này vào "xô" RIÊNG của nó (khử trùng trong
    // nội bộ từ khóa), rồi dựng lại bản gộp theo thứ tự từ khóa gốc.
    var beforeCount = cr.products.length;
    var kwItems = [];
    var kwSeen = {};
    list.forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      Object.keys(raw).forEach(function (k) { acc.fieldsSeen[k] = true; });
      var m = mapApiProduct(raw);
      m.missing.forEach(function (f) { acc.missingUnion[f] = true; });
      if (m.product._commNote === 'không có hoa hồng') acc.noComm++;
      if (!m.product.url) { acc.noUrl++; return; }
      if (!kwSeen[m.product.url]) { kwSeen[m.product.url] = true; kwItems.push(m.product); }
    });
    var apiSummary = (data.summary && typeof data.summary === 'object') ? data.summary : null;
    var kwPages = (apiSummary && typeof apiSummary.pages_fetched === 'number') ? apiSummary.pages_fetched
      : (apiSummary && apiSummary.pages_fetched != null && !isNaN(Number(apiSummary.pages_fetched)) ? Number(apiSummary.pages_fetched) : null);
    if (apiSummary) {
      if (apiSummary.threads_used !== undefined && apiSummary.threads_used !== null) acc.threadsUsed = apiSummary.threads_used;
      if (apiSummary.cookies_loaded !== undefined && apiSummary.cookies_loaded !== null) acc.cookiesLoaded = apiSummary.cookies_loaded;
    }
    cr.totalRaw += list.length;
    if (kwPages !== null) { cr.pagesFetched += kwPages; cr.pagesReported++; }
    cr.perKeyword[kw] = { count: list.length, pages: kwPages, done: true, items: kwItems };
    recordUsedKeyword(kw); // sổ từ khóa đã dùng: 30 ngày không gọi lại khi tự động tạo
    rebuildProducts();
    // Lọc 3 tầng NGAY khi từ khóa này cào xong, không chờ cào hết mọi
    // từ khóa (người dùng chốt 2026-12-17): phễu lọc cập nhật dần theo
    // từng từ khóa; lọc chốt (done) vẫn chạy lại khi cào xong toàn bộ.
    if (state.input) { stageFilter(t, { partial: true }); enqueueIncrementalCheck(t); }
    var added = cr.products.length - beforeCount;
    acc.httpStatus = httpStatus;
    refreshApiInfo(httpStatus);
    addLog(t, 'Từ khóa "' + kw + '": +' + added + ' SP (' + (kwPages === null ? '?' : kwPages) + ' trang, ' +
      Math.round((Date.now() - kwStartedAt) / 1000) + ' giây)' +
      (list.length !== added ? ' — API trả ' + list.length + ' SP, đã trùng/bỏ ' + (list.length - added) + ' SP' : '') +
      '. Tổng đã lấy: ' + cr.products.length + ' SP, ' + cr.pagesFetched + ' trang' +
      (state.filter && state.filter.funnel ? ', qua lọc 3 tầng: ' + state.filter.funnel.afterType + ' SP.' : '.'));
    var rIdx = (cr.runningKeywords || []).indexOf(kw);
    if (rIdx !== -1) cr.runningKeywords.splice(rIdx, 1);
    cr.currentKeyword = (cr.runningKeywords && cr.runningKeywords[0]) || null;
    saveThreadState(t);
  }

  // ---- Pool: tối đa parallelN từ khóa chạy đồng thời ----
  // 1 từ khóa lỗi → NGỪNG phóng từ khóa mới; request đang bay được
  // phép hoàn thành và lưu kết quả; xong xuôi mới ném lỗi đầu tiên.
  // Nút Dừng: hủy NGAY request đang bay (abortThreadRequests) + không
  // phóng thêm — dừng trong vài giây, từ khóa bị hủy không ghi lỗi/sổ.
  // Từ khóa CẤM CÀO: không gọi API, không ghi sổ đã dùng — chỉ ghi nhật
  // ký. Không đánh dấu done: nếu người dùng gỡ cụm cấm rồi Chạy tiếp,
  // từ khóa đó sẽ được cào bình thường.
  var bannedKws = keywords.filter(function (kw) {
    return !(cr.perKeyword[kw] && cr.perKeyword[kw].done) && isBannedKeyword(kw);
  });
  if (bannedKws.length) {
    addLog(t, '🚫 Bỏ qua ' + bannedKws.length + ' từ khóa thuộc danh sách cấm cào: ' + bannedKws.join(', ') + '.');
  }
  cr.totalKeywords = keywords.length - bannedKws.length;
  var pendingIdx = [];
  keywords.forEach(function (kw2, i2) {
    if (!(cr.perKeyword[kw2] && cr.perKeyword[kw2].done) && !isBannedKeyword(kw2)) pendingIdx.push(i2);
  });
  cr.runningKeywords = [];
  var firstErr = null;
  if (pendingIdx.length) {
    await new Promise(function (resolvePool) {
      var activeCount = 0;
      function maybeResolve() {
        if (activeCount === 0 && (firstErr || t.stopRequested || !pendingIdx.length)) resolvePool();
      }
      function step() {
        if (firstErr || t.stopRequested || !pendingIdx.length) { maybeResolve(); return; }
        launch();
      }
      // Phóng request GIÃN CÁCH 1 giây/lượt thay vì bắn ồ ạt cùng lúc:
      // 10 request tìm kiếm đồng thời trên 1 cookie là kiểu dễ bị Shopee
      // gate 418 nhất (tool cào lần lượt từng từ thường không dính).
      var launchTimer = null;
      function launch() {
        if (firstErr || t.stopRequested || !pendingIdx.length || activeCount >= parallelN) { maybeResolve(); return; }
        var ki2 = pendingIdx.shift();
        activeCount++;
        cr.currentIndex = ki2 + 1;
        if (!Array.isArray(cr.runningKeywords)) cr.runningKeywords = [];
        cr.runningKeywords.push(keywords[ki2]);
        cr.currentKeyword = cr.runningKeywords[0];
        saveThreadState(t);
        crawlOneKeyword(ki2).then(function () {
          activeCount--;
          step();
        }, function (err) {
          activeCount--;
          if (!firstErr) firstErr = err;
          step();
        });
        if (pendingIdx.length && activeCount < parallelN && !firstErr && !t.stopRequested) {
          launchTimer = setTimeout(launch, 1000);
        }
        maybeResolve();
      }
      launch();
    });
  }
  cr.runningKeywords = [];
  cr.currentKeyword = null;
  saveThreadState(t);
  if (t.stopRequested) throw { stopped: true };
  if (firstErr) throw firstErr;

  // ---- Mọi từ khóa đã xong -> chốt khâu cào + nhật ký tổng kết như trước ----
  cr.done = true;
  // Cào vừa bổ sung SP mới (vd: Lọc luôn phần đã cào -> Cào phần còn
  // thiếu): tập đã lọc/check cũ không còn bao phủ toàn bộ SP nữa, nên
  // hạ cờ done của lọc + check (GIỮ nguyên kết quả check theo URL) để
  // Chạy tiếp lọc + check lại trên tổng mới, không chốt Hoàn tất với
  // file cũ thiếu SP của các từ khóa cào bổ sung.
  if (state.filter.done || state.check.done) {
    state.filter.done = false;
    state.check.done = false;
  }
  cr.currentKeyword = null;
  cr.currentIndex = keywords.length;
  cr.note = parallelN > 1
    ? 'Cào qua API đối tác — song song tối đa ' + parallelN + ' từ khóa (mỗi từ khóa 1 lượt gọi, xong từ nào lưu ngay từ đó).'
    : 'Cào qua API đối tác — lần lượt từng từ khóa (mỗi từ khóa 1 lượt gọi, xong từ nào lưu ngay từ đó).';
  refreshApiInfo(acc.httpStatus);
  var missingFields = Object.keys(acc.missingUnion);
  addLog(t, 'Cào xong ' + keywords.length + ' từ khóa: API trả tổng ' + cr.totalRaw + ' sản phẩm thô (' + cr.pagesFetched + ' trang) → giữ ' + cr.products.length + ' sau khử trùng theo url' + (acc.noUrl ? ' (bỏ ' + acc.noUrl + ' SP không dựng được url)' : '') + '.');
  if (acc.threadsUsed !== null && acc.threadsUsed !== undefined) {
    addLog(t, 'API đối tác báo: đã dùng ' + acc.threadsUsed + ' luồng cào' +
      (acc.cookiesLoaded !== null && acc.cookiesLoaded !== undefined ? ' (nạp thành công ' + acc.cookiesLoaded + ' cookie)' : '') +
      ' — đã gửi ' + cookies.length + ' cookie.');
  }
  if (missingFields.length) {
    addLog(t, '⚠ API THIẾU trường chuẩn: ' + missingFields.join(', ') + ' — SP thiếu trường nào sẽ KHÔNG qua được tầng lọc của trường đó (không tự điền 0). Response gốc: state/last-api-raw-' + t.id + '.json.');
  } else {
    addLog(t, 'API trả đủ 5/5 trường chuẩn: name, url, historical_sold, product_type, commission_amount.');
  }
  addLog(t, 'Ánh xạ theo format thật của API: historical_sold ← "sold" (lũy kế), product_type ← shop_location ("SG" = Nội địa, còn lại = Ngoài nước (CB)), commission_amount = giá × seller_commission_rate/100 (hoa hồng thực nhận — chỉ phần shop trả).');
  if (acc.noComm) addLog(t, 'Lưu ý: ' + acc.noComm + ' SP không có hoa hồng → commission_amount = 0 (ghi chú trong bảng kết quả).');
  saveThreadState(t);
}

// ------------------------- CÔNG ĐOẠN 2: LỌC 3 TẦNG (AND, đúng thứ tự) -------------------------

function stageFilter(t, opts) {
  var partial = !!(opts && opts.partial);
  var state = t.state;
  var minSold = Number(state.input.minSold) || 0;
  var minComm = Number(state.input.minCommission) || 0;
  var type = state.input.productType || 'Cả hai';
  var all = state.crawl.products;
  // SP THIẾU dữ liệu (null) ở trường nào thì KHÔNG qua được tầng lọc của trường
  // đó — tuyệt đối không coi null là 0 rồi cho qua/chặn lặng lẽ.
  var missingSold = 0, missingComm = 0, missingType = 0;
  all.forEach(function (p) { if (p.historical_sold === null || p.historical_sold === undefined) missingSold++; });
  var afterSold = all.filter(function (p) {
    return p.historical_sold !== null && p.historical_sold !== undefined && Number(p.historical_sold) >= minSold;
  });
  afterSold.forEach(function (p) { if (p.commission_amount === null || p.commission_amount === undefined) missingComm++; });
  var afterComm = afterSold.filter(function (p) {
    return p.commission_amount !== null && p.commission_amount !== undefined && Number(p.commission_amount) >= minComm;
  });
  afterComm.forEach(function (p) { if (!p.product_type) missingType++; });
  var afterType = afterComm.filter(function (p) {
    return type === 'Cả hai' || p.product_type === type;
  });
  state.filter = {
    done: !partial,
    funnel: {
      total: all.length,
      afterSold: afterSold.length,
      afterComm: afterComm.length,
      afterType: afterType.length,
      missingSold: missingSold,
      missingComm: missingComm,
      missingType: missingType
    },
    products: afterType
  };
  if (!partial && missingSold) addLog(t, 'Lọc: ' + missingSold + ' SP THIẾU historical_sold → không qua tầng 1 (nguồn dữ liệu không trả trường này).');
  if (!partial && missingComm) addLog(t, 'Lọc: ' + missingComm + ' SP THIẾU commission_amount → không qua tầng 2.');
  if (!partial && missingType && type !== 'Cả hai') addLog(t, 'Lọc: ' + missingType + ' SP THIẾU product_type → không qua tầng 3.');
  saveThreadState(t);
}

// ------------------------- CÔNG ĐOẠN 3: CHECK ẢNH (API thật) -------------------------

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function checkOne(t, url) {
  var lastErr = '';
  for (var attempt = 1; attempt <= CHECK_ATTEMPTS; attempt++) {
    if (t && t.stopRequested) return { stopped: true };
    var ctrl = new AbortController();
    var timedOut = false;
    if (t && t.abortCtrls) t.abortCtrls.add(ctrl);
    // Timeout tính tới khi đọc xong body, không chỉ tới lúc server trả
    // header: header về nhanh mà body treo thì vẫn phải hủy đúng hạn, và
    // nút Dừng hủy được cả lúc đang đọc body (ctrl còn đăng ký tới cuối).
    var timer = setTimeout(function () { timedOut = true; ctrl.abort(); }, CHECK_TIMEOUT_MS);
    try {
      var res = await fetch(IMAGE_API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ urls: [url], cookie: '', delay: 0.3 }),
        signal: ctrl.signal
      });
      if (res.status === 400) {
        return { ok: false, network: false, error: 'URL không hợp lệ (HTTP 400)' };
      }
      var data = null;
      try { data = await res.json(); } catch (e) {
        if (timedOut || (t && t.stopRequested)) throw e;
        data = null;
      }
      if (data) {
        var r = Array.isArray(data.results) ? data.results[0] : null;
        if (r && r.success) {
          var imgs = Array.isArray(r.product_images) ? r.product_images.map(function (v) {
            return v && (typeof v === 'string' ? v : (v.url || v.image || ''));
          }).filter(Boolean) : [];
          return {
            ok: true, network: false,
            image_count: Number(r.images_count) || imgs.length || 0,
            first_image: imgs[0] || '',
            title: r.product_name || '',
            description: r.product_description || ''
          };
        }
        if (r && !r.success) {
          return { ok: false, network: false, error: r.error || data.error || 'API báo link lỗi' };
        }
        lastErr = data.error || data.message || 'API không trả kết quả';
      } else {
        lastErr = 'API trả về dữ liệu không đọc được (HTTP ' + res.status + ')';
      }
    } catch (e) {
      if (t && t.stopRequested) return { stopped: true };
      lastErr = 'Lỗi mạng/timeout: ' + ((e && e.message) || e);
    } finally {
      clearTimeout(timer);
      if (t && t.abortCtrls) t.abortCtrls.delete(ctrl);
    }
    if (attempt < CHECK_ATTEMPTS) await sleep(1500);
  }
  return { ok: false, network: true, error: lastErr || 'Lỗi không rõ' };
}

// Kẹp giá trị song song về biên hợp lệ: số hữu hạn ngoài biên bị kẹp
// (0 -> 1, quá trần -> trần); không phải số -> giá trị dự phòng.
function clampCrawlConcurrency(v, fallback) {
  var n = Number(v);
  if (!isFinite(n)) return fallback;
  return Math.max(1, Math.min(CRAWL_CONCURRENCY_MAX, Math.floor(n)));
}
function clampCheckConcurrency(v, fallback) {
  var n = Number(v);
  if (!isFinite(n)) return fallback;
  return Math.max(1, Math.min(CHECK_CONCURRENCY_MAX, Math.floor(n)));
}

// Số từ khóa cào SONG SONG trong 1 luồng (1–20, mặc định 3 — luồng cũ
// chưa có trường này cũng mặc định 3; giá trị đã lưu cũ vẫn hợp lệ).
function crawlConcurrency(t) {
  if (!t.state.input || t.state.input.crawlConcurrency === undefined) return CRAWL_CONCURRENCY_DEFAULT;
  return clampCrawlConcurrency(t.state.input.crawlConcurrency, CRAWL_CONCURRENCY_DEFAULT);
}

// Số luồng check ảnh song song do người dùng chọn trong cụm luồng (1..50)
function checkConcurrency(t) {
  if (!t.state.input || t.state.input.checkConcurrency === undefined) return CHECK_CONCURRENCY_DEFAULT;
  return clampCheckConcurrency(t.state.input.checkConcurrency, CHECK_CONCURRENCY_DEFAULT);
}

// Tiêu chí "đạt" mức C: image_count >= 1 VÀ có mô tả sản phẩm
function classifyC(rec) {
  if (!rec.ok) return 'Không đạt: check ảnh lỗi — ' + (rec.error || 'không rõ');
  if (!(rec.image_count >= 1)) return 'Không đạt: sản phẩm không có ảnh nào';
  if (!String(rec.description || '').trim()) return 'Không đạt: không có mô tả sản phẩm';
  return 'Đạt';
}

// Check ảnh NGAY theo từng từ khóa (người dùng chốt 2026-12-17): khi 1 từ
// khóa cào xong + lọc xong, link qua lọc chưa check được đưa vào hàng đợi
// check chạy nền song song với các từ khóa còn đang cào, không chờ cào hết.
function enqueueIncrementalCheck(t) {
  var state = t.state;
  if (!state.input || t.stopRequested) return;
  if (!t._incCheck) t._incCheck = { queue: [], active: 0, checking: {}, waiters: [], checkedNew: 0, netFail: 0, netFailStop: false, gen: 0 };
  var q = t._incCheck;
  var gen = q.gen; // phiên hiện tại: Làm mới/chạy phiên mới tăng gen, worker của phiên cũ tự bỏ kết quả
  if (q.netFailStop) return; // API check ảnh đang lỗi mạng hàng loạt — chờ khâu check chính báo lỗi, không đốt thêm link thành lỗi
  var urls = state.filter.products.map(function (p) { return p.url; });
  var limit = Number(state.input.checkLimit) || 0;
  if (limit > 0) urls = urls.slice(0, limit);
  urls.forEach(function (u) {
    if (!state.check.results[u] && !q.checking[u] && q.queue.indexOf(u) === -1) q.queue.push(u);
  });
  var conc = checkConcurrency(t);
  while (q.active < conc && q.queue.length) {
    q.active++;
    (async function () {
      while (q.queue.length && !t.stopRequested && !q.netFailStop && q.gen === gen && t.state === state) {
        var url = q.queue.shift();
        if (state.check.results[url]) continue;
        q.checking[url] = true;
        var rec = await checkOne(t, url);
        delete q.checking[url];
        if (rec.stopped) break;
        // Phiên đã bị Làm mới/thay bằng phiên mới trong lúc check link này:
        // bỏ kết quả, không cộng checkedNew/netFail của phiên cũ vào phiên
        // mới (tránh kích hoạt check lại oan hoặc báo lỗi mạng check oan).
        if (q.gen !== gen || t.state !== state) break;
        var full = {
          image_count: rec.ok ? rec.image_count : 0,
          first_image: rec.ok ? rec.first_image : '',
          title: rec.ok ? rec.title : '',
          description: rec.ok ? rec.description : '',
          ok: !!rec.ok,
          error: rec.ok ? '' : (rec.error || ''),
          checkedAt: new Date().toISOString(),
          recheck_count: 0
        };
        full.ghi_chu = classifyC(full);
        state.check.results[url] = full;
        state.check.recheckArmed = true; // link mới đã check nền: còn nợ vòng tự check lại, giữ dấu trên đĩa qua Dừng/lỗi/restart
        q.checkedNew++; // stageCheck tính số này vào initialPending để vòng tự check lại link không đạt vẫn chạy dù check nền đã check hết
        if (rec.network) {
          q.netFail++;
          if (q.netFail >= MAX_CONSECUTIVE_NET_FAIL) q.netFailStop = true;
        } else {
          q.netFail = 0;
        }
        saveThreadState(t);
      }
      q.active--;
      if (!q.active) { // hết worker là báo xong, kể cả hàng đợi còn link do Dừng/lỗi mạng — không để stageCheck chờ vô hạn
        var w = q.waiters.splice(0);
        w.forEach(function (r) { r(); });
      }
      // Worker phiên cũ chiếm suất khiến phiên mới chưa phóng được worker:
      // nó vừa thoát thì phóng bù cho hàng đợi của phiên mới.
      if (q.gen !== gen && q.queue.length) enqueueIncrementalCheck(t);
    })();
  }
}
function waitIncrementalCheck(t) {
  var q = t._incCheck;
  if (!q || !q.active) return Promise.resolve();
  return new Promise(function (r) { q.waiters.push(r); });
}

async function stageCheck(t, opts) {
  var state = t.state;
  await waitIncrementalCheck(t); // chờ check nền theo từ khóa xong, tránh check trùng link đang bay
  var urls = state.filter.products.map(function (p) { return p.url; });
  var limit = Number(state.input.checkLimit) || 0;
  if (limit > 0) urls = urls.slice(0, limit);
  var pending = urls.filter(function (u) { return !state.check.results[u]; });
  var q = t._incCheck;
  if (q) q.queue.length = 0; // khâu check chính tiếp quản phần chưa check theo state, bỏ hàng đợi nền còn sót (Dừng/lỗi mạng)
  if (q && q.netFailStop && pending.length) {
    // Check nền đã dừng vì lỗi mạng liên tiếp: báo lỗi ở khâu check như
    // trước đây, phần chưa check giữ nguyên để Chạy tiếp check nốt —
    // không chốt Hoàn tất với link lỗi hàng loạt. checkedNew giữ lại
    // để lượt Chạy tiếp vẫn chạy vòng tự check lại link không đạt.
    q.netFailStop = false;
    q.netFail = 0;
    var doneNet = urls.length - pending.length;
    throw stageError(
      'API check ảnh không phản hồi ổn định (lỗi mạng liên tiếp ' + MAX_CONSECUTIVE_NET_FAIL +
      ' lần trong lúc check nền theo từ khóa). ' + threadLabel(t) + ' đã dừng ở khâu check ảnh — ' +
      'đã lưu ' + doneNet + '/' + urls.length + ' link đã check. Bấm "Chạy tiếp" để check tiếp phần còn lại, không check lại link đã xong.',
      'check');
  }
  if (q) { q.netFailStop = false; q.netFail = 0; }
  // Link check nền vừa check trong lượt chạy này cũng là "link mới" của
  // lượt này: tính vào initialPending để vòng tự check lại link không
  // đạt (>= 10 link, tối đa 5 lần/link) vẫn chạy kể cả khi check nền đã
  // check hết trước khi cào xong. Tiêu thụ xong thì xóa, lượt sau không
  // tự kích hoạt lại.
  var incNew = q ? (q.checkedNew || 0) : 0;
  if (q) q.checkedNew = 0;
  if (opts && opts.fromCheckTiep) {
    // ↻ Check tiếp: dấu link mới của check nền (kể cả worker nền vừa lưu
    // xong trong lúc stageCheck chờ ở trên) không kích hoạt vòng check
    // lại — chỉ link chính lượt Check tiếp này check mới tính.
    incNew = 0;
    state.check.recheckArmed = false;
  }
  // recheckArmed giữ qua Dừng/lỗi/restart: lượt trước đã check link mới
  // mà chưa chạy xong vòng tự check lại thì Chạy tiếp chạy nốt vòng đó,
  // kể cả khi không còn link chưa check nào (pending = 0).
  var initialPending = pending.length + incNew + (state.check.recheckArmed ? 1 : 0);
  if (initialPending > 0 && !state.check.recheckArmed) {
    state.check.recheckArmed = true;
    saveThreadState(t);
  }
  var isRetryRound = false;
  var idx = 0;
  var consecutiveNetFail = 0;
  var stageErr = null;

  async function worker() {
    while (idx < pending.length) {
      if (t.stopRequested) return;
      if (stageErr) return;
      var url = pending[idx++];
      var rec = await checkOne(t, url);
      if (rec.stopped) return; // bị hủy bởi nút Dừng — không lưu kết quả lỗi, Chạy tiếp check lại link này
      var full = {
        image_count: rec.ok ? rec.image_count : 0,
        first_image: rec.ok ? rec.first_image : '',
        title: rec.ok ? rec.title : '',
        description: rec.ok ? rec.description : '',
        ok: !!rec.ok,
        error: rec.ok ? '' : (rec.error || ''),
        checkedAt: new Date().toISOString()
      };
      full.ghi_chu = classifyC(full);
      // Đếm số lần link này đã được TỰ check lại (trần 5 lần/link, lưu
      // theo kết quả) để các lượt chạy sau không check lại vô hạn.
      var prevRec = state.check.results[url];
      full.recheck_count = ((prevRec && Number(prevRec.recheck_count)) || 0) + (isRetryRound ? 1 : 0);
      state.check.results[url] = full;
      saveThreadState(t); // LƯU NGAY TỪNG LINK — resume sẽ không check lại link này
      if (rec.network) {
        consecutiveNetFail++;
        if (consecutiveNetFail >= MAX_CONSECUTIVE_NET_FAIL) {
          var doneCount = Object.keys(state.check.results).length;
          stageErr = stageError(
            'API check ảnh không phản hồi ổn định (lỗi mạng liên tiếp ' + consecutiveNetFail +
            ' lần, gần nhất: ' + full.error + '). ' + threadLabel(t) + ' đã dừng ở khâu check ảnh — ' +
            'đã lưu ' + doneCount + '/' + urls.length + ' link đã check. Bấm "Chạy tiếp" để check tiếp phần còn lại, không check lại link đã xong.',
            'check');
          addLog(t, '✘ Lỗi khâu check ảnh [check]: ' + stageErr.message);
          return;
        }
      } else {
        consecutiveNetFail = 0;
      }
    }
  }

  var conc = checkConcurrency(t);
  async function runPending(label) {
    idx = 0;
    if (pending.length) addLog(t, label + pending.length + ' link, chạy ' + conc + ' luồng song song.');
    var workers = [];
    for (var i = 0; i < Math.min(conc, pending.length); i++) workers.push(worker());
    await Promise.all(workers);
  }
  await runPending('Check ảnh: ');
  // Tự check lại link KHÔNG ĐẠT tối đa 5 vòng (API check ảnh đôi khi trả
  // thiếu ảnh/mô tả nhất thời) — đạt rồi thì thôi, hết 5 vòng vẫn không
  // đạt mới chốt không đạt. Ba chốt chặn để không check lại vô hạn:
  //  - Chỉ chạy khi lượt này thật sự vừa check link mới (initialPending
  //    > 0): bấm "↻ Check tiếp" lúc không còn link chưa check thì không
  //    kích hoạt check lại, đúng nghĩa "check tiếp thôi".
  //  - Mỗi link tối đa 5 lần tự check lại TỔNG CỘNG (recheck_count lưu
  //    theo kết quả): cào bổ sung/lọc lại/vòng lặp tự động sau này cũng
  //    không check lại link cũ quá 5 lần.
  //  - Không xóa kết quả cũ trước khi check lại: kết quả mới ghi đè khi
  //    xong, nên bấm Dừng/mất điện giữa vòng check lại vẫn giữ kết quả
  //    cũ và số đã check không tụt xuống.
  for (var retryRound = 1; retryRound <= 5; retryRound++) {
    if (stageErr || t.stopRequested || !initialPending) break;
    var failed = urls.filter(function (u) {
      var r = state.check.results[u];
      return r && r.ghi_chu !== 'Đạt' && (Number(r.recheck_count) || 0) < 5;
    });
    if (failed.length < 10) break; // dưới 10 link không đạt thì không check lại
    pending = failed;
    isRetryRound = true;
    await runPending('↻ Check lại vòng ' + retryRound + '/5: ');
    isRetryRound = false;
  }

  if (stageErr) throw stageErr;
  if (!t.stopRequested) {
    state.check.done = true;
    state.check.recheckArmed = false; // vòng tự check lại đã chạy xong (hoặc dưới 10 link không đạt) — hết nợ
    saveThreadState(t);
  }
}


// ------------------------- CHẠY LẠI TỪNG BƯỚC — HÀM PHỤ TRỢ -------------------------
// Người dùng có thể sửa thông số ở phía trên rồi CHẠY LẠI RIÊNG 1 BƯỚC
// (Cào lại / Lọc lại / Check tiếp) mà không chạy lại tất cả. Mọi đếm
// "đã check x/y" đều tính trên TẬP LINK HIỆU LỰC hiện tại (SP qua lọc,
// cắt theo checkLimit) — kết quả check của link KHÔNG còn trong tập
// (sau khi lọc lại) thì không tính vào x/y và không vào file cuối nữa,
// nhưng VẪN ĐƯỢC GIỮ trong state.check.results theo URL để tái dùng nếu
// link đó quay lại tập ở lần lọc sau.

function effectiveCheckUrls(state) {
  if (!state.filter.products) return [];
  var urls = state.filter.products.map(function (p) { return p.url; });
  var limit = Number(state.input && state.input.checkLimit) || 0;
  if (limit > 0) urls = urls.slice(0, limit);
  return urls;
}

function countCheckedInSet(state) {
  var urls = effectiveCheckUrls(state), checked = 0, pass = 0;
  urls.forEach(function (u) {
    var r = state.check.results[u];
    if (r) { checked++; if (r.ghi_chu === 'Đạt') pass++; }
  });
  return { checked: checked, pass: pass, total: urls.length };
}

// Phiên còn nợ vòng tự check lại link không đạt không: dấu recheckArmed
// đang bật (lượt này đã check link mới, kể cả check nền theo từ khóa) VÀ
// còn từ 10 link không đạt chưa hết trần 5 lần check lại — đúng điều kiện
// stageCheck sẽ chạy vòng check lại. Trả số link không đạt còn check lại
// được (0 nếu không nợ).
function recheckDebtCount(state) {
  if (!state.check.recheckArmed) return 0;
  var failed = effectiveCheckUrls(state).filter(function (u) {
    var r = state.check.results[u];
    return r && r.ghi_chu !== 'Đạt' && (Number(r.recheck_count) || 0) < 5;
  });
  return failed.length >= 10 ? failed.length : 0;
}

// Đồng bộ cờ check.done theo độ bao phủ của tập hiện tại: check chỉ "done"
// khi MỌI link trong tập hiệu lực đều đã có kết quả VÀ không còn nợ vòng
// tự check lại. Thiếu vế sau thì "▶ Lọc luôn"/"↻ Lọc lại" chốt Hoàn tất
// ngay khi check nền đã check hết link (cào lỗi/dừng giữa chừng), vòng
// check lại link không đạt không bao giờ chạy dù dấu còn nợ đang bật.
// Trả true nếu done.
function syncCheckCompletion(t) {
  var c = countCheckedInSet(t.state);
  t.state.check.done = (t.state.filter.done && c.checked >= c.total && !recheckDebtCount(t.state));
  return t.state.check.done;
}

// Chốt hoàn tất phiên (dùng chung cho chạy thẳng, chạy tiếp và chạy lại
// từng bước khi bước cuối đã bao phủ đủ tập hiện tại).
function finishSession(t) {
  var state = t.state;
  state.runningStage = null;
  state.finished = true;
  state.finishedAt = new Date().toISOString();
  state.stage = 'done';
  state.errorType = '';
  if (state.startedAt) {
    addLog(t, 'Hoàn tất — tổng thời gian ' +
      fmtDurationVi(new Date(state.finishedAt).getTime() - new Date(state.startedAt).getTime()) + '.');
  } else {
    addLog(t, 'Hoàn tất.');
  }
  saveThreadState(t);
}

// ------------------------- ĐIỀU PHỐI DÂY CHUYỀN (theo luồng) -------------------------

async function runPipeline(t) {
  if (t.running) return;
  var state = t.state;
  t.running = true;
  t.stopRequested = false;
  state.stage = 'running';
  state.error = '';
  state.errorType = '';
  state.errorStage = null;
  addLog(t, 'Chạy dây chuyền (' + threadLabel(t) + ') — cào THẬT qua API đối tác viet69.phmax.vn.');
  saveThreadState(t);
  try {
    if (!state.crawl.done) {
      state.runningStage = 'crawl'; saveThreadState(t);
      await stageCrawlApi(t);
    }
    if (t.stopRequested) throw { stopped: true };
    if (!state.filter.done) {
      state.runningStage = 'filter'; saveThreadState(t);
      stageFilter(t);
    }
    if (t.stopRequested) throw { stopped: true };
    if (!state.check.done) {
      state.runningStage = 'check'; saveThreadState(t);
      await stageCheck(t);
    }
    if (t.stopRequested && !state.check.done) throw { stopped: true };
    finishSession(t);
  } catch (e) {
    state.runningStage = null;
    if (e && e.stopped) {
      state.stage = 'stopped';
    } else {
      state.stage = 'error';
      state.errorStage = inferErrorStage(t);
      state.error = (e && e.message) || String(e);
      state.errorType = (e && e.errType) || (state.errorStage === 'check' ? 'check' : 'unknown');
    }
    saveThreadState(t);
  } finally {
    t.running = false;
  }
}

function inferErrorStage(t) {
  if (!t.state.crawl.done) return 'crawl';
  if (!t.state.filter.done) return 'filter';
  if (!t.state.check.done) return 'check';
  return null;
}

// Chạy ĐÚNG 1 BƯỚC (cho các nút ↻ Cào lại / ↻ Lọc lại / ↻ Check tiếp) —
// cùng cơ chế ghi state/dừng/lỗi như runPipeline, nhưng dừng lại ngay sau
// bước đó và đánh dấu các bước phía sau theo đúng thực tế:
//  - Cào lại xong  -> stage 'stopped': chờ Lọc lại hoặc Chạy tiếp.
//  - Lọc lại xong  -> nếu tập mới đã có đủ kết quả check từ trước thì
//                     chốt Hoàn tất luôn; chưa đủ thì 'stopped' chờ check.
//  - Check xong    -> chốt Hoàn tất (finishSession).
async function runSingleStage(t, stageName) {
  if (t.running) return;
  var state = t.state;
  t.running = true;
  t.stopRequested = false;
  state.stage = 'running';
  state.error = '';
  state.errorType = '';
  state.errorStage = null;
  saveThreadState(t);
  try {
    if (stageName === 'crawl') {
      state.runningStage = 'crawl'; saveThreadState(t);
      await stageCrawlApi(t);
      if (t.stopRequested) throw { stopped: true };
      state.runningStage = null;
      state.stage = 'stopped';
      addLog(t, 'Cào xong phần còn thiếu: tổng ' + state.crawl.products.length + ' SP (sau gộp + khử trùng). Bấm "▶ Lọc luôn"/"↻ Lọc lại" hoặc "Chạy tiếp" để lọc + check ảnh trên tổng mới.');
      saveThreadState(t);
    } else if (stageName === 'filter' || stageName === 'filter-check') {
      state.runningStage = 'filter'; saveThreadState(t);
      stageFilter(t);
      state.runningStage = null;
      if (stageName === 'filter-check' && !syncCheckCompletion(t)) {
        state.runningStage = 'check'; saveThreadState(t);
        await stageCheck(t);
        if (t.stopRequested && !state.check.done) throw { stopped: true };
        finishSession(t);
      } else
      if (syncCheckCompletion(t)) {
        addLog(t, 'Lọc lại xong: ' + state.filter.products.length + ' SP qua lọc — mọi link trong tập mới đều đã có kết quả check ảnh từ trước nên không cần check lại.');
        if (t.stopRequested) throw { stopped: true };
        finishSession(t);
      } else {
        state.finished = false;
        state.finishedAt = null;
        state.stage = 'stopped';
        var cc = countCheckedInSet(state);
        var debt = recheckDebtCount(state);
        if (cc.checked >= cc.total && debt) {
          addLog(t, 'Lọc lại xong: ' + state.filter.products.length + ' SP qua lọc — mọi link đều đã có kết quả check, nhưng còn nợ vòng tự check lại ' + debt + ' link không đạt nên chưa chốt Hoàn tất. Bấm "Chạy tiếp" để chạy nốt vòng check lại (bấm "↻ Check tiếp" sẽ không kích hoạt check lại).');
        } else {
          addLog(t, 'Lọc lại xong: ' + state.filter.products.length + ' SP qua lọc — đã có kết quả check ' + cc.checked + '/' + cc.total + ' link (giữ nguyên, không check lại), còn ' + (cc.total - cc.checked) + ' link chưa check. Bấm "↻ Check tiếp" trong thẻ Check ảnh hoặc "Chạy tiếp" để check nốt.');
        }
        saveThreadState(t);
      }
    } else if (stageName === 'check') {
      // "↻ Check tiếp" chỉ check link chưa có kết quả: xóa dấu link mới
      // của check nền để không tự kích hoạt vòng check lại link không đạt.
      if (t._incCheck) { t._incCheck.checkedNew = 0; t._incCheck.netFailStop = false; t._incCheck.netFail = 0; }
      state.check.recheckArmed = false;
      state.runningStage = 'check'; saveThreadState(t);
      await stageCheck(t, { fromCheckTiep: true });
      if (t.stopRequested && !state.check.done) throw { stopped: true };
      finishSession(t);
    }
  } catch (e) {
    state.runningStage = null;
    if (e && e.stopped) {
      state.stage = 'stopped';
    } else {
      state.stage = 'error';
      state.errorStage = inferErrorStage(t);
      state.error = (e && e.message) || String(e);
      state.errorType = (e && e.errType) || (state.errorStage === 'check' ? 'check' : 'unknown');
    }
    saveThreadState(t);
  } finally {
    t.running = false;
  }
}

// ------------------------- SỔ TỪ KHÓA ĐÃ DÙNG (30 NGÀY) -------------------------
// Từ khóa đã cào thật được ghi vào state/used-keywords.json (dùng chung
// mọi Luồng trên máy này). Khi TỰ ĐỘNG tạo từ khóa (tab ⚡ Tự động, nút
// trong Luồng, vòng lặp đủ link final), demo tránh gọi lại các từ trong
// 30 ngày: vừa dặn Muse trong prompt, vừa lọc cứng kết quả trả về.
// Chạy tay bằng từ khóa đã dùng vẫn được (người dùng chủ đích) — chỉ ghi
// cảnh báo vào nhật ký.
var USED_KW_FILE = path.join(STATE_DIR, 'used-keywords.json');
var USED_KW_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
var usedKeywords = (function () {
  try {
    var u = JSON.parse(fs.readFileSync(USED_KW_FILE, 'utf8'));
    if (u && u.version === 1 && u.used && typeof u.used === 'object') return u;
  } catch (e) {}
  return { version: 1, used: {} };
})();
function saveUsedKeywords() {
  try {
    var tmp = USED_KW_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(usedKeywords, null, 1), 'utf8');
    fs.renameSync(tmp, USED_KW_FILE);
  } catch (e) { console.error('Lỗi lưu used-keywords.json:', e.message); }
}
function pruneUsedKeywords() {
  var cutoff = Date.now() - USED_KW_WINDOW_MS;
  var changed = false;
  Object.keys(usedKeywords.used).forEach(function (k) {
    if (!usedKeywords.used[k] || usedKeywords.used[k].at < cutoff) {
      delete usedKeywords.used[k]; changed = true;
    }
  });
  if (changed) saveUsedKeywords();
}
function recordUsedKeyword(kw) {
  var v = String(kw || '').trim();
  if (!v) return;
  usedKeywords.used[v.toLowerCase()] = { kw: v, at: Date.now() };
  saveUsedKeywords();
}
function usedKeywordSet() {
  pruneUsedKeywords();
  var s = {};
  Object.keys(usedKeywords.used).forEach(function (k) { s[k] = true; });
  return s;
}
function recentUsedKeywords(limit) {
  pruneUsedKeywords();
  return Object.keys(usedKeywords.used)
    .map(function (k) { return usedKeywords.used[k]; })
    .sort(function (a, b) { return b.at - a.at; })
    .slice(0, limit || 100)
    .map(function (x) { return x.kw; });
}

// ------------------------- TỪ KHÓA CẤM CÀO -------------------------
// Danh sách cấm (người dùng tự thêm/xóa trong tab ⚡ Tự động, lưu bền
// state/banned-keywords.json, dùng chung mọi Luồng): từ khóa chứa cụm
// cấm sẽ KHÔNG được cào (kể cả gõ tay), và tính năng tự động tạo từ khóa
// tránh + lọc cứng các từ này. Mặc định: chất cấm, rượu bia, đồ có cồn
// + các từ tiếng Anh tương đương hay gặp trong từ khóa Shopee SG.
var BANNED_KW_FILE = path.join(STATE_DIR, 'banned-keywords.json');
// Danh sách cấm mặc định TOÀN TIẾNG ANH (từ khóa cào là tiếng Anh):
// chất cấm -> illegal drugs/narcotics; rượu bia/đồ có cồn/rượu/bia ->
// alcoholic drinks/wine/beer/whisky/whiskey/vodka/alcohol/liquor;
// thuốc lá -> tobacco/cigarette/vape; cần sa -> marijuana/cannabis.
var BANNED_KW_DEFAULTS = [
  'illegal drugs', 'narcotics', 'alcoholic drinks', 'tobacco',
  'wine', 'beer', 'whisky', 'whiskey', 'vodka', 'alcohol', 'liquor',
  'cigarette', 'vape', 'marijuana', 'cannabis'
];
// Máy đã có file cũ chứa cụm cấm tiếng Việt mặc định: tự dịch sang
// tiếng Anh khi nạp (giữ nguyên cụm người dùng tự thêm).
var BANNED_KW_VI_TO_EN = {
  'chất cấm': ['illegal drugs', 'narcotics'],
  'rượu bia': ['alcoholic drinks'],
  'đồ có cồn': ['alcoholic drinks'],
  'rượu': ['wine', 'liquor'],
  'bia': ['beer'],
  'thuốc lá': ['tobacco', 'cigarette'],
  'cần sa': ['marijuana', 'cannabis']
};
var bannedKeywords = (function () {
  try {
    var b = JSON.parse(fs.readFileSync(BANNED_KW_FILE, 'utf8'));
    if (b && b.version === 1 && Array.isArray(b.terms)) {
      var seen = {}, migrated = [], changed = false;
      b.terms.forEach(function (term) {
        var en = BANNED_KW_VI_TO_EN[String(term).toLowerCase()];
        if (en) { changed = true; en.forEach(function (x) { if (!seen[x]) { seen[x] = true; migrated.push(x); } }); }
        else if (!seen[String(term).toLowerCase()]) { seen[String(term).toLowerCase()] = true; migrated.push(term); }
      });
      BANNED_KW_DEFAULTS.forEach(function (d) {
        if (!seen[d]) { seen[d] = true; migrated.push(d); changed = true; }
      });
      b.terms = migrated;
      if (changed) {
        try {
          var tmp0 = BANNED_KW_FILE + '.tmp';
          fs.writeFileSync(tmp0, JSON.stringify(b, null, 1), 'utf8');
          fs.renameSync(tmp0, BANNED_KW_FILE);
        } catch (e2) {}
      }
      return b;
    }
  } catch (e) {}
  return { version: 1, terms: BANNED_KW_DEFAULTS.slice() };
})();
function saveBannedKeywords() {
  try {
    var tmp = BANNED_KW_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(bannedKeywords, null, 1), 'utf8');
    fs.renameSync(tmp, BANNED_KW_FILE);
  } catch (e) { console.error('Lỗi lưu banned-keywords.json:', e.message); }
}
if (!fs.existsSync(BANNED_KW_FILE)) saveBannedKeywords();
// Chuẩn hoá để so khớp: thường hoá + bỏ dấu tiếng Việt (rượu -> ruou)
function normalizeKwText(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
// Cấm khi cụm cấm xuất hiện dạng các từ LIỀN NHAU trong từ khóa
// (tránh bắt nhầm "bia" trong "arabian").
function isBannedKeyword(kw) {
  var toks = normalizeKwText(kw).split(' ').filter(Boolean);
  if (!toks.length) return false;
  return bannedKeywords.terms.some(function (term) {
    var tt = normalizeKwText(term).split(' ').filter(Boolean);
    if (!tt.length || tt.length > toks.length) return false;
    for (var i = 0; i + tt.length <= toks.length; i++) {
      var match = true;
      for (var j = 0; j < tt.length; j++) if (toks[i + j] !== tt[j]) { match = false; break; }
      if (match) return true;
    }
    return false;
  });
}

// ------------------------- VÒNG LẶP ⚡ TỰ ĐỘNG ĐỦ LINK FINAL -------------------------
// Bấm ⚡ Tự động với mục tiêu N link final: demo lặp từng vòng — xin Muse
// 20 từ khóa MỚI (tránh sổ đã dùng 30 ngày + từ các vòng trước) -> cào ->
// lọc -> check ảnh -> cộng dồn link ĐẠT vào chính phiên của Luồng (dữ
// liệu các vòng gộp chung, file cuối xuất ra đủ mọi vòng) — tới khi đủ N,
// hết maxRounds vòng, người dùng bấm Dừng, hoặc gặp lỗi. State vòng lặp
// nằm trong state của Luồng (lưu đĩa) nên tắt máy mở lại chạy tiếp được.
function countPassFinal(state) {
  if (!state.filter.done) return 0;
  var n = 0;
  state.filter.products.forEach(function (p) {
    var c = state.check.results[p.url];
    if (c && c.ghi_chu === 'Đạt') n++;
  });
  return n;
}
function autoLoopRunning(t) {
  return !!(t.state.autoLoop && t.state.autoLoop.status === 'running');
}
async function generateAutoKeywords(t, count, topic) {
  var avoid = recentUsedKeywords(100);
  var loopKws = (t.state.autoLoop && t.state.autoLoop.keywords) || [];
  loopKws.forEach(function (k) { if (avoid.indexOf(k) === -1) avoid.push(k); });
  // Chủ đề = từ khóa gốc đào sâu, nhiều từ cách nhau bằng |
  var seeds = String(topic || '').split('|').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 10);
  var prompt = (seeds.length
    ? 'Đào sâu các từ khóa gốc sau thành ' + count + ' từ khóa tìm kiếm Shopee Singapore liên quan (tiếng Anh, như người mua thật hay gõ, gồm cả long-tail cụ thể): ' +
      seeds.map(function (s) { return '"' + s + '"'; }).join(', ') +
      '. Chia đều số từ khóa cho từng từ gốc, không lặp lại chính từ gốc.'
    : 'Tạo cho tôi ' + count + ' từ khóa tìm kiếm Shopee Singapore (tiếng Anh, như người mua thật hay gõ) ' +
      'thuộc các ngành hàng đang bán chạy ở Singapore, dễ có hoa hồng affiliate (gia dụng, thiết bị điện, mỹ phẩm, mẹ & bé, phụ kiện…).') +
    '\nTUYỆT ĐỐI không tạo từ khóa liên quan tới: ' + bannedKeywords.terms.join(', ') + ' (hàng nhạy cảm/cấm).' +
    (avoid.length
      ? '\nTUYỆT ĐỐI không dùng lại các từ khóa sau (đã dùng trong 30 ngày qua): ' + avoid.slice(0, 120).join(', ') + '.'
      : '');
  var text = await callMuse2apiChat(
    buildKeywordAskPrompt(prompt),
    localConfig.muse2apiKeywordAccountId
  );
  var used = usedKeywordSet();
  var seen = {};
  return extractKeywords(text).filter(function (k) {
    var lk = k.toLowerCase();
    if (used[lk] || seen[lk] || isBannedKeyword(k)) return false;
    if (loopKws.some(function (x) { return x.toLowerCase() === lk; })) return false;
    seen[lk] = true;
    return true;
  }).slice(0, 20);
}
async function runAutoLoop(t) {
  if (t.autoLoopDriving) return;
  var loop = t.state.autoLoop;
  if (!loop || loop.status !== 'running') return;
  t.autoLoopDriving = true;
  t.autoStopRequested = false;
  try {
    while (loop.status === 'running') {
      var collected = countPassFinal(t.state);
      if (collected >= loop.target) {
        loop.status = 'done'; loop.finishedAt = new Date().toISOString();
        addLog(t, '⚡ Tự động: ĐÃ ĐỦ ' + collected + '/' + loop.target + ' link final sau ' + loop.round + ' vòng — dừng vòng lặp, file Excel cuối gộp toàn bộ link đạt.');
        saveThreadState(t);
        break;
      }
      if (t.autoStopRequested) {
        loop.status = 'stopped'; loop.finishedAt = new Date().toISOString();
        addLog(t, '⚡ Tự động: đã dừng theo yêu cầu ở ' + collected + '/' + loop.target + ' link final (vòng ' + loop.round + '/' + loop.maxRounds + '). Bấm ⚡ Tự động lại để chạy tiếp tới mục tiêu.');
        saveThreadState(t);
        break;
      }
      if (loop.round >= loop.maxRounds) {
        loop.status = 'done'; loop.finishedAt = new Date().toISOString();
        addLog(t, '⚡ Tự động: đã chạy hết ' + loop.maxRounds + ' vòng mà mới đạt ' + collected + '/' + loop.target + ' link final — dừng để tránh đốt quota. Nới ngưỡng lọc hoặc bấm ⚡ Tự động lại để chạy thêm vòng nữa.');
        saveThreadState(t);
        break;
      }
      // Xin từ khóa mới cho vòng tiếp theo (vòng 1 dùng từ khóa đã kiểm
      // tra trong popup nếu có — không xin Muse lại)
      loop.round++;
      var firstKws = (loop.round === 1 && Array.isArray(loop.firstKeywords) && loop.firstKeywords.length)
        ? loop.firstKeywords.slice() : null;
      if (firstKws) loop.firstKeywords = [];
      addLog(t, firstKws
        ? '⚡ Tự động vòng ' + loop.round + '/' + loop.maxRounds + ': cào ' + firstKws.length + ' từ khóa đã kiểm tra trong popup (đã đạt ' + collected + '/' + loop.target + ' link final)…'
        : '⚡ Tự động vòng ' + loop.round + '/' + loop.maxRounds + ': đang xin Muse 20 từ khóa mới (đã đạt ' + collected + '/' + loop.target + ' link final)…');
      saveThreadState(t);
      var fresh;
      try {
        fresh = firstKws || await generateAutoKeywords(t, 20, loop.topic);
      } catch (e) {
        loop.status = 'error'; loop.finishedAt = new Date().toISOString();
        loop.lastError = (e && e.message) || String(e);
        addLog(t, '⚡ Tự động dừng vì không xin được từ khóa mới: ' + loop.lastError);
        saveThreadState(t);
        break;
      }
      if (t.autoStopRequested) { loop.round--; continue; }
      if (!fresh.length) {
        loop.status = 'error'; loop.finishedAt = new Date().toISOString();
        loop.lastError = 'Muse không tạo được từ khóa mới ngoài danh sách đã dùng trong 30 ngày.';
        addLog(t, '⚡ Tự động dừng: ' + loop.lastError + ' Đã đạt ' + collected + '/' + loop.target + ' link final.');
        saveThreadState(t);
        break;
      }
      loop.keywords = loop.keywords.concat(fresh);
      addLog(t, '⚡ Tự động vòng ' + loop.round + ': ' + fresh.length + ' từ khóa mới (' + fresh.slice(0, 5).join(', ') + (fresh.length > 5 ? ', …' : '') + ') — bắt đầu cào/lọc/check.');
      // Chạy lại dây chuyền với tập từ khóa đã mở rộng: từ khóa cũ đã
      // cào xong không cào lại (perKeyword), link cũ đã check không
      // check lại (check.results giữ nguyên theo URL).
      t.state.crawl.done = false;
      t.state.filter.done = false;
      t.state.check.done = false;
      t.state.finished = false;
      t.state.finishedAt = null;
      saveThreadState(t);
      await runPipeline(t);
      if (t.state.stage === 'error') {
        loop.status = 'error'; loop.finishedAt = new Date().toISOString();
        loop.lastError = t.state.error || 'Lỗi dây chuyền';
        addLog(t, '⚡ Tự động dừng vì lỗi ở vòng ' + loop.round + ': ' + loop.lastError + ' Đã đạt ' + countPassFinal(t.state) + '/' + loop.target + ' link final — sửa lỗi xong bấm ⚡ Tự động để chạy tiếp.');
        saveThreadState(t);
        break;
      }
      if (t.state.stage === 'stopped' || t.autoStopRequested) {
        loop.status = 'stopped'; loop.finishedAt = new Date().toISOString();
        addLog(t, '⚡ Tự động: đã dừng ở ' + countPassFinal(t.state) + '/' + loop.target + ' link final (vòng ' + loop.round + '/' + loop.maxRounds + '). Bấm ⚡ Tự động lại để chạy tiếp tới mục tiêu.');
        saveThreadState(t);
        break;
      }
      addLog(t, '⚡ Tự động vòng ' + loop.round + ' xong: đã đạt ' + countPassFinal(t.state) + '/' + loop.target + ' link final.');
      saveThreadState(t);
    }
  } finally {
    t.autoLoopDriving = false;
  }
}

// ------------------------- DỮ LIỆU TRẢ VỀ UI / XUẤT FILE -------------------------

function finalRows(t) {
  var state = t.state;
  if (!state.filter.done) return [];
  return state.filter.products.map(function (p) {
    var c = state.check.results[p.url];
    return {
      name: p.name,
      url: p.url,
      historical_sold: (p.historical_sold === null || p.historical_sold === undefined) ? '' : p.historical_sold,
      product_type: p.product_type || '',
      commission_amount: (p.commission_amount === null || p.commission_amount === undefined) ? '' : p.commission_amount,
      image_count: c ? c.image_count : '',
      first_image: c ? c.first_image : '',
      title: c ? (c.title || '') : '',
      description: c ? c.description : '',
      ghi_chu: (c ? c.ghi_chu : 'Chưa check ảnh') +
        (p._commNote ? ' [' + p._commNote + ']' : '') +
        (p._missing && p._missing.length ? ' [API thiếu: ' + p._missing.join(', ') + ']' : '')
    };
  });
}

// Số từ khóa đã cào xong (perKeyword[kw].done) trong state của 1 luồng
function crawlKeywordsDone(state) {
  var n = 0, pk = (state.crawl && state.crawl.perKeyword) || {};
  Object.keys(pk).forEach(function (kw) { if (pk[kw] && pk[kw].done) n++; });
  return n;
}

function stageStatus(t, name) {
  var state = t.state;
  if (name === 'crawl') {
    if (state.crawl.done) return 'done';
    if (state.stage === 'running' && state.runningStage === 'crawl') return 'running';
    if (state.stage === 'error' && state.errorStage === 'crawl') return 'error';
    // Đã cào dở vài từ khóa rồi dừng (bấm Dừng / server tắt giữa chừng)
    if (state.stage === 'stopped' && (state.crawl.products.length > 0 || crawlKeywordsDone(state) > 0)) return 'stopped';
    return 'wait';
  }
  if (name === 'filter') {
    if (state.filter.done) return 'done';
    if (state.stage === 'running' && state.runningStage === 'filter') return 'running';
    if (state.stage === 'error' && state.errorStage === 'filter') return 'error';
    return 'wait';
  }
  if (name === 'check') {
    if (state.check.done) return 'done';
    if (state.stage === 'running' && state.runningStage === 'check') return 'running';
    if (state.stage === 'error' && state.errorStage === 'check') return 'error';
    // Chỉ tính kết quả thuộc TẬP HIỆN TẠI (sau lọc lại, link bị loại ra
    // không làm thẻ Check hiện "Đã dừng" oan)
    if (countCheckedInSet(state).checked > 0) return 'stopped';
    return 'wait';
  }
  return state.finished ? 'done' : 'wait';
}

function publicState(t) {
  var state = t.state;
  // Đếm check ảnh TRÊN TẬP HIỆU LỰC hiện tại — sau khi lọc lại, kết quả
  // của link không còn trong tập không tính vào "đã check/đạt" nữa.
  var ccSet = countCheckedInSet(state);
  return {
    id: t.id,
    label: threadLabel(t),
    stage: state.stage,
    running: t.running,
    runningStage: state.runningStage || null,
    input: state.input,
    error: state.error,
    errorType: state.errorType || '',
    errorStage: state.errorStage,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    startedAt: state.startedAt || null,
    finishedAt: state.finishedAt || null,
    hotKeywords: state.hotKeywords || null,
    stages: {
      crawl: stageStatus(t, 'crawl'),
      filter: stageStatus(t, 'filter'),
      check: stageStatus(t, 'check'),
      done: stageStatus(t, 'done')
    },
    crawl: {
      done: state.crawl.done,
      totalRaw: state.crawl.totalRaw,
      total: state.crawl.products.length,
      perKeyword: state.crawl.perKeyword,
      note: state.crawl.note || '',
      apiInfo: state.crawl.apiInfo || null,
      // Tiến độ cào từng từ khóa — UI vẽ 1 dòng tiến độ + thanh bar mỏng
      pagesFetched: state.crawl.pagesFetched || 0,
      pagesReported: state.crawl.pagesReported || 0,
      startedAt: state.crawl.startedAt || null,
      progress: {
        currentKeyword: state.crawl.currentKeyword || null,
        runningKeywords: Array.isArray(state.crawl.runningKeywords) ? state.crawl.runningKeywords.slice(0, 10) : [],
        parallel: crawlConcurrency(t),
        currentIndex: state.crawl.currentIndex || 0,
        totalKeywords: state.crawl.totalKeywords || (state.input ? state.input.keywords.length : 0),
        keywordsDone: crawlKeywordsDone(state)
      }
    },
    log: state.log || [],
    filter: { done: state.filter.done, funnel: state.filter.funnel, count: state.filter.products.length },
    check: { done: state.check.done, total: ccSet.total, checked: ccSet.checked, pass: ccSet.pass },
    autoLoop: state.autoLoop ? {
      target: state.autoLoop.target,
      round: state.autoLoop.round,
      maxRounds: state.autoLoop.maxRounds,
      status: state.autoLoop.status,
      collected: countPassFinal(state),
      lastError: state.autoLoop.lastError || ''
    } : null,
    rows: finalRows(t)
  };
}

// Cấu hình trả về UI: key chỉ hiện dạng đã che; cookie của từng luồng CHỈ trả
// độ dài + 4 ký tự cuối — TUYỆT ĐỐI không trả nguyên văn key/cookie.
function publicConfig() {
  return {
    ok: true,
    hasKey: !!String(localConfig.apiKey || '').trim(),
    keyHint: maskKey(localConfig.apiKey),
    // Tự cập nhật qua GitHub: token CHỈ trả trạng thái đã lưu + dạng che,
    // tuyệt đối không trả nguyên văn token (giống hệt cách xử lý API key).
    version: APP_VERSION,
    // Repo hiệu lực: giá trị đã lưu, chưa lưu thì là repo mặc định của dự án
    // (để ô Repo trên giao diện luôn được điền sẵn, kể cả config trống).
    githubRepo: String(localConfig.githubRepo || DEFAULT_GITHUB_REPO),
    defaultGithubRepo: DEFAULT_GITHUB_REPO,
    hasGhToken: !!String(localConfig.githubToken || '').trim(),
    ghTokenHint: maskKey(localConfig.githubToken),
    autoCheckUpdate: localConfig.autoCheckUpdate !== false,
    // Muse2API: địa chỉ trả nguyên (không bí mật); key CHỈ trả trạng thái
    // đã lưu + dạng che — tuyệt đối không trả nguyên văn key. Từ bản
    // 2026.12.10-6 key thường do DEMO TỰ SINH/TỰ QUẢN (muse2apiKeyManaged).
    muse2apiBase: normalizeMuse2apiBase(localConfig.muse2apiBase),
    hasMuse2apiKey: !!String(localConfig.muse2apiKey || '').trim(),
    muse2apiKeyHint: maskKey(localConfig.muse2apiKey),
    muse2apiKeyManaged: localConfig.muse2apiKeyManaged === true,
    muse2apiDir: String(localConfig.muse2apiDir || ''),
    // Ghim tài khoản theo làn (id tài khoản KHÔNG phải bí mật — chỉ là
    // định danh như acc1/acc2; cookie tài khoản không bao giờ qua đây).
    muse2apiChatAccountId: sanitizeAccountId(localConfig.muse2apiChatAccountId),
    muse2apiKeywordAccountId: sanitizeAccountId(localConfig.muse2apiKeywordAccountId),
    threads: threadOrder.map(function (id) {
      var t = threads[id];
      var ck = String(t.cookie || '');
      return {
        id: id,
        hasCookie: !!ck.trim(),
        cookie: ck,
        cookieLen: ck.length,
        cookieTail: ck.length > 4 ? ck.slice(-4) : '',
        maxProducts: t.maxProducts || '72',
        schedule: t.schedule || null
      };
    })
  };
}

// Tóm tắt response của GET /api/partner/me (đọc phòng thủ nhiều tên trường)
function summarizeMe(data) {
  function g(src, names) {
    if (!src || typeof src !== 'object') return undefined;
    for (var i = 0; i < names.length; i++) {
      var v = src[names[i]];
      if (v !== undefined && v !== null) return v;
    }
    return undefined;
  }
  var q = (data && typeof data === 'object' && data.quota && typeof data.quota === 'object') ? data.quota : data;
  return {
    partner_name: g(data, ['partner_name', 'name', 'partnerName']) || g(q, ['partner_name', 'name']) || '',
    expires_at: g(q, ['expires_at', 'expiresAt', 'expire_at', 'expiry']) || g(data, ['expires_at']) || '',
    allow_commission: g(q, ['allow_commission', 'allowCommission']),
    daily_limit: g(q, ['daily_limit', 'dailyLimit']),
    today_used: g(q, ['today_used', 'todayUsed']),
    today_remaining: g(q, ['today_remaining', 'todayRemaining', 'remaining']),
    max_products_per_keyword: g(q, ['max_products_per_keyword', 'maxProductsPerKeyword'])
  };
}

// ------------------------- TỪ KHÓA ĐANG HOT (Shopee search_suggestion) -------------------------
// GET {SHOPEE_API}/api/v4/search/search_suggestion?keyword=<bất kỳ> phía
// Shopee trả data.queries: danh sách từ khóa hot TOÀN SÀN SG (queue HOTKW,
// guide_type hot_search), thứ tự trong mảng là thứ hạng ngầm định, KHÔNG
// kèm lượt tìm kiếm (count/score đều null), làm mới mỗi ~360 giây. Trong
// danh sách có lẫn mục là TÊN SHOP (is_shop=true) — phải lọc bỏ, chỉ giữ
// is_kw=true và is_shop=false, khử trùng không phân biệt hoa thường.

// Parse data.queries -> [{ rank, query }] đã lọc shop + khử trùng.
// Trả null nếu JSON không có data.queries dạng mảng (format lạ).
function parseHotKeywords(data) {
  var queries = (data && data.data && Array.isArray(data.data.queries)) ? data.data.queries : null;
  if (!queries) return null;
  var seen = {}, out = [];
  queries.forEach(function (q) {
    if (!q || typeof q !== 'object') return;
    if (q.is_shop === true) return;   // bỏ mục tên shop
    if (q.is_kw !== true) return;     // chỉ giữ mục từ khóa thật
    var kw = String(q.query || '').trim();
    if (!kw) return;
    var key = kw.toLowerCase();
    if (seen[key]) return;            // khử trùng, giữ lần xuất hiện đầu tiên
    seen[key] = true;
    out.push({ rank: out.length + 1, query: kw });
  });
  return out;
}

// Cookie gửi kèm khi gọi thẳng Shopee: dòng cookie đầu tiên của luồng,
// chỉ lấy phần cookie (trước dấu "|" nếu dòng đó có kèm proxy). Cookie này
// CHỈ dùng trong header của request — tuyệt đối không trả về client/log.
function threadShopeeCookie(t) {
  var lines = threadCookies(t);
  if (!lines.length) return '';
  return lines[0].split('|')[0].trim();
}

// Gọi Shopee lấy danh sách từ khóa hot cho luồng t. Thành công -> trả mảng
// [{ rank, query }]. Lỗi -> ném stageError với errType:
//   'blocked' (403/401 — chặn/đăng nhập) | 'network' (timeout/mạng) |
//   'unknown' (HTTP lạ / JSON lạ — kèm thông điệp gốc).
async function fetchHotKeywords(t) {
  var url = SHOPEE_API + '/api/v4/search/search_suggestion?keyword=' + encodeURIComponent('shopee');
  var headers = {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'referer': 'https://shopee.sg/',
    'accept': 'application/json, text/plain, */*'
  };
  var ck = threadShopeeCookie(t);
  if (ck) headers.cookie = ck;
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, SHOPEE_TIMEOUT_MS);
  var res;
  try {
    res = await fetch(url, { method: 'GET', headers: headers, signal: ctrl.signal });
  } catch (e) {
    var isTimeout = e && e.name === 'AbortError';
    throw stageError('Không lấy được từ khóa hot: ' + (isTimeout
      ? 'Shopee không phản hồi sau ' + Math.round(SHOPEE_TIMEOUT_MS / 1000) + ' giây (quá thời gian chờ)'
      : 'lỗi mạng — ' + ((e && e.message) || String(e))) +
      '. Kiểm tra kết nối mạng rồi bấm lấy lại.', 'network');
  } finally {
    clearTimeout(timer);
  }
  var rawText = '';
  try { rawText = await res.text(); } catch (e) { rawText = ''; }
  if (res.status === 401 || res.status === 403) {
    throw stageError('Shopee chặn hoặc yêu cầu đăng nhập (HTTP ' + res.status + ') — thử nạp cookie Shopee cho ' +
      threadLabel(t) + ' (dán cookie vào ô cookie của luồng, bấm Lưu cấu hình) rồi lấy lại.', 'blocked');
  }
  var data = null;
  try { data = JSON.parse(rawText); } catch (e) { data = null; }
  if (!res.ok) {
    throw stageError('Shopee trả lỗi HTTP ' + res.status + (rawText ? ': ' + shortMsg(rawText, 160) : '') + '.', 'unknown');
  }
  if (!data) {
    throw stageError('Shopee trả về dữ liệu không đọc được (không phải JSON): ' + shortMsg(rawText, 160) + '.', 'unknown');
  }
  var list = parseHotKeywords(data);
  if (!list) {
    var apiErr = data.error || data.error_msg || '';
    throw stageError('Shopee trả JSON lạ — không thấy danh sách data.queries' +
      (apiErr ? ' (error: ' + shortMsg(apiErr, 120) + ')' : '') + ': ' + shortMsg(rawText, 160) + '.', 'unknown');
  }
  if (!list.length) {
    throw stageError('Shopee trả danh sách từ khóa hot RỖNG (sau khi lọc bỏ mục tên shop). Thử lấy lại sau ít phút.', 'unknown');
  }
  return list;
}

// ------------------------- CHAT BOT CLAUDE QUA MUSE2API -------------------------
// Từ bản 2026.12.10-5: BỎ hẳn cơ chế extension lái phiên muse.ai. Server
// demo TỰ xử lý hàng đợi chat bằng cách gọi thẳng Muse2API (server FastAPI
// chạy trên máy người dùng, mặc định http://localhost:18610):
//   POST {base}/v1/chat/completions  (kiểu OpenAI, Authorization: Bearer
//   <key m2a_...>) -> choices[0].message.content là câu trả lời.
// Muse2API tự lo phiên trình duyệt/tài khoản Muse của nó (người dùng
// import cookie tài khoản Muse vào trang quản trị Muse2API 1 lần) — demo
// KHÔNG cần extension, KHÔNG cần mở tab muse.ai.
// Từ bản 2026.12.10-6 demo còn TỰ QUẢN cả tiến trình Muse2API: tự tìm
// thư mục, tự spawn chạy ngầm (detached) và tự sinh API key truyền qua env
// MUSE2API_KEY — người dùng không phải tự mở Muse2API, không phải lấy/
// dán key (xem khối QUẢN LÝ TIẾN TRÌNH MUSE2API bên dưới).
//
// Server demo vẫn giữ HÀNG ĐỢI + LỊCH SỬ CHAT trong file state riêng
// state/muse-bridge.json (giữ tên file cũ để không mất lịch sử các bản
// trước; ghi atomic như mọi state khác — tắt máy/mất điện không mất; chỉ
// mất khi người dùng bấm "Xóa lịch sử chat").
//
// Hàng đợi job: enqueue -> queued -> (vòng xử lý nội bộ của server gọi
// Muse2API) running -> done|error, TUẦN TỰ từng job một. Job đang running
// mà server demo khởi động lại -> trả về queued lúc nạp state, server lên
// là xử lý tiếp. Lỗi khi gọi API được PHÂN LOẠI: unreachable (Muse2API
// chưa chạy/sai địa chỉ) / badkey (HTTP 401) / noaccount (HTTP 400 chứa
// "没有可用账号" — Muse2API chưa import cookie tài khoản Muse) /
// timeout / unknown (nguyên thông điệp + HTTP status).

var BRIDGE_FILE = path.join(STATE_DIR, 'muse-bridge.json');
var BRIDGE_JOB_STALE_MS = MUSE2API_TIMEOUT_MS + 60000; // job running quá hạn này (đệm trên timeout gọi API) -> fail timeout
var MUSE2API_PROBE_TTL_MS = 15000; // trạng thái kết nối Muse2API được thăm dò lại tối đa mỗi 15 giây

function emptyBridge() {
  return {
    version: 1, jobs: [], history: [],
    templates: [],                              // câu hỏi mẫu TỰ THÊM của người dùng: [{ id, label, prompt }]
    replyForm: { enabled: false, text: '' }     // form trả lời mặc định: khi enabled, tự nối vào cuối mọi prompt gửi đi
  };
}

function loadBridge() {
  try {
    if (fs.existsSync(BRIDGE_FILE)) {
      var b = JSON.parse(fs.readFileSync(BRIDGE_FILE, 'utf8'));
      if (b && b.version === 1) {
        if (!Array.isArray(b.jobs)) b.jobs = [];
        if (!Array.isArray(b.history)) b.history = [];
        delete b.heartbeat; // tàn dư cơ chế extension cũ (đã gỡ) — dọn khỏi state
        if (!Array.isArray(b.templates)) b.templates = [];   // state cũ chưa có câu hỏi mẫu tự thêm
        if (!b.replyForm || typeof b.replyForm !== 'object') b.replyForm = { enabled: false, text: '' };
        if (b.replyForm.enabled === undefined) b.replyForm.enabled = false;
        if (typeof b.replyForm.text !== 'string') b.replyForm.text = '';
        // Server tắt giữa lúc job đang running -> trả về queued để vòng xử
        // lý nội bộ (khi server lên lại) nhận làm tiếp, không kẹt.
        b.jobs.forEach(function (j) { if (j.status === 'running') { j.status = 'queued'; j.startedAt = null; } });
        return b;
      }
    }
  } catch (e) { console.error('Lỗi đọc state/muse-bridge.json:', e.message); }
  return emptyBridge();
}

var bridge = loadBridge();

function saveBridge() {
  try {
    var tmp = BRIDGE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(bridge, null, 1), 'utf8');
    fs.renameSync(tmp, BRIDGE_FILE);
  } catch (e) { console.error('Lỗi lưu state/muse-bridge.json:', e.message); }
}

function genJobId() {
  return 'j' + Date.now().toString(36) + Math.floor(Math.random() * 1e5).toString(36);
}

function cleanKwText(s) {
  return String(s || '').replace(/\*\*/g, '').replace(/__/g, '').replace(/^["'`“”]+|["'`“”]+$/g, '').trim();
}

// Dòng GIẢI THÍCH mở đầu/kết thúc mà Muse hay kèm theo danh sách từ
// khóa (dù prompt đã dặn chỉ trả danh sách) — nhận diện theo cụm từ để
// KHÔNG biến chúng thành "từ khóa" trong khối. Chỉ dùng cho parser từ
// khóa (job xin từ khóa + đào sâu), không áp cho chat thường.
function isKeywordExplanationLine(s) {
  var t = ' ' + String(s || '').toLowerCase().replace(/\s+/g, ' ').trim() + ' ';
  var phrases = [
    'dưới đây', 'đây là danh sách', 'danh sách từ khóa', 'danh sách các từ khóa',
    'các từ khóa sau', 'từ khóa sau đây', 'hy vọng', 'chúc bạn', 'bạn có thể',
    'nếu bạn', 'lưu ý', 'vui lòng', 'cảm ơn bạn', 'mình gợi ý', 'tôi gợi ý',
    'here are', 'here is', "here's", 'below are', 'below is', 'this list',
    'these keywords', 'the following keywords', 'i hope', 'let me know',
    'feel free', 'you can use', 'note:', 'please note'
  ];
  for (var i = 0; i < phrases.length; i++) if (t.indexOf(phrases[i]) !== -1) return true;
  return /^\s*(bạn|tôi|mình|chúng ta|nếu|khi|vì|nên|hãy|cảm ơn|chúc|hy vọng|you|i|we|please|thanks|thank you)\b/.test(t.trim());
}

// Một dòng TRƠN (không đánh số, không gạch đầu dòng) có phải là 1 từ
// khóa không? Muse rất hay trả danh sách trơn mỗi dòng 1 từ khóa bất
// chấp prompt xin đánh số (lỗi thật bản -13: list trơn bị parser cũ bỏ
// sạch -> khối từ khóa rỗng). Tiêu chí: ngắn (<= 90 ký tự, <= 10 từ),
// không dấu câu kết câu, không dấu hai chấm, không phải câu giải thích.
function plainKeywordCandidate(rawLine) {
  var line = String(rawLine || '').trim().replace(/^>\s*/, '');
  if (!line || /^```/.test(line) || /^#{1,6}\s/.test(line)) return null;
  if (/^\|?[\s:|-]+$/.test(line)) return null; // dòng kẻ bảng markdown
  var kw = cleanKwText(line).replace(/[,;.]+$/, '').trim();
  if (kw.length < 2 || kw.length > 90) return null;
  if (kw.split(/\s+/).length > 10) return null;
  if (/[:.!?]/.test(kw)) return null; // câu văn / nhãn "xxx:" — không phải từ khóa
  if (isKeywordExplanationLine(kw)) return null;
  return kw;
}

// Trích DANH SÁCH TỪ KHÓA từ text trả lời của Muse cho job XIN TỪ
// KHÓA (gửi từ tab 🔑 Từ khóa) và fallback đào sâu: nhận CẢ 3 dạng —
// đánh số "1. xxx" / "1) xxx", gạch đầu dòng "- xxx" / "• xxx" /
// "* xxx", và LIST TRƠN mỗi dòng 1 từ khóa — kể cả lẫn vài dòng giải
// thích ở đầu/cuối (bị lọc bởi plainKeywordCandidate) và list ngăn
// bằng dấu phẩy trên 1 dòng. Khử trùng không phân biệt hoa thường.
// Chat thường KHÔNG gọi hàm này (xem finishBridgeJob).
function extractKeywords(text) {
  var out = [], seen = {};
  function push(kw) {
    if (!kw || kw.length > 120) return;
    var key = kw.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push(kw);
  }
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var m = /^\s*\d{1,3}\s*[.)]\s+(.+?)\s*$/.exec(line) || /^\s*[-•*]\s+(.+?)\s*$/.exec(line);
    if (m) { push(cleanKwText(m[1]).replace(/[,;.]+$/, '').trim()); return; }
    var trimmed = String(line || '').trim();
    // List ngăn bằng dấu phẩy trên 1 dòng: "kw1, kw2, kw3, kw4" — chỉ
    // nhận khi MỌI đoạn đều là ứng viên từ khóa ngắn (tránh nuốt câu văn).
    if ((trimmed.match(/,/g) || []).length >= 3 && !isKeywordExplanationLine(trimmed)) {
      var parts = trimmed.split(',').map(function (p) { return plainKeywordCandidate(p); });
      if (parts.length >= 4 && parts.every(function (p) { return !!p; })) {
        parts.forEach(push);
        return;
      }
    }
    push(plainKeywordCandidate(line));
  });
  return out;
}

// Parser kết quả ĐÀO SÂU TỪ KHÓA: nhận diện dòng HEADER NHÓM — bắt đầu
// bằng "## " (hoặc #..####), hoặc dòng in đậm "**...**", hoặc dòng kết
// thúc bằng ":" mà không phải mục đánh số — và các mục từ khóa bên dưới
// nó ở CẢ 3 dạng: đánh số, gạch đầu dòng, LIST TRƠN mỗi dòng 1 từ khóa
// (Muse hay trả list trơn dưới header). Dòng giải thích mở đầu trước
// header đầu tiên bị bỏ qua. Nếu KHÔNG thấy header nhóm nào -> fallback:
// 1 nhóm duy nhất "Tất cả" bằng parser phẳng extractKeywords (cũng
// nhận list trơn). Khử trùng toàn cục không phân biệt hoa thường.
function parseGroupedKeywords(text) {
  var groups = [], current = null, seen = {}, flat = [], sawHeader = false;
  function ensureGroup(name) {
    current = { group: name, keywords: [] };
    groups.push(current);
  }
  function headerTitle(line) {
    var hm = /^#{1,4}\s+(.+?)\s*$/.exec(line);
    if (hm) return cleanKwText(hm[1]);
    var bm = /^\*\*(.+?)\*\*:?\s*$/.exec(line);
    if (bm) return cleanKwText(bm[1]);
    if (/^[^:\d][^:]{1,58}:$/.test(line)) {
      var t = cleanKwText(line.slice(0, -1));
      // "Dưới đây là danh sách từ khóa:" là câu mở đầu, KHÔNG phải tên nhóm.
      if (!isKeywordExplanationLine(t)) return t;
    }
    return null;
  }
  var lines = String(text || '').split(/\r?\n/);
  var hasHeader = lines.some(function (l) { return !!headerTitle(String(l || '').trim()); });
  function addKw(kw) {
    if (!kw || kw.length > 120) return;
    var key = kw.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    if (!current) ensureGroup('Tất cả');
    current.keywords.push(kw);
    flat.push(kw);
  }
  lines.forEach(function (rawLine) {
    var line = String(rawLine || '').trim();
    if (!line) return;
    var im = /^\d{1,3}\s*[.)]\s+(.+?)\s*$/.exec(line) || /^[-•*]\s+(.+?)\s*$/.exec(line);
    if (im) { addKw(cleanKwText(im[1]).replace(/[,;.]+$/, '').trim()); return; }
    var title = headerTitle(line);
    if (title) { sawHeader = true; ensureGroup(title); return; }
    // Dòng trơn: là từ khóa khi đã ở trong 1 nhóm, hoặc khi toàn bài
    // không có header nào (list phẳng). Trước header đầu tiên thì đó là
    // câu mở đầu -> bỏ qua.
    if (current || !hasHeader) addKw(plainKeywordCandidate(line));
  });
  groups = groups.filter(function (g) { return g.keywords.length > 0; });
  if (!sawHeader) {
    var flatAll = extractKeywords(text);
    return { groups: [{ group: 'Tất cả', keywords: flatAll }], flat: flatAll };
  }
  return { groups: groups, flat: flat };
}

// Prompt ĐÀO SÂU cố định (tiếng Anh) — dựng phía server từ { seed, count }
// để format yêu cầu với Muse (qua Muse2API) luôn nhất quán.
function buildDeepdivePrompt(seed, n) {
  return "For the Shopee Singapore keyword '" + seed + "', give me an in-depth expansion of related and long-tail keywords that real buyers search for. " +
    'Organize them into groups by sub-topic or search intent. ' +
    "Format exactly: a group header line starting with '## ' followed by a numbered list of keywords under it. " +
    'Give about ' + n + ' keywords in total. English only, no explanations, no intro, no conclusion.';
}

// PROMPT RIÊNG XIN TỪ KHÓA (bản 2026.12.10-12): câu hỏi gửi TỪ tab
// 🔑 Từ khóa của popup (chip preset hoặc gõ tự do ở khung hỏi mới)
// được bọc trong mẫu này trước khi gửi Muse — tab 💬 Chat vẫn gửi
// nguyên văn. Lịch sử chat vẫn lưu/hiện câu GỐC (displayPrompt), bản
// đã bọc chỉ nằm ở job.prompt (prompt gửi đi) — cùng cơ chế với Form
// trả lời mặc định; nếu form mặc định đang bật, nó được nối SAU bản
// bọc này (xem chỗ dựng fullPrompt ở endpoint enqueue).
function buildKeywordAskPrompt(userText) {
  return 'Bạn là chuyên gia nghiên cứu từ khóa cho Shopee Singapore (shopee.sg). Yêu cầu của tôi: "' + userText + '"\n\n' +
    'Hãy trả lời CHỈ bằng danh sách từ khóa dạng đánh số, mỗi dòng đúng 1 từ khóa tìm kiếm như người mua ở Singapore thường gõ (ưu tiên tiếng Anh, có thể kèm tiếng Việt nếu phổ biến), không giải thích, không thêm bất kỳ chữ nào ngoài danh sách. Nếu yêu cầu có nêu số lượng thì trả đúng số lượng đó; nếu không nêu thì trả 30 từ khóa.';
}

// ------------------- QUẢN LÝ TIẾN TRÌNH MUSE2API (tự chạy ngầm) -------------------
// Demo tự tìm Muse2API trên máy người dùng và spawn nó chạy ngầm:
//  - Thứ tự tìm: thư mục con "muse2api/" trong thư mục demo -> thư mục
//    ngang cấp "../muse2api/" -> đường dẫn người dùng đặt trong config
//    muse2apiDir (ô ⚙ Cài đặt nâng cao).
//  - Nhận diện: có Muse2API_Studio.exe -> bản "portable" (chạy exe đó
//    với args ["--service"] — xem bullet ngay dưới); có
//    windows_standalone.py + .venv\Scripts\python.exe -> bản "source"
//    (chạy python đó với args ["windows_standalone.py", "run"], cwd là thư
//    mục Muse2API — đúng cách 02_CHAY_MUSE2API.bat của nó chạy); có
//    windows_standalone.py nhưng THIẾU .venv -> "notinstalled" (chưa chạy
//    01_CAI_DAT.bat).
//  - BẢN PORTABLE PHẢI CHẠY BẰNG "--service" (sửa bản 2026.12.10-9 —
//    nguyên nhân gốc khiến Muse2API không bao giờ mở cổng khi demo tự
//    chạy ở các bản trước): EXE portable là dispatcher theo argv (đối
//    chiếu portable_entry.py của Muse2API): KHÔNG tham số / "--gui" chỉ
//    mở giao diện Studio, dịch vụ API KHÔNG chạy — phải có người bấm nút
//    "Chạy dịch vụ" trong cửa sổ Studio. Tham số "--service" chạy thẳng
//    desktop_service (uvicorn app:app tại 127.0.0.1:MUSE2API_PORT, ghi
//    log vào data/desktop_service.log của Muse2API) — KHÔNG giao diện,
//    KHÔNG cần bấm nút. Bản source không dính lỗi này vì
//    windows_standalone.py run vốn đã là server trực tiếp.
//  - Spawn: detached + windowsHide, stdout/stderr nối vào state/muse2api.log.
//    TUYỆT ĐỐI không ghi key ra log. Demo KHÔNG kill Muse2API khi demo
//    tắt — nó là dịch vụ ngầm độc lập (detached + unref).
//  - Key: demo tự sinh 1 key ngẫu nhiên "m2a_" + 48 ký tự hex, lưu trong
//    config.local.json (muse2apiKeyManaged=true) và truyền qua env
//    MUSE2API_KEY khi spawn. Người dùng đặt key thủ công ở Cài đặt nâng
//    cao -> muse2apiKeyManaged=false, demo tôn trọng key đó.
//  - ĐỒNG BỘ KEY QUA .env (bản 2026.12.10-9): env truyền lúc spawn CHƯA
//    đủ — portable_entry.py của Muse2API chạy
//    os.environ.update(local_environment(ROOT)), mà local_environment
//    đọc file .env CẠNH EXE và GHI ĐÈ env cùng tên, nên key HIỆU LỰC
//    của Muse2API là key trong .env của nó (nếu .env có MUSE2API_KEY).
//    Trước mỗi lần spawn managed (và trong ensure), demo gọi
//    syncMuse2apiEnvKey(): .env đã có key -> demo NHẬN key đó làm key
//    dùng chung (không ghi đè); .env chưa có key -> demo GHI key của
//    mình vào .env. Nhờ vậy dịch vụ do demo spawn (--service) và dịch vụ
//    do người dùng bấm "Chạy dịch vụ" trong Studio dùng CHUNG một key —
//    demo gọi API không bị 401.
//  - Việc quản tiến trình chỉ có ý nghĩa trên Windows (máy người dùng);
//    nền khác -> trạng thái "unsupported", không spawn, không crash.
//    Các biến môi trường MUSE2API_LAUNCH_OVERRIDE (thay lệnh spawn bằng
//    lệnh mock) và MUSE2API_TEST_FORCE_SUPPORTED=1 (cho phép quản tiến
//    trình ngoài Windows) là MÓC TEST: khi được đặt, lệnh spawn dùng giá
//    trị override (dạng "lệnh arg1 arg2...", tách theo khoảng trắng —
//    đường dẫn không chứa dấu cách) thay cho lệnh thật, và việc quản
//    tiến trình được phép chạy cả ngoài Windows.

var MUSE2API_LOG_FILE = path.join(STATE_DIR, 'muse2api.log');
var m2aProc = {
  child: null,        // ChildProcess do CHÍNH demo spawn (managed) — null nếu không quản tiến trình nào
  pid: null,
  startingAt: 0,      // mốc thời gian spawn gần nhất
  lastAttemptAt: 0,   // mốc lần thử spawn gần nhất (chống spawn dồn dập)
  lastExit: null,     // { code, signal, at } của tiến trình managed vừa thoát
  spawnError: ''      // lỗi spawn gần nhất (nếu có)
};

// Chuẩn hoá id tài khoản Muse2API được ghim cho 1 làn việc: chỉ giữ
// ký tự an toàn như pattern account_id của Muse2API (chữ/số/_/- tối đa
// 100 ký tự); khác mẫu -> '' (= Tự động). Id rỗng/hỏng không bao giờ
// được gửi đi hay lưu lại.
function sanitizeAccountId(v) {
  var s = String(v || '').trim();
  return /^[a-zA-Z0-9_-]{1,100}$/.test(s) ? s : '';
}

function genMuse2apiKey() {
  return 'm2a_' + crypto.randomBytes(24).toString('hex');
}

// Đảm bảo demo LUÔN có 1 API key Muse2API để dùng: đã có key (tự quản hay
// thủ công) thì giữ nguyên; chưa có thì TỰ SINH key mới, đánh dấu managed
// và lưu config nguyên tử ngay. Trả về key hiệu lực.
function ensureMuse2apiKey() {
  var k = String(localConfig.muse2apiKey || '').trim();
  if (k) return k;
  localConfig.muse2apiKey = genMuse2apiKey();
  localConfig.muse2apiKeyManaged = true;
  saveConfig();
  return localConfig.muse2apiKey;
}

// Cổng Muse2API sẽ nghe: parse từ muse2apiBase (người dùng có thể đã đổi
// cổng ở Cài đặt nâng cao), không parse được thì mặc định 18610.
function muse2apiPort() {
  try {
    var u = new URL(normalizeMuse2apiBase(localConfig.muse2apiBase));
    var p = parseInt(u.port, 10);
    if (p > 0 && p < 65536) return p;
  } catch (e) {}
  return 18610;
}

// Ghi 1 dòng vào log tiến trình Muse2API (state/muse2api.log, nối tiếp,
// có mốc thời gian). CHỈ ghi sự kiện vận hành — không bao giờ ghi env/key.
function m2aLog(line) {
  try {
    if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(MUSE2API_LOG_FILE, '[' + new Date().toISOString() + '] ' + line + '\n', 'utf8');
  } catch (e) { /* log lỗi thì bỏ qua, không làm hỏng luồng chính */ }
}

function muse2apiDirExists(dir) {
  try { return !!dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory(); } catch (e) { return false; }
}

// Tìm Muse2API theo đúng thứ tự ưu tiên đã chốt. Trả:
// { found, kind: 'portable'|'source'|'notinstalled'|'none', dir, exe, python }
function findMuse2api() {
  var candidates = [
    path.join(ROOT, 'muse2api'),
    path.join(ROOT, '..', 'muse2api'),
    String(localConfig.muse2apiDir || '').trim()
  ];
  var seenDir = {};
  for (var i = 0; i < candidates.length; i++) {
    var dir = candidates[i];
    if (!dir || seenDir[dir]) continue;
    seenDir[dir] = true;
    if (!muse2apiDirExists(dir)) continue;
    var exe = path.join(dir, 'Muse2API_Studio.exe');
    if (fs.existsSync(exe)) {
      return { found: true, kind: 'portable', dir: dir, exe: exe, python: '' };
    }
    var entry = path.join(dir, 'windows_standalone.py');
    if (fs.existsSync(entry)) {
      var venvPy = path.join(dir, '.venv', 'Scripts', 'python.exe');
      if (fs.existsSync(venvPy)) {
        return { found: true, kind: 'source', dir: dir, exe: '', python: venvPy };
      }
      // Có mã nguồn nhưng chưa cài đặt (.venv chưa có) — dừng ở đây luôn:
      // đây rõ ràng là thư mục Muse2API người dùng đã đặt, chỉ thiếu bước cài.
      return { found: true, kind: 'notinstalled', dir: dir, exe: '', python: '' };
    }
    // Thư mục tồn tại nhưng không có dấu hiệu Muse2API -> tìm tiếp ứng viên sau.
  }
  return { found: false, kind: 'none', dir: '', exe: '', python: '' };
}

// ------------------- TỰ TẢI & CÀI MUSE2API (bản 2026.12.10-7) -------------------
// Khi máy người dùng CHƯA có thư mục Muse2API hợp lệ ở cả 3 vị trí tìm
// kiếm, demo TỰ lo nốt khâu cài đặt:
//   tải bản portable chính thức (MUSE2API_DOWNLOAD_URL) về
//   state/downloads/ -> giải nén bằng mini-unzip sẵn có của demo (đã có
//   chống zip-slip từ cơ chế tự cập nhật) -> CHUẨN HOÁ cấu trúc: tìm đệ
//   quy file Muse2API_Studio.exe, thư mục chứa nó là "gốc thật", dời
//   toàn bộ nội dung gốc thật thành thư mục con "muse2api/" NGAY trong
//   thư mục demo (vị trí tìm kiếm số 1) sao cho exe nằm ngay trong
//   muse2api/ và thư mục _internal còn nguyên bên cạnh exe -> quay lại
//   luồng spawn chạy ngầm của bản -6.
// Chống dở dang: tải vào file .part, tải xong mới đổi tên; server bị
// kill -9 giữa lúc tải/giải nén thì lần khởi động sau dọn sạch phần dở
// trong state/downloads/ (cleanupMuse2apiDownloads) và làm lại từ đầu.
// Chỉ 1 lượt tải tại một thời điểm (m2aInstall.active — khoá trong bộ
// nhớ). Đã có thư mục Muse2API hợp lệ -> TUYỆT ĐỐI không tải lại.
// Phân loại lỗi: sự cố MẠNG/tải (không tới được GitHub, HTTP lỗi, đứt
// giữa chừng) -> "download-failed"; gói tải về không giải nén được /
// không đúng cấu trúc portable -> "install-failed". Sau thất bại, demo
// KHÔNG tự thử lại vô hạn — người dùng bấm "↻ Tải lại" (endpoint
// /api/muse2api/install) khi muốn thử lại.

var m2aInstall = {
  active: false,     // đang có 1 lượt cài chạy (tải hoặc giải nén)
  state: 'none',     // none | downloading | extracting | done | failed
  failKind: '',      // download-failed | install-failed (khi state = 'failed')
  pct: null,         // tiến độ tải 0..100, null = chưa biết (chưa có Content-Length)
  gotBytes: 0,
  totalBytes: 0,     // 0 = chưa biết tổng dung lượng
  error: '',         // nguyên nhân thất bại gần nhất (đã phân loại)
  startedAt: 0,
  finishedAt: 0
};

function installFail(msg) {
  var e = new Error(msg);
  e.isInstallFail = true;
  return e;
}

// Dọn phần dở trong state/downloads/ (file .part, file zip chưa kịp xử
// lý, thư mục extract-* còn sót) — gọi lúc server khởi động, khi chắc
// chắn chưa có lượt cài nào đang chạy trong tiến trình này.
function cleanupMuse2apiDownloads() {
  try {
    if (!fs.existsSync(MUSE2API_DOWNLOAD_DIR)) return;
    fs.readdirSync(MUSE2API_DOWNLOAD_DIR).forEach(function (name) {
      try { fs.rmSync(path.join(MUSE2API_DOWNLOAD_DIR, name), { recursive: true, force: true }); } catch (e) {}
    });
    m2aLog('[Cài Muse2API] Đã dọn phần tải dở trong state/downloads/ lúc khởi động.');
  } catch (e) { /* dọn không được thì bỏ qua — không chặn server khởi động */ }
}

// Tìm đệ quy file Muse2API_Studio.exe trong cây vừa giải nén (gói
// portable có thể lồng thêm 1 thư mục cha có tên lạ). Sâu tối đa 5 tầng.
function findExeRecursive(dir, depth) {
  if (depth > 5) return null;
  var entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
  var i, f;
  for (i = 0; i < entries.length; i++) {
    if (entries[i].isFile() && entries[i].name === 'Muse2API_Studio.exe') return path.join(dir, entries[i].name);
  }
  for (i = 0; i < entries.length; i++) {
    if (entries[i].isDirectory()) {
      f = findExeRecursive(path.join(dir, entries[i].name), depth + 1);
      if (f) return f;
    }
  }
  return null;
}

// Tải file theo URL vào destPart (file .part), cập nhật tiến độ vào
// m2aInstall theo từng chunk. fetch tự theo redirect (GitHub Releases
// trả 302 sang kho chứa file). Quá MUSE2API_DOWNLOAD_STALL_MS không có
// thêm byte nào -> abort (mạng treo). Mọi lỗi ở đây là lỗi TẢI.
async function downloadMuse2apiZip(url, destPart) {
  var ctrl = new AbortController();
  var stallTimer = null;
  function armStall() {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(function () { ctrl.abort(); }, MUSE2API_DOWNLOAD_STALL_MS);
  }
  armStall();
  var res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'user-agent': 'ShopeePipelineDemo-Muse2API-Installer' }
    });
  } catch (e) {
    if (stallTimer) clearTimeout(stallTimer);
    throw new Error('Không tải được Muse2API: ' + ((e && e.name === 'AbortError')
      ? 'quá ' + Math.round(MUSE2API_DOWNLOAD_STALL_MS / 1000) + ' giây không có dữ liệu — mạng có vẻ bị treo, thử lại sau.'
      : (((e && e.cause && e.cause.message) || (e && e.message) || String(e)) + ' — kiểm tra mạng/GitHub có vào được không rồi bấm Tải lại.')));
  }
  if (!res.ok || !res.body) {
    if (stallTimer) clearTimeout(stallTimer);
    throw new Error('Không tải được Muse2API: máy chủ trả HTTP ' + res.status + ' — thử lại sau.');
  }
  var total = parseInt(res.headers.get('content-length') || '0', 10);
  m2aInstall.totalBytes = (isFinite(total) && total > 0) ? total : 0;
  m2aInstall.gotBytes = 0;
  m2aInstall.pct = m2aInstall.totalBytes > 0 ? 0 : null;
  var nodeStream = Readable.fromWeb(res.body);
  try {
    await new Promise(function (resolve, reject) {
      var out = fs.createWriteStream(destPart);
      var settled = false;
      function fail(e) { if (!settled) { settled = true; reject(e); } }
      nodeStream.on('data', function (chunk) {
        m2aInstall.gotBytes += chunk.length;
        if (m2aInstall.totalBytes > 0) {
          m2aInstall.pct = Math.min(100, Math.floor(m2aInstall.gotBytes * 100 / m2aInstall.totalBytes));
        }
        armStall();
      });
      nodeStream.on('error', fail);
      out.on('error', fail);
      out.on('finish', function () { if (!settled) { settled = true; resolve(); } });
      nodeStream.pipe(out);
    });
  } catch (e) {
    throw new Error('Tải Muse2API bị đứt giữa chừng: ' + ((e && e.name === 'AbortError')
      ? 'quá lâu không có thêm dữ liệu (mạng treo).'
      : (((e && e.cause && e.cause.message) || (e && e.message) || String(e)))));
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
  }
  if (m2aInstall.totalBytes > 0 && m2aInstall.gotBytes !== m2aInstall.totalBytes) {
    // Không coi là lỗi cứng: một số máy chủ/proxy trả Content-Length
    // không khớp thực tế — bước giải nén sẽ phán quyết file có lành không.
    m2aLog('[Cài Muse2API] Dung lượng tải về (' + m2aInstall.gotBytes + ' byte) khác Content-Length (' + m2aInstall.totalBytes + ') — vẫn thử giải nén.');
  }
  m2aInstall.pct = 100;
}

// Thân quy trình cài (chạy nền — startMuse2apiInstall kích hoạt, không
// ai await trực tiếp ngoài test). Tự ghi trạng thái vào m2aInstall và
// m2aLog; xong xuôi (kể cả thất bại) đều nhả khoá active.
async function runMuse2apiInstall(reason) {
  m2aInstall.state = 'downloading';
  m2aInstall.failKind = '';
  m2aInstall.error = '';
  m2aInstall.pct = null;
  m2aInstall.gotBytes = 0;
  m2aInstall.totalBytes = 0;
  m2aInstall.startedAt = Date.now();
  var partFile = path.join(MUSE2API_DOWNLOAD_DIR, 'muse2api-portable.zip.part');
  var zipFile = path.join(MUSE2API_DOWNLOAD_DIR, 'muse2api-portable.zip');
  var extractDir = path.join(MUSE2API_DOWNLOAD_DIR, 'extract-' + Date.now());
  var phase = 'download'; // download -> install (để phân loại lỗi ở catch)
  try {
    fs.mkdirSync(MUSE2API_DOWNLOAD_DIR, { recursive: true });
    try { fs.rmSync(partFile, { force: true }); } catch (e) {}
    m2aLog('[Cài Muse2API] Bắt đầu tự tải Muse2API (' + reason + ') từ ' + MUSE2API_DOWNLOAD_URL);
    await downloadMuse2apiZip(MUSE2API_DOWNLOAD_URL, partFile);
    fs.renameSync(partFile, zipFile); // tải xong mới đổi tên — .part còn lại = dấu hiệu dở dang
    phase = 'install';
    m2aInstall.state = 'extracting';
    m2aLog('[Cài Muse2API] Tải xong ' + m2aInstall.gotBytes + ' byte — đang giải nén…');
    var buf = fs.readFileSync(zipFile);
    fs.mkdirSync(extractDir, { recursive: true });
    try {
      unzipToDir(buf, extractDir);
    } catch (e) {
      throw installFail('File tải về không giải nén được (' + ((e && e.message) || e) + ') — bản tải về không đúng định dạng zip của bản portable.');
    }
    buf = null;
    var exePath = findExeRecursive(extractDir, 0);
    if (!exePath) {
      throw installFail('Không tìm thấy Muse2API_Studio.exe trong gói vừa tải — bản tải về không đúng cấu trúc của bản portable Muse2API.');
    }
    var realRoot = path.dirname(exePath);
    // Thư mục đích muse2api/ nếu đang tồn tại thì chỉ là thư mục rỗng/
    // không hợp lệ (findMuse2api đã kết luận chưa có bản hợp lệ) — xóa
    // làm sạch rồi chép toàn bộ nội dung gốc thật vào.
    try { fs.rmSync(MUSE2API_TARGET_DIR, { recursive: true, force: true }); } catch (e) {}
    fs.mkdirSync(MUSE2API_TARGET_DIR, { recursive: true });
    fs.cpSync(realRoot, MUSE2API_TARGET_DIR, { recursive: true });
    try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (e) {}
    try { fs.rmSync(zipFile, { force: true }); } catch (e) {}
    var chk = findMuse2api();
    if (!chk.found || chk.kind !== 'portable' || !fs.existsSync(path.join(MUSE2API_TARGET_DIR, 'Muse2API_Studio.exe'))) {
      throw installFail('Đã chép Muse2API vào thư mục muse2api/ nhưng demo vẫn không nhận diện được Muse2API_Studio.exe ở đó.');
    }
    m2aInstall.state = 'done';
    m2aInstall.finishedAt = Date.now();
    m2aLog('[Cài Muse2API] Cài xong vào ' + MUSE2API_TARGET_DIR + ' — chuyển sang khởi động chạy ngầm.');
    apiProbe.at = 0; // trạng thái API thăm dò lại ngay sau khi spawn
    muse2apiEnsureRunning('post-install').then(function (r) {
      if (r && r.message) m2aLog('[Cài Muse2API] Sau cài đặt: ' + r.message);
    }, function () {});
  } catch (e) {
    m2aInstall.state = 'failed';
    m2aInstall.finishedAt = Date.now();
    m2aInstall.failKind = (e && e.isInstallFail) || phase === 'install' ? 'install-failed' : 'download-failed';
    m2aInstall.error = (e && e.message) || String(e);
    m2aLog('[Cài Muse2API] THẤT BẠI (' + m2aInstall.failKind + '): ' + m2aInstall.error);
    try { fs.rmSync(partFile, { force: true }); } catch (e2) {}
    try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (e2) {}
  } finally {
    m2aInstall.active = false;
  }
}

// Kích hoạt quy trình tự cài (chạy nền — giao diện theo dõi qua
// /api/muse-bridge/status). Endpoint /api/muse2api/install và luồng
// ensure đều đi qua đây. Đã có bản hợp lệ -> không làm gì cả.
function startMuse2apiInstall(reason) {
  var d = findMuse2api();
  if (d.found) return { ok: true, already: true, message: 'Đã có thư mục Muse2API hợp lệ — không cần tải lại.' };
  if (m2aInstall.active) return { ok: true, installing: true, message: 'Đang tự tải & cài Muse2API…' };
  if (!m2aSupported()) return { ok: false, error: 'unsupported', message: 'Máy này không phải Windows — demo không tự tải/chạy Muse2API được; hãy tự mở Muse2API như trước.' };
  m2aInstall.active = true;
  m2aInstall.state = 'downloading';
  runMuse2apiInstall(reason || 'ensure'); // chạy nền — KHÔNG await
  return { ok: true, installing: true, message: 'Đang tự tải Muse2API…' };
}

// Quản tiến trình chỉ chạy trên Windows; các móc test
// (MUSE2API_LAUNCH_OVERRIDE, MUSE2API_TEST_FORCE_SUPPORTED=1) thì cho
// phép ở mọi nền để test trên Linux bằng mock.
function m2aSupported() {
  return process.platform === 'win32' ||
    !!String(process.env.MUSE2API_LAUNCH_OVERRIDE || '').trim() ||
    process.env.MUSE2API_TEST_FORCE_SUPPORTED === '1';
}

// Parse nội dung file .env theo đúng cách read_env() của Muse2API
// (windows_standalone.py): bỏ dòng trống và dòng chú thích (#), tách ở
// dấu "=" đầu tiên, cắt khoảng trắng ở key và cắt dấu nháy bao quanh
// value. Trả map { KEY: value }.
function parseMuse2apiEnv(content) {
  var out = {};
  String(content || '').split(/\r?\n/).forEach(function (line) {
    var s = line.trim();
    if (!s || s.charAt(0) === '#') return;
    var eq = s.indexOf('=');
    if (eq < 0) return;
    var k = s.slice(0, eq).trim();
    var v = s.slice(eq + 1).trim().replace(/^["']+|["']+$/g, '');
    if (k) out[k] = v;
  });
  return out;
}

// Đồng bộ MỘT key dùng chung giữa demo và Muse2API qua file .env nằm
// trong thư mục Muse2API d (kết quả findMuse2api) — xem bullet "ĐỒNG
// BỘ KEY QUA .env" ở đầu khối này. Trả key hiệu lực demo nên dùng.
//  - .env có MUSE2API_KEY khác rỗng: NHẬN key đó (nếu khác key demo
//    đang giữ thì cập nhật config: muse2apiKey = key đó,
//    muse2apiKeyManaged = false, lưu atomic) — KHÔNG ghi đè file .env.
//  - .env chưa có key: GHI key của demo vào .env — tạo file nếu chưa
//    có; có file rồi thì chỉ thay đúng dòng MUSE2API_KEY (kể cả dòng
//    rỗng), giữ nguyên mọi dòng khác; kèm dòng MUSE2API_PORT (suy từ
//    muse2apiBase) nếu .env chưa có. Ghi atomic (file tạm -> rename).
// Mọi lỗi đọc/ghi đều được nuốt và rơi về key demo đang giữ — đồng bộ
// là lớp gắn kết, không được làm hỏng luồng spawn/ensure. Key KHÔNG
// bao giờ bị ghi vào log (chỉ ghi sự kiện, không ghi giá trị).
function syncMuse2apiEnvKey(d) {
  var fallback = String(localConfig.muse2apiKey || '').trim();
  try {
    if (!d || !d.dir) return fallback;
    var envPath = path.join(d.dir, '.env');
    var existed = fs.existsSync(envPath);
    var raw = existed ? fs.readFileSync(envPath, 'utf8') : '';
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // bỏ BOM nếu có (read_env của Muse2API đọc utf-8-sig)
    var values = parseMuse2apiEnv(raw);
    var envKey = String(values.MUSE2API_KEY || '').trim();
    if (envKey) {
      if (envKey !== String(localConfig.muse2apiKey || '').trim()) {
        localConfig.muse2apiKey = envKey;
        localConfig.muse2apiKeyManaged = false;
        saveConfig();
        apiProbe.at = 0; // key vừa đổi -> lần /status tới thăm dò lại ngay
        m2aLog('Đã nhận API key từ file .env của Muse2API làm key dùng chung (không ghi đè key sẵn có của nó).');
      }
      return envKey;
    }
    // .env chưa có key -> ghi key của demo vào.
    var key = ensureMuse2apiKey();
    var lines = existed ? raw.split(/\r?\n/) : [];
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    var keyLineDone = false;
    for (var i = 0; i < lines.length; i++) {
      if (/^\s*MUSE2API_KEY\s*=/.test(lines[i])) {
        lines[i] = 'MUSE2API_KEY=' + key;
        keyLineDone = true;
      }
    }
    if (!keyLineDone) lines.push('MUSE2API_KEY=' + key);
    if (!('MUSE2API_PORT' in values)) lines.push('MUSE2API_PORT=' + muse2apiPort());
    var tmp = envPath + '.tmp-demo';
    fs.writeFileSync(tmp, lines.join('\n') + '\n', 'utf8');
    fs.renameSync(tmp, envPath);
    m2aLog('Đã ghi API key của demo vào file .env của Muse2API để hai bên dùng chung một key.');
    return key;
  } catch (e) {
    m2aLog('Đồng bộ key qua .env Muse2API thất bại (' + ((e && e.message) || e) + ') — dùng tạm key demo đang giữ.');
    return fallback || ensureMuse2apiKey();
  }
}

// GHI ÉP 1 key cụ thể vào .env của Muse2API (dùng cho nút "Đổi key
// Muse2API", bản 2026.12.10-11) — khác syncMuse2apiEnvKey ở chỗ hàm
// này KHÔNG nhận key sẵn có trong .env mà THAY bằng key được chỉ định:
// chỉ sửa đúng dòng MUSE2API_KEY (kể cả dòng rỗng), giữ nguyên mọi
// dòng khác; kèm dòng MUSE2API_PORT (suy từ muse2apiBase) nếu .env
// chưa có. Ghi atomic (file tạm -> rename). Trả { ok } hoặc
// { ok:false, error }. Key không bao giờ bị ghi vào log ở đây.
function writeMuse2apiEnvKey(d, key) {
  try {
    if (!d || !d.dir) return { ok: false, error: 'Không xác định được thư mục Muse2API.' };
    var envPath = path.join(d.dir, '.env');
    var existed = fs.existsSync(envPath);
    var raw = existed ? fs.readFileSync(envPath, 'utf8') : '';
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // bỏ BOM như syncMuse2apiEnvKey
    var values = parseMuse2apiEnv(raw);
    var lines = existed ? raw.split(/\r?\n/) : [];
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    var done = false;
    for (var i = 0; i < lines.length; i++) {
      if (/^\s*MUSE2API_KEY\s*=/.test(lines[i])) {
        lines[i] = 'MUSE2API_KEY=' + key;
        done = true;
      }
    }
    if (!done) lines.push('MUSE2API_KEY=' + key);
    if (!('MUSE2API_PORT' in values)) lines.push('MUSE2API_PORT=' + muse2apiPort());
    var tmp = envPath + '.tmp-demo';
    fs.writeFileSync(tmp, lines.join('\n') + '\n', 'utf8');
    fs.renameSync(tmp, envPath);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

// Spawn Muse2API chạy ngầm: portable chạy bằng chế độ dịch vụ
// "--service" (không giao diện), source chạy windows_standalone.py run
// như cũ. Key dùng chung được đồng bộ qua .env của Muse2API TRƯỚC khi
// spawn (syncMuse2apiEnvKey) rồi vẫn truyền kèm env MUSE2API_KEY +
// MUSE2API_PORT (cổng suy từ muse2apiBase) như lớp dự phòng. Trả
// { ok, error?, message? }.
function spawnMuse2api(reason) {
  if (m2aProc.child) return { ok: true, already: true, message: 'Muse2API do demo quản đang chạy rồi.' };
  var d = findMuse2api();
  if (!d.found) return { ok: false, error: 'notfound', message: 'Chưa thấy thư mục Muse2API.' };
  if (d.kind === 'notinstalled') return { ok: false, error: 'notinstalled', message: 'Thư mục Muse2API chưa cài đặt (thiếu .venv).' };
  if (!m2aSupported()) return { ok: false, error: 'unsupported', message: 'Nền tảng này demo không tự chạy Muse2API được.' };
  var key = syncMuse2apiEnvKey(d) || ensureMuse2apiKey();
  var port = muse2apiPort();
  var env = {};
  Object.keys(process.env).forEach(function (k) { env[k] = process.env[k]; });
  env.MUSE2API_KEY = key;
  env.MUSE2API_PORT = String(port);
  var override = String(process.env.MUSE2API_LAUNCH_OVERRIDE || '').trim();
  var cmd, args;
  if (override) {
    var parts = override.split(/\s+/).filter(Boolean);
    cmd = parts[0];
    args = parts.slice(1);
  } else if (d.kind === 'portable') {
    cmd = d.exe;
    // "--service" = chạy thẳng dịch vụ API nền của Muse2API
    // (desktop_service — uvicorn tại 127.0.0.1:MUSE2API_PORT), KHÔNG
    // mở cửa sổ Studio, KHÔNG cần ai bấm nút "Chạy dịch vụ". Chạy exe
    // trơn (args rỗng) chỉ mở giao diện Studio và cổng API không bao
    // giờ mở — chính là lỗi gốc đã sửa ở bản 2026.12.10-9.
    args = ['--service'];
  } else {
    cmd = d.python;
    args = ['windows_standalone.py', 'run'];
  }
  var fd = null;
  try {
    if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });
    fd = fs.openSync(MUSE2API_LOG_FILE, 'a');
  } catch (e) { fd = null; }
  var child = null;
  try {
    child = childProcess.spawn(cmd, args, {
      cwd: d.dir || ROOT,
      env: env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd === null ? 'ignore' : fd, fd === null ? 'ignore' : fd]
    });
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (e2) {} }
    m2aProc.spawnError = (e && e.message) || String(e);
    m2aProc.lastAttemptAt = Date.now();
    m2aLog('Spawn Muse2API THẤT BẠI (' + reason + '): ' + m2aProc.spawnError);
    return { ok: false, error: 'spawnfail', message: m2aProc.spawnError };
  }
  if (fd !== null) { try { fs.closeSync(fd); } catch (e) {} }
  m2aProc.child = child;
  m2aProc.pid = child.pid || null;
  m2aProc.startingAt = Date.now();
  m2aProc.lastAttemptAt = Date.now();
  m2aProc.spawnError = '';
  // Log sự kiện spawn — chỉ loại/cổng/lý do, TUYỆT ĐỐI không log key/env.
  m2aLog('Đã spawn Muse2API (' + (override ? 'override' : d.kind) + ', pid ' + (child.pid || '?') + ', cổng ' + port + (override ? '' : (args.length ? ', tham số: ' + args.join(' ') : '')) + ', lý do: ' + reason + ').');
  child.on('error', function (err) {
    m2aLog('Muse2API (managed) lỗi tiến trình: ' + ((err && err.message) || err));
    if (m2aProc.child === child) { m2aProc.child = null; m2aProc.pid = null; }
    m2aProc.spawnError = (err && err.message) || String(err);
  });
  child.on('exit', function (code, signal) {
    m2aLog('Muse2API (managed) đã thoát (code ' + code + ', signal ' + (signal || '-') + ').');
    if (m2aProc.child === child) { m2aProc.child = null; m2aProc.pid = null; }
    m2aProc.lastExit = { code: code, signal: signal || null, at: new Date().toISOString() };
    apiProbe.at = 0; // tiến trình vừa thoát -> lần /status tới thăm dò lại ngay
  });
  child.unref(); // demo tắt thì Muse2API vẫn chạy ngầm độc lập — KHÔNG kill theo demo
  return { ok: true, pid: child.pid || null, message: 'Đã khởi động Muse2API chạy ngầm.' };
}

var m2aEnsureBusy = false;

// Đảm bảo Muse2API đang chạy: đã có bản do demo quản -> thôi; đã có
// Muse2API nào đó trả lời /healthz ở địa chỉ cấu hình -> KHÔNG spawn
// trùng (kể cả bản chạy bên ngoài / bản managed còn sót từ lần demo trước);
// chưa có gì -> spawn mới. Trước khi thăm dò/spawn đều đồng bộ key dùng
// chung qua .env của Muse2API (syncMuse2apiEnvKey). Dùng lúc server
// demo khởi động + endpoint /api/muse2api/ensure.
async function muse2apiEnsureRunning(reason) {
  if (m2aProc.child) return { ok: true, message: 'Muse2API do demo quản đang chạy.' };
  if (m2aEnsureBusy) return { ok: true, message: 'Đang khởi động Muse2API…' };
  var d = findMuse2api();
  if (!d.found) {
    // Từ bản 2026.12.10-7: chưa có thư mục Muse2API ở cả 3 vị trí ->
    // demo TỰ TẢI & CÀI bản portable (chạy nền; giao diện theo dõi tiến
    // độ qua /api/muse-bridge/status). Nền không hỗ trợ (không phải
    // Windows và không có móc test) thì giữ thông báo như cũ.
    if (!m2aSupported()) return { ok: false, error: 'unsupported', message: 'Máy này không phải Windows — demo không tự tải/chạy Muse2API được; hãy tự mở Muse2API như trước.' };
    if (m2aInstall.active) return { ok: true, installing: true, message: 'Đang tự tải & cài Muse2API — theo dõi tiến độ ở tab 🧰 Công cụ của popup chat.' };
    if (m2aInstall.state === 'failed') {
      // Đã thử cài và thất bại: KHÔNG tự lặp lại vô hạn — chờ người dùng
      // bấm "↻ Tải lại" (endpoint /api/muse2api/install).
      return { ok: false, error: m2aInstall.failKind || 'download-failed', message: 'Lần tự cài Muse2API trước đã thất bại: ' + (m2aInstall.error || 'không rõ nguyên nhân') + ' — bấm "↻ Tải lại Muse2API" ở tab 🧰 Công cụ để thử lại.' };
    }
    var sti = startMuse2apiInstall(reason);
    return { ok: true, installing: true, message: sti.message || 'Đang tự tải Muse2API…' };
  }
  if (d.kind === 'notinstalled') return { ok: false, error: 'notinstalled', message: 'Đã thấy thư mục Muse2API nhưng chưa cài đặt — mở thư mục đó và chạy 01_CAI_DAT.bat 1 lần trước.' };
  if (!m2aSupported()) return { ok: false, error: 'unsupported', message: 'Máy này không phải Windows — demo không tự chạy Muse2API được; hãy tự mở Muse2API như trước.' };
  // KHÔNG còn nhận key .env một cách "mù" ở đây (đổi ở bản
  // 2026.12.10-13): việc khớp key khi NỐI LẠI nay do probeMuse2api tự
  // chữa CÓ KIỂM CHỨNG — key cấu hình bị 401 mới thử key .env, key
  // .env dùng được mới nhận; key cấu hình đang đúng thì không đụng
  // vào config. Đồng bộ key .env vẫn diễn ra bên trong spawnMuse2api
  // cho trường hợp dịch vụ CHƯA chạy và demo sắp spawn (key .env khi
  // đó là key dịch vụ sẽ nạp lúc khởi động).
  m2aEnsureBusy = true;
  try {
    var base = normalizeMuse2apiBase(localConfig.muse2apiBase);
    var alive = false;
    try {
      var h = await muse2apiRaw(base, '/healthz', null, 3000, null);
      alive = h.status >= 200 && h.status < 300;
    } catch (e) { alive = false; }
    if (alive) {
      refreshApiProbe();
      return { ok: true, message: 'Muse2API đã chạy sẵn ở ' + base + ' — demo không spawn trùng.' };
    }
    if (m2aProc.lastAttemptAt && (Date.now() - m2aProc.lastAttemptAt < 5000)) {
      return { ok: true, message: 'Vừa mới thử khởi động Muse2API — chờ ít giây rồi kiểm tra lại trạng thái.' };
    }
    var r = spawnMuse2api(reason);
    if (r.ok) {
      // Muse2API cần ít giây để mở cổng — hẹn thăm dò lại để trạng thái
      // kịp chuyển starting -> ok mà không phải chờ vòng poll thường.
      setTimeout(function () { apiProbe.at = 0; refreshApiProbe(); }, 1500);
      setTimeout(function () { apiProbe.at = 0; refreshApiProbe(); }, 5000);
      setTimeout(function () { apiProbe.at = 0; refreshApiProbe(); }, 12000);
    }
    return r;
  } finally {
    m2aEnsureBusy = false;
  }
}

// Dừng tiến trình managed hiện tại (chờ thoát hẳn, tối đa ~5 giây). Trên
// Windows dùng taskkill /T /F để dọn cả cây tiến trình con (Chromium của
// Muse2API); nền khác SIGTERM rồi SIGKILL dự phòng.
function killM2aChild(child, pid) {
  return new Promise(function (resolve) {
    var done = false;
    function fin() { if (!done) { done = true; resolve(); } }
    if (!child || child.exitCode !== null || child.signalCode) return fin();
    child.once('exit', fin);
    try {
      if (process.platform === 'win32' && pid) {
        var tk = childProcess.spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
        tk.on('error', function () { try { child.kill(); } catch (e) {} });
        tk.on('exit', function (code) { if (code !== 0) { try { child.kill(); } catch (e) {} } });
      } else {
        child.kill('SIGTERM');
        setTimeout(function () { try { child.kill('SIGKILL'); } catch (e) {} }, 2000);
      }
    } catch (e) {}
    setTimeout(fin, 5000);
  });
}

// Khởi động lại: CHỈ áp dụng cho tiến trình do demo quản. Tiến trình chạy
// bên ngoài thì demo không đụng vào (báo rõ để UI hiện hướng dẫn).
async function muse2apiRestartManaged() {
  var child = m2aProc.child;
  if (!child) {
    return { ok: false, error: 'notmanaged', message: 'Demo không quản tiến trình Muse2API nào — bản đang chạy (nếu có) là do bạn tự mở bên ngoài, demo không khởi động lại thay được.' };
  }
  var pid = m2aProc.pid;
  m2aLog('Khởi động lại Muse2API (managed, pid ' + (pid || '?') + ') theo yêu cầu từ giao diện.');
  await killM2aChild(child, pid);
  if (m2aProc.child === child) { m2aProc.child = null; m2aProc.pid = null; }
  apiProbe.at = 0;
  return spawnMuse2api('restart');
}

// Kiểm chứng 1 key Muse2API: chờ /healthz lên rồi gọi /v1/models bằng
// đúng key đó, lặp cho tới deadline (timeoutMs). Trả { ok:true } hoặc
// { ok:false, reason } với reason là tình trạng cuối cùng gặp (không
// bao giờ chứa key).
async function verifyMuse2apiKey(base, key, timeoutMs) {
  var deadline = Date.now() + (timeoutMs || 25000);
  var last = 'dịch vụ chưa trả lời';
  while (Date.now() < deadline) {
    var alive = false;
    try {
      var h = await muse2apiRaw(base, '/healthz', null, 2500, null);
      alive = h.status >= 200 && h.status < 300;
      if (!alive) last = '/healthz trả HTTP ' + h.status;
    } catch (e) { last = 'chưa gọi được Muse2API (' + apiNetText(e) + ')'; }
    if (alive) {
      try {
        var m = await muse2apiRaw(base, '/v1/models', null, 2500, key);
        if (m.status >= 200 && m.status < 300) return { ok: true };
        if (m.status === 401) last = '/v1/models vẫn từ chối key mới (HTTP 401)';
        else last = '/v1/models trả HTTP ' + m.status;
      } catch (e) { last = 'gọi /v1/models lỗi (' + apiNetText(e) + ')'; }
    }
    await new Promise(function (r) { setTimeout(r, 900); });
  }
  return { ok: false, reason: last };
}

var m2aRotateBusy = false;

// ------------------------- ĐỔI KEY MUSE2API (bản 2026.12.10-11) --------
// Nút "🔑 Đổi key Muse2API" ở tab 🧰 Công cụ: 1 click KHÉP KÍN thay
// cho quy trình thủ công nhiều vòng trước đây (tự sửa .env bằng tay ->
// lệch key giữa demo và Muse2API -> trang quản trị kẹt "Chờ API
// key"). Luồng:
//   1. Sinh key mới bằng generator managed sẵn có (genMuse2apiKey).
//   2. Cập nhật config demo: muse2apiKey = key mới,
//      muse2apiKeyManaged = true, lưu atomic.
//   3. Chưa cài Muse2API (notfound/notinstalled) -> dừng ở đây với
//      trạng thái rõ ràng: demo đã đổi key, chưa ghi được .env; lần
//      cài/chạy Muse2API tới, ensure/sync (cơ chế -9) sẽ tự ghi key
//      này vào .env của nó.
//   4. Ghi ÉP key mới vào .env của Muse2API (writeMuse2apiEnvKey —
//      chỉ sửa dòng MUSE2API_KEY, giữ các dòng khác, atomic).
//   5. Khởi động lại dịch vụ cho nó nạp key mới:
//      - Tiến trình MANAGED do demo quản -> dừng + spawn lại
//        --service theo đúng cơ chế restart sẵn có.
//      - Dịch vụ đang chạy EXTERNAL (người dùng tự mở/bấm "Chạy dịch
//        vụ" trong Studio) -> TUYỆT ĐỐI không giết tiến trình lạ: trả
//        needsManualRestart=true để UI hướng dẫn khởi động lại trong
//        Studio (bản external đó đọc lại .env sẽ nạp key mới).
//      - Dịch vụ đang tắt -> spawn mới bằng key mới.
//   6. Kiểm chứng bằng verifyMuse2apiKey (healthz + /v1/models bằng
//      key MỚI) -> state ok | pending.
// BẢO MẬT: key mới chỉ rời server ở dạng CHE (keyHint qua maskKey) —
// không vào response đầy đủ, không vào state/muse2api.log, không vào
// bất kỳ thông điệp lỗi nào.
async function muse2apiRotateKey() {
  if (m2aRotateBusy) {
    return { ok: false, error: 'busy', state: 'busy', message: 'Đang có một lượt đổi key khác chạy — chờ lượt đó xong rồi thử lại.' };
  }
  m2aRotateBusy = true;
  try {
    var base = normalizeMuse2apiBase(localConfig.muse2apiBase);
    var newKey = genMuse2apiKey();
    var d = findMuse2api();
    var out = {
      ok: true, state: '', message: '', error: '',
      keyHint: maskKey(newKey),
      wroteEnv: false, restarted: false, verified: false,
      needsManualRestart: false
    };
    m2aLog('Đổi key Muse2API: bắt đầu lượt đổi key theo yêu cầu từ giao diện (chỉ ghi sự kiện, không ghi giá trị key).');

    // (2) Config demo sang key mới — managed.
    localConfig.muse2apiKey = newKey;
    localConfig.muse2apiKeyManaged = true;
    saveConfig();
    apiProbe.at = 0;

    // (3) Chưa cài Muse2API -> chưa có .env để ghi.
    if (!d.found || d.kind === 'notinstalled') {
      out.state = d.found ? 'notinstalled' : 'notfound';
      out.message = 'Đã đổi key trong demo (key mới: ' + out.keyHint + '), nhưng Muse2API ' +
        (d.found ? 'đã thấy thư mục mà chưa cài đặt xong' : 'chưa có trên máy này') +
        ' nên chưa ghi được vào file .env của nó. Khi Muse2API được cài/chạy lần tới, demo sẽ tự ghi key này vào .env của nó — bạn không cần làm gì thêm.';
      m2aLog('Đổi key Muse2API: demo đã đổi key; chưa ghi được .env vì Muse2API ở trạng thái ' + out.state + '.');
      return out;
    }

    // (4) Ghi ép key mới vào .env.
    var w = writeMuse2apiEnvKey(d, newKey);
    if (!w.ok) {
      out.ok = false;
      out.state = 'envwrite';
      out.error = 'envwrite';
      out.message = 'Không ghi được key mới vào file .env của Muse2API (' + (w.error || 'lỗi lạ') + '). Key trong demo đã đổi nhưng Muse2API vẫn giữ key cũ — hãy kiểm tra thư mục Muse2API có bị khoá/ghi-đè bởi chương trình khác không rồi bấm Đổi key lại.';
      m2aLog('Đổi key Muse2API: ghi .env THẤT BẠI (' + (w.error || '') + ') — demo đã đổi key, Muse2API chưa theo kịp.');
      return out;
    }
    out.wroteEnv = true;
    m2aLog('Đổi key Muse2API: đã ghi key mới vào .env của Muse2API và khớp config demo.');

    // (5) Khởi động lại dịch vụ.
    if (m2aProc.child) {
      var child = m2aProc.child;
      var pid = m2aProc.pid;
      m2aLog('Đổi key Muse2API: khởi động lại tiến trình managed (pid ' + (pid || '?') + ') để nạp key mới.');
      await killM2aChild(child, pid);
      if (m2aProc.child === child) { m2aProc.child = null; m2aProc.pid = null; }
      apiProbe.at = 0;
      var sp = spawnMuse2api('rotate-key');
      if (!sp.ok) {
        out.ok = false;
        out.state = sp.error || 'spawnfail';
        out.error = out.state;
        out.message = 'Đã ghi key mới vào .env nhưng demo không khởi động lại được Muse2API: ' + (sp.message || 'không rõ nguyên nhân') + ' — bấm "▶ Khởi động Muse2API" để chạy nó bằng key mới.';
        return out;
      }
      out.restarted = true;
    } else {
      var alive = false;
      try {
        var h = await muse2apiRaw(base, '/healthz', null, 3000, null);
        alive = h.status >= 200 && h.status < 300;
      } catch (e) { alive = false; }
      if (alive) {
        out.needsManualRestart = true;
        out.state = 'needsManualRestart';
        out.message = 'Đã ghi key mới vào .env của Muse2API và đã khớp key trong demo. NHƯNG dịch vụ Muse2API đang chạy là bản do bạn tự mở (demo không quản) nên demo không khởi động lại thay được — hãy bấm "Chạy lại dịch vụ" trong cửa sổ Studio Muse2API (hoặc tắt hẳn Studio để demo tự quản) để nó nạp key mới từ .env. Sau đó trang quản trị Muse2API sẽ cần đăng nhập lại bằng key mới 1 lần.';
        setApiProbe('badkey', 'Muse2API đang chạy bên ngoài vẫn dùng key CŨ, còn demo vừa đổi sang key mới — tạm thời chưa khớp. Hãy khởi động lại dịch vụ Muse2API trong Studio để nó nạp key mới từ file .env.');
        m2aLog('Đổi key Muse2API: dịch vụ đang chạy EXTERNAL — chờ người dùng khởi động lại trong Studio để nạp key mới.');
        return out;
      }
      var sp2 = spawnMuse2api('rotate-key');
      if (!sp2.ok) {
        out.ok = false;
        out.state = sp2.error || 'spawnfail';
        out.error = out.state;
        out.message = 'Đã ghi key mới vào .env nhưng demo không khởi động được Muse2API: ' + (sp2.message || 'không rõ nguyên nhân') + ' — bấm "▶ Khởi động Muse2API" để chạy nó bằng key mới.';
        return out;
      }
      out.restarted = true;
    }

    // (6) Kiểm chứng bằng key mới.
    var ver = await verifyMuse2apiKey(base, newKey, 25000);
    if (ver.ok) {
      out.verified = true;
      out.state = 'ok';
      out.message = 'Đã đổi key Muse2API xong — key mới (' + out.keyHint + ') đã ghi vào .env của Muse2API, dịch vụ đã khởi động lại và kiểm chứng OK bằng chính key mới. Chat dùng được ngay. Lưu ý: trang quản trị Muse2API sẽ cần đăng nhập lại bằng key mới 1 lần.';
      setApiProbe('ok', 'Đã kết nối Muse2API tại ' + base + ' — server đang chạy và API key (vừa đổi mới) đúng. Sẵn sàng chat.');
      m2aLog('Đổi key Muse2API: kiểm chứng OK — dịch vụ đã chạy bằng key mới.');
    } else {
      out.state = 'pending';
      out.message = 'Đã ghi key mới vào .env và đã khởi động lại Muse2API, nhưng kiểm chứng chưa thông (' + ver.reason + '). Dịch vụ có thể cần thêm ít giây để mở cổng — chờ một lát rồi bấm "🔍 Kiểm tra kết nối".';
      apiProbe.at = 0;
      refreshApiProbe();
      m2aLog('Đổi key Muse2API: đã spawn lại dịch vụ nhưng kiểm chứng chưa thông (' + ver.reason + ').');
    }
    return out;
  } finally {
    m2aRotateBusy = false;
  }
}

// Trạng thái tiến trình Muse2API gộp cho /status: kết hợp nhận diện thư
// mục + tiến trình managed đang giữ + kết quả thăm dò API gần nhất +
// trạng thái TỰ CÀI ĐẶT (bản 2026.12.10-7).
// procState: running-managed | running-external | starting | stopped |
// notinstalled | notfound | key-mismatch | unsupported | downloading |
// extracting | download-failed | install-failed.
// Kèm installState (none|downloading|extracting|done|failed),
// downloadPct (0..100 hoặc null), downloadMB { got, total } (MB, total =
// null khi chưa biết), downloadBytes { got, total } và installError.
//
// NGUỒN SỰ THẬT DUY NHẤT (sửa bản 2026.12.10-8): procState là trạng thái
// TỔNG HỢP cuối cùng, suy theo thứ tự ưu tiên tường minh và CHỈ nhìn
// vào installState cho các pha cài đặt — KHÔNG còn phụ thuộc cờ
// m2aInstall.active phải khớp với state như trước (active chỉ còn là
// khoá chống chạy 2 lượt cài). Trước đây, bất kỳ độ lệch nào giữa 2 cờ
// (state='downloading' nhưng active=false) cũng làm procState tụt về
// 'notfound' GIỮA lúc đang tải, khiến giao diện hiện 2 dòng mâu thuẫn
// nhau ("đang tải" cạnh "chưa thấy thư mục — hãy giải nén thủ công").
// Ưu tiên: installing (downloading > extracting) > failed > notfound >
// notinstalled > unsupported > running > starting > key-mismatch >
// stopped.
function muse2apiProcStatus() {
  var d = findMuse2api();
  var st;
  if (m2aInstall.state === 'downloading') st = 'downloading';
  else if (m2aInstall.state === 'extracting') st = 'extracting';
  else if (!d.found && m2aInstall.state === 'failed') st = m2aInstall.failKind || 'download-failed';
  else if (!d.found) st = 'notfound';
  else if (d.kind === 'notinstalled') st = 'notinstalled';
  else if (!m2aSupported()) st = 'unsupported';
  else if (m2aProc.child) st = (apiProbe.state === 'ok') ? 'running-managed' : 'starting';
  else if (apiProbe.state === 'ok') st = 'running-external';
  else if (apiProbe.state === 'badkey') st = 'key-mismatch';
  else st = 'stopped';
  return {
    found: d.found,
    kind: d.kind,
    dir: d.dir,
    managed: !!localConfig.muse2apiKeyManaged,
    procState: st,
    pid: m2aProc.pid || null,
    canRestart: !!m2aProc.child,
    lastExit: m2aProc.lastExit || null,
    spawnError: m2aProc.spawnError || '',
    installState: m2aInstall.state,
    downloadPct: m2aInstall.pct,
    downloadMB: {
      got: Math.round(m2aInstall.gotBytes / 104857.6) / 10,
      total: m2aInstall.totalBytes > 0 ? Math.round(m2aInstall.totalBytes / 104857.6) / 10 : null
    },
    downloadBytes: { got: m2aInstall.gotBytes, total: m2aInstall.totalBytes > 0 ? m2aInstall.totalBytes : null },
    installError: m2aInstall.error || ''
  };
}

// ------------------------- CLIENT MUSE2API + PHÂN LOẠI LỖI -------------------------

function apiError(msg, type) {
  var e = new Error(msg);
  e.isApiError = true;
  e.errType = type || 'unknown';
  return e;
}

function apiNetText(e) {
  if (e && e.name === 'AbortError') return 'quá thời gian chờ';
  var cause = (e && e.cause && (e.cause.code || e.cause.message)) || '';
  return ((e && e.message) || String(e)) + (cause ? ' (' + cause + ')' : '');
}

// Trích thông điệp lỗi từ body của Muse2API (FastAPI trả {"detail": "..."};
// dạng OpenAI trả {"error": {"message": "..."}}) — đọc phòng thủ nhiều dạng.
function muse2apiErrMessage(data, rawText) {
  if (data && typeof data === 'object') {
    if (typeof data.detail === 'string' && data.detail) return data.detail;
    if (data.error && typeof data.error === 'object' && data.error.message) return String(data.error.message);
    if (typeof data.error === 'string' && data.error) return data.error;
    if (typeof data.message === 'string' && data.message) return data.message;
  }
  var t = String(rawText || '').trim();
  return t ? t.slice(0, 300) : '';
}

// Gọi 1 request tới Muse2API. key=null -> không gửi header Authorization
// (cho /healthz). Trả { status, data, rawText, message }; lỗi mạng/timeout
// thì NÉM ra để nơi gọi phân loại (AbortError = timeout).
async function muse2apiRaw(base, pathname, opts, timeoutMs, key) {
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs);
  var extSignal = opts && opts.signal;
  var onExtAbort = function () { ctrl.abort(); };
  if (extSignal) {
    if (extSignal.aborted) ctrl.abort();
    else extSignal.addEventListener('abort', onExtAbort, { once: true });
  }
  try {
    var headers = {};
    if (opts && opts.body) headers['content-type'] = 'application/json';
    if (key) headers['Authorization'] = 'Bearer ' + key;
    var res = await fetch(normalizeMuse2apiBase(base) + pathname, {
      method: (opts && opts.method) || 'GET',
      headers: headers,
      body: opts ? opts.body : undefined,
      signal: ctrl.signal
    });
    var rawText = await res.text();
    var data = null;
    try { data = JSON.parse(rawText); } catch (e) { data = null; }
    return { status: res.status, data: data, rawText: rawText, message: muse2apiErrMessage(data, rawText) };
  } finally {
    clearTimeout(timer);
    if (extSignal) extSignal.removeEventListener('abort', onExtAbort);
  }
}

// Đọc THUẦN API key trong file .env của Muse2API (thư mục do
// findMuse2api tìm được) — CHỈ đọc, không ghi file, không đụng config.
// Dùng cho cơ chế tự chữa lệch key trong probeMuse2api (bản
// 2026.12.10-13). Mọi lỗi/không có thư mục/không có file -> ''.
function readMuse2apiEnvKey() {
  try {
    var d = findMuse2api();
    if (!d || !d.found || !d.dir) return '';
    var envPath = path.join(d.dir, '.env');
    if (!fs.existsSync(envPath)) return '';
    var raw = fs.readFileSync(envPath, 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // bỏ BOM như syncMuse2apiEnvKey
    return String(parseMuse2apiEnv(raw).MUSE2API_KEY || '').trim();
  } catch (e) { return ''; }
}

// Kiểm tra kết nối Muse2API: GET /healthz (không key) rồi GET /v1/models
// (có key). Phân loại: ok / unreachable / badkey / unknown.
async function probeMuse2api(base, key) {
  base = normalizeMuse2apiBase(base);
  key = String(key || '').trim();
  var h;
  try {
    h = await muse2apiRaw(base, '/healthz', null, MUSE2API_PROBE_TIMEOUT_MS, null);
  } catch (e) {
    return { state: 'unreachable', message: 'Không gọi được Muse2API tại ' + base + ' (' + apiNetText(e) + '). Demo tự tải (lần đầu) và tự chạy Muse2API ngầm — xem trạng thái ở tab 🧰 Công cụ của popup chat.' };
  }
  if (h.status < 200 || h.status >= 300) {
    return { state: 'unknown', message: 'Địa chỉ ' + base + ' có phản hồi nhưng /healthz trả HTTP ' + h.status + (h.message ? ': ' + h.message : '') + ' — có thể đây không phải Muse2API. Kiểm tra lại địa chỉ.' };
  }
  if (!key) {
    return { state: 'badkey', message: 'Muse2API đang chạy tại ' + base + ' nhưng demo CHƯA có API key nào. Từ bản 2026.12.10-6 demo tự sinh key — trạng thái này chỉ xảy ra thoáng qua lúc khởi động; chờ ít giây rồi kiểm tra lại.' };
  }
  var m;
  try {
    m = await muse2apiRaw(base, '/v1/models', null, MUSE2API_PROBE_TIMEOUT_MS, key);
  } catch (e) {
    return { state: 'unreachable', message: 'Muse2API tại ' + base + ' trả lời /healthz nhưng gọi /v1/models lại lỗi (' + apiNetText(e) + '). Thử kiểm tra lại sau ít giây.' };
  }
  if (m.status === 401) {
    // TỰ CHỮA LỆCH KEY KHI NỐI LẠI (bản 2026.12.10-13): dịch vụ đang
    // chạy (healthz vừa OK) nhưng key trong CẤU HÌNH demo bị 401 — thử
    // key trong file .env của Muse2API (nơi key thật của dịch vụ nằm).
    // Key .env DÙNG ĐƯỢC mới nhận làm key dùng chung (muse2apiKey =
    // key .env, muse2apiKeyManaged = false, lưu atomic qua saveConfig)
    // — người dùng không phải nhập lại gì. Cả hai key đều 401 (hoặc
    // không đọc được .env) thì rơi xuống phân loại badkey như cũ ở
    // dưới. Luồng này KHÔNG sinh key mới, KHÔNG thử nguồn key nào
    // khác. Chỉ áp dụng khi key đang thăm dò chính là key cấu hình đã
    // lưu (ô key gõ tay chưa lưu mà sai thì báo badkey thẳng, không
    // tự chữa). Key cấu hình vốn đúng thì không bao giờ vào nhánh này
    // — config không bị đụng vào, managed flag giữ nguyên.
    var cfgKeyHeal = String(localConfig.muse2apiKey || '').trim();
    if (key && key === cfgKeyHeal) {
      var envKeyHeal = readMuse2apiEnvKey();
      if (envKeyHeal && envKeyHeal !== key) {
        var mHeal = null;
        try { mHeal = await muse2apiRaw(base, '/v1/models', null, MUSE2API_PROBE_TIMEOUT_MS, envKeyHeal); } catch (e) { mHeal = null; }
        if (mHeal && mHeal.status >= 200 && mHeal.status < 300) {
          localConfig.muse2apiKey = envKeyHeal;
          localConfig.muse2apiKeyManaged = false;
          saveConfig();
          var healMsg = 'Đã kết nối Muse2API tại ' + base + ' — demo đã tự khớp lại API key theo file .env của Muse2API. Sẵn sàng chat.';
          m2aLog('Đã tự khớp lại API key theo file .env của Muse2API (key trong cấu hình bị từ chối 401; key .env dùng được).');
          setApiProbe('ok', healMsg);
          return { state: 'ok', message: healMsg, healed: true };
        }
      }
    }
    // Key đang kiểm tra CHÍNH LÀ key demo tự sinh/tự quản -> 401 gần như
    // chắc chắn nghĩa là Muse2API đang trả lời ở địa chỉ này là một bản
    // chạy BÊN NGOÀI với key khác (bản do demo spawn luôn dùng đúng key
    // demo truyền qua env).
    if (localConfig.muse2apiKeyManaged && key === String(localConfig.muse2apiKey || '').trim()) {
      return { state: 'badkey', message: 'Muse2API đang chạy ở ' + base + ' TỪ CHỐI key của demo (HTTP 401' + (m.message ? ': ' + m.message : '') + ') — bản đang chạy đó có key khác và KHÔNG dùng chung file .env với bản demo quản (thường là Muse2API mở từ một thư mục khác hẳn). Hãy tắt bản đó để demo tự chạy bản của nó, hoặc dán đúng key của bản đang chạy ở ⚙ Cài đặt nâng cao.' };
    }
    return { state: 'badkey', message: 'Muse2API từ chối API key (HTTP 401' + (m.message ? ': ' + m.message : '') + '). Key sai hoặc đã bị đổi — kiểm tra lại key ở ⚙ Cài đặt nâng cao (tab 🧰 Công cụ).' };
  }
  if (m.status < 200 || m.status >= 300) {
    return { state: 'unknown', message: 'Muse2API /v1/models trả HTTP ' + m.status + (m.message ? ': ' + m.message : '') + '.' };
  }
  return { state: 'ok', message: 'Đã kết nối Muse2API tại ' + base + ' — server đang chạy và API key đúng. Sẵn sàng chat.' };
}

// Trạng thái kết nối Muse2API gần nhất (runtime, không lưu đĩa): suy từ
// lần thăm dò / lần gọi chat gần nhất. /status chỉ ĐỌC trạng thái này và
// kích thăm dò nền khi quá hạn — không chặn response chờ mạng.
var apiProbe = { state: 'unknown', message: '', at: 0, probing: false };

function setApiProbe(state, message) {
  apiProbe.state = state;
  apiProbe.message = message || '';
  apiProbe.at = Date.now();
}

function currentApiState() {
  if (!String(localConfig.muse2apiKey || '').trim()) return 'unset';
  // Tiến trình managed vừa spawn, API chưa kịp lên -> 'starting' thay vì
  // 'unreachable' để UI báo "đang khởi động" cho đúng thực tế. Riêng
  // badkey thì vẫn để nguyên (lỗi thật, không phải đang lên).
  if (m2aProc.child && apiProbe.state !== 'ok' && apiProbe.state !== 'badkey') return 'starting';
  return apiProbe.state || 'unknown';
}

function refreshApiProbe() {
  var key = String(localConfig.muse2apiKey || '').trim();
  if (!key) {
    setApiProbe('unset', 'Chưa có API key Muse2API — demo sẽ tự sinh key khi khởi động xong; chờ ít giây rồi kiểm tra lại.');
    return;
  }
  if (apiProbe.probing || (Date.now() - apiProbe.at < MUSE2API_PROBE_TTL_MS)) return;
  apiProbe.probing = true;
  probeMuse2api(localConfig.muse2apiBase, key).then(function (r) {
    setApiProbe(r.state, r.message);
    apiProbe.probing = false;
  }, function () { apiProbe.probing = false; });
}

// Gọi chat 1 prompt tới Muse2API (kiểu OpenAI, stream:false). Trả nội
// dung text của choices[0].message.content; lỗi thì ném apiError đã phân
// loại (unreachable / badkey / noaccount / timeout / unknown).
// accountId (tuỳ chọn): tài khoản Muse2API được GHIM cho làn của job —
// có thì gắn trường account_id vào body để Muse2API chạy đúng tài
// khoản đó; rỗng thì KHÔNG gắn (Muse2API tự chọn như mặc định).
async function callMuse2apiChat(prompt, accountId, thread) {
  var base = normalizeMuse2apiBase(localConfig.muse2apiBase);
  var key = String(localConfig.muse2apiKey || '').trim();
  if (!key) {
    throw apiError('Demo chưa có API key Muse2API — chờ ít giây để demo tự sinh key rồi gửi lại (hoặc xem trạng thái ở tab 🧰 Công cụ).', 'badkey');
  }
  var accId = sanitizeAccountId(accountId);
  var payload = {
    model: 'muse-spark',
    messages: [{ role: 'user', content: prompt }],
    stream: false
  };
  if (accId) payload.account_id = accId;
  var r;
  var abortCtrl = thread ? new AbortController() : null;
  if (abortCtrl && thread.abortCtrls) thread.abortCtrls.add(abortCtrl);
  try {
    r = await muse2apiRaw(base, '/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: abortCtrl ? abortCtrl.signal : undefined
    }, MUSE2API_TIMEOUT_MS, key);
  } catch (e) {
    if (abortCtrl && thread.abortCtrls) thread.abortCtrls.delete(abortCtrl);
    if (e && e.name === 'AbortError') {
      throw apiError('Muse2API quá ' + Math.round(MUSE2API_TIMEOUT_MS / 1000) + ' giây không trả lời (timeout). Muse2API có thể đang bận hoặc tài khoản Muse bị chậm — thử gửi lại sau.', 'timeout');
    }
    throw apiError('Không gọi được Muse2API tại ' + base + ' (' + apiNetText(e) + '). Demo tự tải (lần đầu) và tự chạy Muse2API ngầm — kiểm tra trạng thái ở tab 🧰 Công cụ rồi gửi lại.', 'unreachable');
  }
  if (abortCtrl && thread.abortCtrls) thread.abortCtrls.delete(abortCtrl);
  if (r.status === 401) {
    throw apiError('Muse2API từ chối API key (HTTP 401' + (r.message ? ': ' + r.message : '') + '). Nếu đang có Muse2API chạy bên ngoài với key khác, hãy tắt nó để demo tự quản; nếu bạn dùng key thủ công, kiểm tra lại key ở ⚙ Cài đặt nâng cao (tab 🧰 Công cụ) rồi gửi lại.', 'badkey');
  }
  if (r.status === 400 && String(r.rawText || '').indexOf('没有可用账号') !== -1) {
    throw apiError('Muse2API chưa có tài khoản Muse khả dụng (' + (r.message || '没有可用账号') + '). Hãy mở TRANG QUẢN TRỊ Muse2API (nút "Mở trang quản trị Muse2API" ở tab 🧰 Công cụ) và ĐĂNG NHẬP / IMPORT COOKIE tài khoản Muse 1 lần, rồi gửi lại.', 'noaccount');
  }
  if (r.status < 200 || r.status >= 300) {
    throw apiError('Muse2API trả HTTP ' + r.status + (r.message ? ': ' + r.message : '') + '.', 'unknown');
  }
  var content = (r.data && Array.isArray(r.data.choices) && r.data.choices[0] && r.data.choices[0].message)
    ? r.data.choices[0].message.content : null;
  if (typeof content !== 'string' || !content.trim()) {
    throw apiError('Muse2API trả HTTP ' + r.status + ' nhưng không có nội dung trả lời (choices[0].message.content rỗng). Thử gửi lại sau.', 'unknown');
  }
  return content;
}

// ------------------------- VÒNG XỬ LÝ HÀNG ĐỢI CHAT (nội bộ server) -------------------------

// Chốt kết quả 1 job: trích từ khóa (phẳng hoặc theo nhóm cho đào sâu),
// ghi lịch sử chat, lưu đĩa — đúng pipeline kết quả như cơ chế cũ. Job đã
// có kết quả (vd watchdog chốt trước) thì bỏ qua, không ghi lịch sử 2 lần.
function finishBridgeJob(job, ok, text, errInfo) {
  if (job.status === 'done' || job.status === 'error') return;
  job.ok = ok;
  job.text = ok ? String(text || '') : '';
  job.error = ok ? '' : ((errInfo && errInfo.message) || 'Muse2API báo lỗi không rõ lý do');
  job.errorType = ok ? '' : ((errInfo && errInfo.type) || 'unknown');
  if (ok && job.type === 'deepdive') {
    var parsedDd = parseGroupedKeywords(job.text);
    job.groups = parsedDd.groups;
    job.keywords = parsedDd.flat;
  } else if (ok && job.wrap === 'keywords') {
    // Job XIN TỪ KHÓA gửi từ tab 🔑 Từ khóa: trích từ khóa (kể cả list
    // trơn) để khối hiện NGAY trong tab Từ khóa — yêu cầu cứng: hỏi từ
    // tab Từ khóa thì từ khóa về tab Từ khóa.
    job.groups = null;
    job.keywords = extractKeywords(job.text);
  } else {
    // Chat thường ở tab 💬 Chat: KHÔNG trích từ khóa, không tạo khối —
    // câu trả lời chỉ nằm trong lịch sử chat như một tin nhắn thường.
    job.groups = null;
    job.keywords = [];
  }
  job.status = ok ? 'done' : 'error';
  job.finishedAt = new Date().toISOString();
  bridge.history.push({
    role: 'assistant', at: job.finishedAt, jobId: job.id,
    ok: ok,
    text: ok ? job.text : ('⚠ ' + job.error),
    errorType: ok ? '' : job.errorType,
    keywords: job.keywords,
    groups: job.groups || null,
    type: job.type || 'chat',
    wrap: job.wrap || '',
    seed: job.seed || null
  });
  if (bridge.history.length > 120) bridge.history = bridge.history.slice(-120);
  saveBridge();
}

// ------------------ 2 LÀN XỬ LÝ SONG SONG (bản 2026.12.10-13) ------------------
// Hàng đợi chat tách 2 làn chạy ĐỒNG THỜI, mỗi làn vẫn tuần tự nội bộ:
//  - làn 'chat': job chat thường.
//  - làn 'keywords': job đào sâu + job xin từ khóa (cờ wrap 'keywords').
// Mỗi làn khi gọi Muse2API gắn account_id = tài khoản được ghim cho làn
// đó trong config (rỗng = không gắn, Muse2API tự chọn). Hai làn cùng
// ghim MỘT tài khoản thì tự xếp hàng theo tài khoản hiệu dụng (làn sau
// chờ làn trước nhả) — không bao giờ có 2 request cùng account_id chạy
// đồng thời từ demo. Đếm chờ/chạy toàn cục ở bridgePublicStatus vẫn là
// tổng 2 làn như cũ. Job lưu bền theo cơ chế bridge hiện có; restart
// thì loadBridge đưa job 'running' dở về 'queued' và mỗi làn chạy tiếp
// job của mình — finishBridgeJob chống chốt 2 lần.

function jobLane(job) {
  return (job && (job.type === 'deepdive' || job.wrap === 'keywords')) ? 'keywords' : 'chat';
}

function laneAccountId(lane) {
  return lane === 'keywords'
    ? sanitizeAccountId(localConfig.muse2apiKeywordAccountId)
    : sanitizeAccountId(localConfig.muse2apiChatAccountId);
}

var bridgeLaneBusy = { chat: false, keywords: false };
var bridgeLaneRunning = { chat: null, keywords: null }; // jobId đang chạy của từng làn

// Làn này có phải chờ vì làn kia đang chạy 1 job CÙNG tài khoản ghim?
function laneAccountBlocked(lane) {
  var pin = laneAccountId(lane);
  if (!pin) return false;
  var other = lane === 'chat' ? 'keywords' : 'chat';
  return bridgeLaneRunning[other] !== null && laneAccountId(other) === pin;
}

function kickBridgeQueue() {
  kickBridgeLane('chat');
  kickBridgeLane('keywords');
}

function kickBridgeLane(lane) {
  if (bridgeLaneBusy[lane]) return;
  bridgeLaneBusy[lane] = true;
  processBridgeLane(lane).then(function (res) {
    bridgeLaneBusy[lane] = false;
    // Thoát vì bị chặn tài khoản ghim chung -> KHÔNG đá lại: làn kia
    // đang chạy job giữ tài khoản đó, khi nó xong nó sẽ tự đá lại.
    if (res !== 'blocked') rekickIfQueued();
  }, function (e) {
    bridgeLaneBusy[lane] = false;
    console.error('Lỗi vòng xử lý hàng đợi chat (làn ' + lane + '):', (e && e.message) || e);
    rekickIfQueued();
  });
}

// Sau khi 1 làn nhả: CHỈ đá lại khi còn job queued thuộc 1 làn đang
// RẢNH (vd làn đó vừa hết bị chặn tài khoản ghim chung). Job queued
// thuộc làn đang BẬN thì chính vòng lặp của làn đó tự nhặt tiếp —
// đá lại chỉ tổ quay vòng. TUYỆT ĐỐI không đá lại vô điều kiện:
// processBridgeLane hết việc sẽ resolve ngay, đá lại vô điều kiện /
// đá làn đang bận đều tạo vòng lặp microtask vô hạn làm nghẽn event
// loop (đơ toàn bộ server — đã gặp 2 lần khi test -13).
function rekickIfQueued() {
  var lanes = ['chat', 'keywords'];
  for (var i = 0; i < lanes.length; i++) {
    if (bridgeLaneBusy[lanes[i]]) continue;
    var laneName = lanes[i];
    var has = bridge.jobs.some(function (j) { return j.status === 'queued' && jobLane(j) === laneName; });
    if (has) { kickBridgeQueue(); return; }
  }
}

// Xử lý TUẦN TỰ từng job queued CỦA LÀN NÀY: gọi Muse2API (gắn
// account_id đã ghim cho làn) -> chốt kết quả -> job kế tiếp của làn.
// Lỗi 1 job không chặn các job sau trong làn.
async function processBridgeLane(lane) {
  for (;;) {
    var job = null;
    for (var i = 0; i < bridge.jobs.length; i++) {
      if (bridge.jobs[i].status === 'queued' && jobLane(bridge.jobs[i]) === lane) { job = bridge.jobs[i]; break; }
    }
    if (!job) return 'done';
    if (laneAccountBlocked(lane)) return 'blocked'; // chờ làn kia nhả tài khoản ghim chung; nó xong sẽ kick lại
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    job.error = '';
    job.errorType = '';
    bridgeLaneRunning[lane] = job.id;
    saveBridge();
    try {
      var text = await callMuse2apiChat(job.prompt, laneAccountId(lane) || null);
      if (job.status !== 'running') { bridgeLaneRunning[lane] = null; continue; } // watchdog đã chốt job này trong lúc chờ
      finishBridgeJob(job, true, text, null);
      setApiProbe('ok', 'Đã kết nối Muse2API — server đang chạy và API key đúng. Sẵn sàng chat.');
    } catch (e) {
      if (job.status !== 'running') { bridgeLaneRunning[lane] = null; continue; }
      var et = (e && e.errType) || 'unknown';
      var em = String((e && e.message) || e);
      finishBridgeJob(job, false, '', { type: et, message: em });
      if (et === 'badkey' || et === 'noaccount' || et === 'unreachable') setApiProbe(et, em);
    }
    bridgeLaneRunning[lane] = null;
  }
}

// Watchdog: job running quá BRIDGE_JOB_STALE_MS mà vòng xử lý chưa chốt
// được (đường gọi API treo bất thường ngoài tầm AbortController) -> chốt
// lỗi timeout để hàng đợi không kẹt.
function bridgeFailStaleJobs() {
  var now = Date.now(), changed = false;
  bridge.jobs.forEach(function (j) {
    if (j.status === 'running' && j.startedAt &&
        (now - new Date(j.startedAt).getTime() > BRIDGE_JOB_STALE_MS)) {
      finishBridgeJob(j, false, '', {
        type: 'timeout',
        message: 'Job chờ Muse2API quá ' + Math.round(BRIDGE_JOB_STALE_MS / 1000) + ' giây mà chưa xong — đã chốt lỗi timeout. Thử gửi lại sau.'
      });
      changed = true;
    }
  });
  if (changed && typeof rekickIfQueued === 'function') rekickIfQueued();
  return changed;
}
setInterval(bridgeFailStaleJobs, 5000);

function bridgePublicStatus() {
  bridgeFailStaleJobs();
  refreshApiProbe();
  var queued = 0, running = 0;
  bridge.jobs.forEach(function (j) {
    if (j.status === 'queued') queued++;
    else if (j.status === 'running') running++;
  });
  var st = currentApiState();
  var proc = muse2apiProcStatus();
  // Đang TỰ CÀI Muse2API thì MỌI vị trí hiển thị phải cùng một kết
  // luận "đang cài" (sửa bản 2026.12.10-8): ghi đè apiMessage (vốn là
  // thông điệp thăm dò kiểu "Không gọi được Muse2API…") bằng thông
  // điệp đang-cài, để dòng trạng thái ở tab Chat không mâu thuẫn với
  // dòng tiến độ ở tab Công cụ.
  var apiMsg;
  if (st === 'unset') {
    apiMsg = 'Chưa có API key Muse2API — demo sẽ tự sinh key khi khởi động xong; chờ ít giây rồi kiểm tra lại.';
  } else if (proc.procState === 'downloading' || proc.procState === 'extracting') {
    apiMsg = 'Demo đang tự tải & cài Muse2API — xem tiến độ ở tab 🧰 Công cụ của popup chat. Cài xong là Muse2API tự chạy và chat dùng được ngay.';
  } else {
    apiMsg = apiProbe.message || '';
  }
  return {
    ok: true,
    apiConfigured: !!String(localConfig.muse2apiKey || '').trim(),
    apiState: st,
    apiMessage: apiMsg,
    base: normalizeMuse2apiBase(localConfig.muse2apiBase),
    muse2apiProc: proc,
    queueLength: queued,
    runningCount: running,
    jobs: bridge.jobs.slice(-10).map(function (j) {
      return {
        id: j.id, prompt: j.displayPrompt || j.prompt, status: j.status,
        type: j.type || 'chat', wrap: j.wrap || '', seed: j.seed || null,
        createdAt: j.createdAt, startedAt: j.startedAt, finishedAt: j.finishedAt,
        ok: j.ok, error: j.error || '', errorType: j.errorType || '',
        keywordCount: (j.keywords || []).length,
        groupCount: (j.groups || []).length
      };
    }),
    history: bridge.history,
    templates: bridge.templates,
    replyForm: bridge.replyForm
  };
}

function genTplId() {
  return 'tp' + Date.now().toString(36) + Math.floor(Math.random() * 1e5).toString(36);
}

// ------------------------- ENGINE TỰ CẬP NHẬT QUA GITHUB -------------------------
// Luồng: đọc release mới nhất của repo (GET /repos/{owner}/{repo}/releases/
// latest) -> so phiên bản trong tag với file VERSION hiện tại -> khi người
// dùng bấm Cập nhật: tải asset zip của release (asset tên
// shopee-pipeline-demo.zip; không có asset thì dùng zipball_url) -> giải nén
// bằng mini-unzip thuần Node (máy Windows của người dùng có thể không có
// unzip) -> sao lưu code hiện tại vào backup/<phiên bản cũ> (giữ tối đa 3
// bản) -> thay CHỈ file code trong UPDATE_CODE_FILES/UPDATE_CODE_DIRS (không
// bao giờ đụng config.local.json và state/) -> node --check server.js mới:
// đạt thì server TỰ KHỞI ĐỘNG LẠI (từ bản 2026.12.10-7 — xem
// scheduleSelfRestart bên dưới) và trang web tự nạp lại; lỗi thì TỰ KHÔI
// PHỤC từ bản sao lưu vừa tạo và KHÔNG khởi động lại.

function updateError(msg, type) {
  var e = new Error(msg);
  e.isUpdateError = true;
  e.errType = type || 'unknown';
  return e;
}

function ghNetText(e) {
  if (e && e.name === 'AbortError') return 'quá thời gian chờ ' + Math.round(GITHUB_TIMEOUT_MS / 1000) + ' giây';
  return (e && e.message) || String(e);
}

// Chuẩn hoá repo người dùng nhập: chấp nhận "owner/repo", "github.com/
// owner/repo" hoặc URL đầy đủ (có/không có .git ở cuối).
function parseGithubRepo(input) {
  var s = String(input || '').trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^github\.com\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  var parts = s.split('/');
  if (parts.length !== 2) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(parts[1])) return null;
  return parts[0] + '/' + parts[1];
}

// So sánh phiên bản dạng "2026.12.10-2" / "v1.2.3": tách mọi cụm số rồi so
// từng cụm theo số học (tránh lỗi so chuỗi "10" < "2").
function compareVersions(a, b) {
  function parts(v) {
    return String(v || '').replace(/^v/i, '').split(/[^0-9]+/)
      .filter(function (s) { return s !== ''; }).map(function (s) { return Number(s); });
  }
  var pa = parts(a), pb = parts(b), n = Math.max(pa.length, pb.length);
  for (var i = 0; i < n; i++) {
    var x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function ghHeaders(token, accept) {
  var h = {
    'accept': accept || 'application/vnd.github+json',
    'user-agent': 'shopee-pipeline-demo-updater',
    'x-github-api-version': '2022-11-28'
  };
  if (token) h.authorization = 'Bearer ' + token;
  return h;
}

async function ghFetch(url, token, accept) {
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, GITHUB_TIMEOUT_MS);
  try {
    return await fetch(url, { headers: ghHeaders(token, accept), signal: ctrl.signal, redirect: 'follow' });
  } finally { clearTimeout(timer); }
}

// Đọc release mới nhất; phân loại lỗi rõ ràng:
//  - đọc thông tin repo trước: 404/401/403 ở bước này = repo không tồn tại
//    hoặc token sai/thiếu quyền (repo Private mà token sai cũng trả 404);
//  - repo đọc được nhưng releases/latest trả 404 = repo chưa có release nào;
//  - lỗi mạng/timeout = 'network'.
async function fetchLatestRelease(repoFull, token) {
  var metaRes;
  try { metaRes = await ghFetch(GITHUB_API + '/repos/' + repoFull, token); }
  catch (e) { throw updateError('Không gọi được GitHub để kiểm tra cập nhật: ' + ghNetText(e), 'network'); }
  if (metaRes.status === 404 || metaRes.status === 401 || metaRes.status === 403) {
    throw updateError('Không thấy repo "' + repoFull + '" hoặc GitHub token sai/thiếu quyền (GitHub trả HTTP ' + metaRes.status + '). Kiểm tra lại ô Repo (dạng owner/tên-repo) và ô Token — repo Private bắt buộc phải có token có quyền đọc nội dung repo.', 'repo');
  }
  if (!metaRes.ok) throw updateError('GitHub trả HTTP ' + metaRes.status + ' khi đọc thông tin repo "' + repoFull + '".', 'unknown');
  var relRes;
  try { relRes = await ghFetch(GITHUB_API + '/repos/' + repoFull + '/releases/latest', token); }
  catch (e) { throw updateError('Không gọi được GitHub để kiểm tra cập nhật: ' + ghNetText(e), 'network'); }
  if (relRes.status === 404) {
    throw updateError('Repo "' + repoFull + '" chưa có bản phát hành (release) nào — chưa có gì để cập nhật. Bản mới phải được đăng lên repo dưới dạng Release kèm file shopee-pipeline-demo.zip.', 'norelease');
  }
  if (relRes.status === 401 || relRes.status === 403) {
    throw updateError('GitHub token sai hoặc thiếu quyền đọc release của repo (GitHub trả HTTP ' + relRes.status + ').', 'repo');
  }
  if (!relRes.ok) throw updateError('GitHub trả HTTP ' + relRes.status + ' khi đọc release mới nhất.', 'unknown');
  var rel = null;
  try { rel = await relRes.json(); } catch (e) { rel = null; }
  if (!rel || !rel.tag_name) throw updateError('GitHub trả dữ liệu release không đọc được (thiếu tag_name).', 'unknown');
  return rel;
}

// Kiểm tra cập nhật thuần (không thay đổi gì trên đĩa). Thứ tự ưu tiên repo:
// giá trị truyền vào (từ ô nhập) → repo đã lưu trong config → repo MẶC ĐỊNH
// của dự án (DEFAULT_GITHUB_REPO, cài sẵn). Nhờ mức mặc định này, người dùng
// không còn bị chặn bởi lỗi "Chưa nhập Repo" — bấm Kiểm tra là chạy ngay.
async function checkUpdate(repoInput, tokenInput) {
  var repoFull = parseGithubRepo(repoInput !== undefined && repoInput !== null && String(repoInput).trim() ? repoInput : localConfig.githubRepo)
    || parseGithubRepo(DEFAULT_GITHUB_REPO);
  if (!repoFull) {
    throw updateError('Repo GitHub không hợp lệ và repo mặc định của dự án cũng không đọc được — hãy báo lại lỗi này.', 'repo');
  }
  var token = (tokenInput !== undefined && tokenInput !== null) ? String(tokenInput).trim() : String(localConfig.githubToken || '').trim();
  var rel = await fetchLatestRelease(repoFull, token);
  var latest = String(rel.tag_name || '').replace(/^v/i, '').trim();
  var hasUpdate = !!latest && compareVersions(latest, APP_VERSION) > 0;
  return {
    repo: repoFull,
    currentVersion: APP_VERSION,
    latestVersion: latest,
    hasUpdate: hasUpdate,
    releaseName: String(rel.name || ''),
    notes: String(rel.body || ''),
    publishedAt: rel.published_at || rel.created_at || null,
    release: rel
  };
}

// Mini-unzip thuần Node: đọc Central Directory ở cuối file, hỗ trợ method 0
// (stored) và 8 (deflate qua zlib.inflateRawSync) — đủ cho gói zip thông
// thường do GitHub/demo tạo. Chặn zip-slip (bỏ qua mọi entry chứa "..").
function unzipToDir(buf, destDir) {
  var eocd = -1;
  var floor = Math.max(0, buf.length - 22 - 65536);
  for (var i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('File tải về không phải file zip hợp lệ (không tìm thấy phần cuối file zip).');
  var count = buf.readUInt16LE(eocd + 10);
  var p = buf.readUInt32LE(eocd + 16);
  var extracted = 0;
  for (var n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('File zip bị hỏng (mục lục trung tâm không đọc được).');
    var method = buf.readUInt16LE(p + 10);
    var compSize = buf.readUInt32LE(p + 20);
    var nameLen = buf.readUInt16LE(p + 28);
    var extraLen = buf.readUInt16LE(p + 30);
    var commentLen = buf.readUInt16LE(p + 32);
    var localOff = buf.readUInt32LE(p + 42);
    var name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('File zip bị hỏng (header của file "' + name + '" không đọc được).');
    var lNameLen = buf.readUInt16LE(localOff + 26);
    var lExtraLen = buf.readUInt16LE(localOff + 28);
    var dataStart = localOff + 30 + lNameLen + lExtraLen;
    var comp = buf.slice(dataStart, dataStart + compSize);
    var clean = name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.split('/').indexOf('..') !== -1) continue; // chặn zip-slip
    var dest = path.join(destDir, clean);
    if (clean.endsWith('/')) { fs.mkdirSync(dest, { recursive: true }); continue; }
    var data;
    if (method === 0) data = comp;
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error('File zip dùng kiểu nén không hỗ trợ (method ' + method + ') ở file "' + name + '".');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    extracted++;
  }
  return extracted;
}

// Tìm thư mục gốc của gói đã giải nén: nơi chứa server.js — gói zip của demo
// nằm phẳng ở gốc; zipball của GitHub thì nằm trong 1 thư mục con duy nhất
// dạng owner-repo-<sha>. Tìm sâu tối đa 2 tầng.
function findPackageRoot(dir, depth) {
  if (fs.existsSync(path.join(dir, 'server.js'))) return dir;
  if (depth >= 2) return null;
  var subs = [];
  try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter(function (d) { return d.isDirectory(); }); }
  catch (e) { return null; }
  for (var i = 0; i < subs.length; i++) {
    var found = findPackageRoot(path.join(dir, subs[i].name), depth + 1);
    if (found) return found;
  }
  return null;
}

// Sao chép ĐÚNG tập file code (UPDATE_CODE_FILES + UPDATE_CODE_DIRS) từ
// fromDir sang toDir. Không bao giờ chạm config.local.json / state/.
function copyCodeSet(fromDir, toDir) {
  UPDATE_CODE_FILES.forEach(function (f) {
    var s = path.join(fromDir, f);
    if (fs.existsSync(s) && fs.statSync(s).isFile()) {
      fs.mkdirSync(toDir, { recursive: true });
      fs.copyFileSync(s, path.join(toDir, f));
    }
  });
  UPDATE_CODE_DIRS.forEach(function (d) {
    var s = path.join(fromDir, d);
    if (fs.existsSync(s) && fs.statSync(s).isDirectory()) {
      var dest = path.join(toDir, d);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(s, dest, { recursive: true });
    }
  });
}

// Giữ tối đa MAX_BACKUPS thư mục sao lưu (xóa bản cũ nhất trước).
function pruneBackups() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return;
    var dirs = fs.readdirSync(BACKUP_DIR, { withFileTypes: true })
      .filter(function (d) { return d.isDirectory(); })
      .map(function (d) {
        var full = path.join(BACKUP_DIR, d.name);
        var mt = 0;
        try { mt = fs.statSync(full).mtimeMs; } catch (e) {}
        return { name: d.name, full: full, mt: mt };
      })
      .sort(function (a, b) { return b.mt - a.mt; });
    dirs.slice(MAX_BACKUPS).forEach(function (d) {
      try { fs.rmSync(d.full, { recursive: true, force: true }); } catch (e) {}
    });
  } catch (e) { console.error('Lỗi dọn thư mục backup:', e.message); }
}

function anyThreadRunning() {
  var running = [];
  threadOrder.forEach(function (id) { if (threads[id] && threads[id].running) running.push(threadLabel(threads[id])); });
  return running;
}

// Thực hiện cập nhật thật. Ném updateError khi thất bại (đã tự khôi phục
// nếu thất bại xảy ra sau bước thay file).
async function applyUpdate(repoInput, tokenInput) {
  var chk = await checkUpdate(repoInput, tokenInput);
  if (!chk.hasUpdate) {
    return { updated: false, currentVersion: APP_VERSION, latestVersion: chk.latestVersion, repo: chk.repo,
      message: 'Đang ở bản mới nhất (' + APP_VERSION + ') — repo chưa có bản nào mới hơn.' };
  }
  var rel = chk.release;
  var token = (tokenInput !== undefined && tokenInput !== null) ? String(tokenInput).trim() : String(localConfig.githubToken || '').trim();
  // Chọn nguồn tải: ưu tiên asset tên shopee-pipeline-demo.zip (dùng API URL
  // + Accept octet-stream khi có token để tải được cả ở repo Private); không
  // có asset thì dùng zipball_url (zip mã nguồn của tag).
  var assets = Array.isArray(rel.assets) ? rel.assets : [];
  var asset = null;
  assets.forEach(function (a) { if (a && a.name === 'shopee-pipeline-demo.zip') asset = a; });
  var dlUrl = '', dlAccept = null;
  if (asset && asset.url && token) { dlUrl = asset.url; dlAccept = 'application/octet-stream'; }
  else if (asset && asset.browser_download_url) { dlUrl = asset.browser_download_url; }
  else if (rel.zipball_url) { dlUrl = rel.zipball_url; }
  if (!dlUrl) throw updateError('Release ' + chk.latestVersion + ' không có file shopee-pipeline-demo.zip đính kèm và cũng không có zipball để tải.', 'unknown');

  var buf;
  try {
    var dlRes = await ghFetch(dlUrl, token, dlAccept);
    if (!dlRes.ok) throw updateError('Tải gói cập nhật thất bại: GitHub trả HTTP ' + dlRes.status + '.', dlRes.status === 404 || dlRes.status === 401 || dlRes.status === 403 ? 'repo' : 'unknown');
    buf = Buffer.from(await dlRes.arrayBuffer());
  } catch (e) {
    if (e && e.isUpdateError) throw e;
    throw updateError('Không tải được gói cập nhật từ GitHub: ' + ghNetText(e), 'network');
  }
  if (!buf.length) throw updateError('Gói cập nhật tải về rỗng (0 byte).', 'unknown');

  fs.rmSync(UPDATE_WORK_DIR, { recursive: true, force: true });
  var extractDir = path.join(UPDATE_WORK_DIR, 'extract');
  fs.mkdirSync(extractDir, { recursive: true });
  try { unzipToDir(buf, extractDir); }
  catch (e) { throw updateError('Giải nén gói cập nhật thất bại: ' + ((e && e.message) || e), 'unknown'); }
  var srcRoot = findPackageRoot(extractDir, 0);
  if (!srcRoot) throw updateError('Gói cập nhật không chứa server.js — đây không phải gói demo hợp lệ, không cập nhật gì cả.', 'unknown');
  var newVersion = '';
  try { newVersion = fs.readFileSync(path.join(srcRoot, 'VERSION'), 'utf8').trim(); } catch (e) { newVersion = ''; }
  if (!newVersion) throw updateError('Gói cập nhật thiếu file VERSION — không cập nhật gì cả.', 'unknown');
  if (compareVersions(newVersion, APP_VERSION) <= 0) {
    throw updateError('Gói tải về là bản ' + newVersion + ', không mới hơn bản đang chạy (' + APP_VERSION + ') — không cập nhật gì cả.', 'unknown');
  }

  // Sao lưu code hiện tại TRƯỚC khi thay bất cứ thứ gì.
  var backupName = APP_VERSION + '-' + new Date().toISOString().replace(/[:.]/g, '-');
  var backupPath = path.join(BACKUP_DIR, backupName);
  fs.mkdirSync(backupPath, { recursive: true });
  copyCodeSet(ROOT, backupPath);

  // Thay file code (chỉ tập UPDATE_CODE_*, không đụng config/state).
  copyCodeSet(srcRoot, ROOT);

  // Kiểm tra cú pháp server.js MỚI đã cài vào: lỗi -> tự khôi phục từ backup.
  try {
    childProcess.execFileSync(process.execPath, ['--check', path.join(ROOT, 'server.js')], { stdio: 'pipe' });
  } catch (e) {
    var checkMsg = '';
    try { checkMsg = String((e.stderr || e.stdout || '')).trim().split(/\r?\n/).slice(0, 3).join(' '); } catch (e2) {}
    copyCodeSet(backupPath, ROOT);
    throw updateError('Bản mới ' + newVersion + ' có server.js LỖI CÚ PHÁP nên đã TỰ KHÔI PHỤC về bản ' + APP_VERSION + ' (bản sao lưu: backup/' + backupName + ').' + (checkMsg ? ' Chi tiết lỗi: ' + checkMsg : ''), 'badbuild');
  }

  pruneBackups();
  var fromVersion = APP_VERSION;
  APP_VERSION = readAppVersion();
  try { fs.rmSync(UPDATE_WORK_DIR, { recursive: true, force: true }); } catch (e) {}
  console.log('[Cập nhật] Đã cập nhật code từ ' + fromVersion + ' lên ' + APP_VERSION + ' (sao lưu tại backup/' + backupName + '). Server sẽ TỰ KHỞI ĐỘNG LẠI để dùng bản mới.');
  return {
    updated: true, fromVersion: fromVersion, toVersion: APP_VERSION, backup: backupName, repo: chk.repo,
    message: 'Đã cập nhật từ bản ' + fromVersion + ' lên bản ' + APP_VERSION + '. Server đang TỰ KHỞI ĐỘNG LẠI — trang web sẽ tự nạp lại khi server mới lên (thường chỉ vài giây), bạn không cần tắt/mở gì cả. config.local.json và dữ liệu trong state/ không bị đụng vào; bản cũ được sao lưu ở backup/' + backupName + '.'
  };
}

// ------------------------- TỰ KHỞI ĐỘNG LẠI SAU CẬP NHẬT -------------------------
// Từ bản 2026.12.10-7: cập nhật THÀNH CÔNG (đã thay file + qua
// node --check) thì server TỰ tái khởi động — người dùng không phải tắt
// cửa sổ console / mở lại start.bat bằng tay nữa:
//  - spawn tiến trình server MỚI: cùng lệnh node + server.js, cwd = thư
//    mục demo, stdio 'inherit' (dùng CHUNG cửa sổ console hiện tại của
//    start.bat — không mở thêm cửa sổ đen mới), env có thêm
//    DEMO_SELF_RESTART=1;
//  - tiến trình CŨ thoát sau một khoảng đệm ngắn (800ms chờ spawn +
//    500ms sau spawn) — đủ để response "đang tự khởi động lại" về tới
//    trình duyệt trước.
// Tiến trình mới thấy cổng 4893 còn bị tiến trình cũ giữ (EADDRINUSE)
// thì THỬ LẠI mỗi 500ms tối đa ~20 giây (chỉ khi có DEMO_SELF_RESTART=1
// — xem server.on('error') ở cuối file); quá hạn mới chịu thua.
// Cập nhật THẤT BẠI (badbuild/rollback/không có bản mới) -> KHÔNG gọi
// hàm này, server cũ cứ chạy như trước.
// Muse2API không bị spawn trùng: tiến trình mới chạy ensure như thường
// lệ và ensure đã có chống trùng bằng /healthz (bản -6).
var selfRestartScheduled = false;

function scheduleSelfRestart() {
  if (selfRestartScheduled) return;
  selfRestartScheduled = true;
  setTimeout(function () {
    var env = {};
    Object.keys(process.env).forEach(function (k) { env[k] = process.env[k]; });
    env.DEMO_SELF_RESTART = '1';
    var child = null;
    try {
      child = childProcess.spawn(process.execPath, [path.join(ROOT, 'server.js')], {
        cwd: ROOT,
        env: env,
        detached: false,
        windowsHide: false,
        stdio: 'inherit'
      });
    } catch (e) {
      console.error('[Cập nhật] Tự khởi động lại: spawn tiến trình server mới THẤT BẠI: ' + ((e && e.message) || e) + ' — server cũ vẫn tiếp tục chạy code cũ trong bộ nhớ; hãy mở lại start.bat thủ công để dùng bản mới.');
      selfRestartScheduled = false;
      return;
    }
    child.on('error', function (e) {
      console.error('[Cập nhật] Tiến trình server mới lỗi: ' + ((e && e.message) || e));
    });
    child.unref(); // tiến trình cũ thoát là việc của mình — không giữ chân nó vì tiến trình con
    console.log('[Cập nhật] Đã spawn server mới (pid ' + (child.pid || '?') + ', DEMO_SELF_RESTART=1) — tiến trình cũ thoát sau 0,5 giây để nhả cổng ' + PORT + '.');
    setTimeout(function () { process.exit(0); }, 500);
  }, 800);
}

// ------------------------- HTTP SERVER -------------------------

function sendJson(res, code, obj) {
  var body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve) {
    var chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      var txt = Buffer.concat(chunks).toString('utf8');
      try { resolve(JSON.parse(txt || '{}')); } catch (e) { resolve({}); }
    });
    req.on('error', function () { resolve({}); });
  });
}

function resetThread(t) {
  if (t._incCheck) { t._incCheck.gen++; t._incCheck.queue.length = 0; t._incCheck.checkedNew = 0; t._incCheck.netFail = 0; t._incCheck.netFailStop = false; }
  t.state = emptyState();
  saveThreadState(t);
  try { if (fs.existsSync(rawFileFor(t.id))) fs.unlinkSync(rawFileFor(t.id)); } catch (e) {}
}

var MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

var server = http.createServer(async function (req, res) {
  var u = new URL(req.url, 'http://localhost');
  var p = u.pathname;

  try {
    // ---- Chat Bot Muse qua Muse2API: hàng đợi job ----
    // Người dùng (qua UI) enqueue prompt -> server demo TỰ xử lý hàng đợi
    // bằng cách gọi Muse2API (xem processBridgeLane) -> kết quả về thẳng
    // lịch sử chat. UI đọc /status mỗi 1,5 giây để vẽ khung chat.
    if (req.method === 'POST' && p === '/api/muse-bridge/enqueue') {
      var eb = await readBody(req);
      var jobType = 'chat', jobSeed = null, original = '', displayText = '';
      if (eb.type === 'deepdive') {
        // ĐÀO SÂU TỪ KHÓA: prompt dựng sẵn phía server từ { seed, count };
        // lịch sử chat hiện nhãn gọn thay cho prompt tiếng Anh dài.
        jobSeed = String(eb.seed || '').trim().slice(0, 120);
        if (!jobSeed) return sendJson(res, 400, { ok: false, error: 'Chưa nhập TỪ KHÓA GỐC để đào sâu.' });
        var ddN = Math.floor(Number(eb.count) || 30);
        if (!isFinite(ddN) || ddN <= 0) ddN = 30;
        ddN = Math.max(5, Math.min(100, ddN));
        jobType = 'deepdive';
        original = buildDeepdivePrompt(jobSeed, ddN);
        displayText = '🔍 Đào sâu từ khóa: "' + jobSeed + '" (khoảng ' + ddN + ' từ khóa)';
      } else {
        original = String(eb.prompt || '').trim();
        if (!original) return sendJson(res, 400, { ok: false, error: 'Prompt rỗng — chưa có nội dung để gửi Muse.' });
        if (original.length > 4000) original = original.slice(0, 4000);
        displayText = original;
      }
      // PROMPT RIÊNG XIN TỪ KHÓA (bản 2026.12.10-12): chỉ áp dụng khi
      // client gửi kèm wrap:'keywords' — đường gửi TỪ tab 🔑 Từ khóa.
      // Bọc TRƯỚC; Form trả lời mặc định (nếu bật) vẫn nối SAU như cơ
      // chế cũ. displayPrompt/lịch sử vẫn là câu GỐC của người dùng.
      var fullPrompt = original;
      if (jobType !== 'deepdive' && eb.wrap === 'keywords') {
        fullPrompt = buildKeywordAskPrompt(original);
      }
      // FORM TRẢ LỜI MẶC ĐỊNH: khi bật, đoạn form được nối vào cuối prompt
      // GỬI ĐI (job.prompt — gửi nguyên văn tới Muse2API), áp dụng cho cả
      // chat thường LẪN job đào sâu. Lịch sử chat chỉ lưu/hiện prompt GỐC
      // (displayPrompt) cho gọn.
      var rf = bridge.replyForm;
      if (rf && rf.enabled && String(rf.text || '').trim()) {
        fullPrompt = fullPrompt + '\n\n' + String(rf.text).trim();
      }
      var job = {
        id: genJobId(), prompt: fullPrompt, displayPrompt: displayText,
        type: jobType, seed: jobSeed,
        // Cờ làn việc (bản 2026.12.10-13): job xin từ khóa gửi từ tab
        // 🔑 Từ khóa (wrap 'keywords') thuộc làn 'keywords' cùng đào
        // sâu; job cũ đã lưu không có trường này -> coi như làn chat.
        wrap: (jobType !== 'deepdive' && eb.wrap === 'keywords') ? 'keywords' : '',
        status: 'queued',
        createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
        ok: null, text: '', keywords: [], groups: null, error: '', errorType: ''
      };
      bridge.jobs.push(job);
      if (bridge.jobs.length > 100) bridge.jobs = bridge.jobs.slice(-100);
      bridge.history.push({ role: 'user', at: job.createdAt, text: displayText, jobId: job.id, type: jobType, seed: jobSeed });
      if (bridge.history.length > 120) bridge.history = bridge.history.slice(-120);
      saveBridge();
      kickBridgeQueue();
      // Kèm trạng thái API để UI cảnh báo ngay khi chưa kết nối được
      // Muse2API (job vẫn xếp hàng đợi, chạy khi kết nối xong).
      return sendJson(res, 200, {
        ok: true, jobId: job.id, status: job.status, type: jobType,
        apiConfigured: !!String(localConfig.muse2apiKey || '').trim(),
        apiState: currentApiState()
      });
    }

    // ---- Câu hỏi mẫu TỰ THÊM (templates) + Form trả lời mặc định ----
    // Lưu bền trong state bridge (ghi atomic) — F5/restart/kill -9 không
    // mất; chỉ mất khi người dùng tự xóa mẫu / tắt form. 4 mẫu có sẵn nằm
    // cố định ở phía UI, không lưu ở đây và không xóa được.
    if (req.method === 'POST' && p === '/api/muse-bridge/templates') {
      var tb = await readBody(req);
      var tLabel = String(tb.label || '').trim();
      var tPrompt = String(tb.prompt || '').trim();
      if (!tLabel) return sendJson(res, 400, { ok: false, error: 'Chưa nhập NHÃN cho câu hỏi mẫu.' });
      if (!tPrompt) return sendJson(res, 400, { ok: false, error: 'Chưa nhập NỘI DUNG câu hỏi cho mẫu.' });
      var tpl = { id: genTplId(), label: tLabel.slice(0, 80), prompt: tPrompt.slice(0, 2000) };
      bridge.templates.push(tpl);
      if (bridge.templates.length > 50) bridge.templates = bridge.templates.slice(-50);
      saveBridge();
      return sendJson(res, 200, { ok: true, template: tpl, templates: bridge.templates });
    }

    if (req.method === 'POST' && p === '/api/muse-bridge/templates/update') {
      var ub = await readBody(req);
      var uTpl = null;
      bridge.templates.forEach(function (x) { if (x.id === String(ub.id || '')) uTpl = x; });
      if (!uTpl) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy câu hỏi mẫu để sửa.' });
      var uLabel = String(ub.label || '').trim();
      var uPrompt = String(ub.prompt || '').trim();
      if (!uLabel) return sendJson(res, 400, { ok: false, error: 'Nhãn mẫu không được để trống.' });
      if (!uPrompt) return sendJson(res, 400, { ok: false, error: 'Nội dung câu hỏi không được để trống.' });
      uTpl.label = uLabel.slice(0, 80);
      uTpl.prompt = uPrompt.slice(0, 2000);
      saveBridge();
      return sendJson(res, 200, { ok: true, template: uTpl, templates: bridge.templates });
    }

    if (req.method === 'POST' && p === '/api/muse-bridge/templates/delete') {
      var db2 = await readBody(req);
      var before = bridge.templates.length;
      bridge.templates = bridge.templates.filter(function (x) { return x.id !== String(db2.id || ''); });
      if (bridge.templates.length === before) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy câu hỏi mẫu để xóa.' });
      saveBridge();
      return sendJson(res, 200, { ok: true, templates: bridge.templates });
    }

    if (req.method === 'POST' && p === '/api/muse-bridge/reply-form') {
      var fb = await readBody(req);
      bridge.replyForm = {
        enabled: fb.enabled === true,
        text: String(fb.text || '').slice(0, 2000)
      };
      saveBridge();
      return sendJson(res, 200, { ok: true, replyForm: bridge.replyForm });
    }

    // Các endpoint CHỈ phục vụ extension cầu nối cũ (/next, /result,
    // /heartbeat) đã bị GỠ từ bản 2026.12.10-5 — server demo nay tự gọi
    // Muse2API. Trả 410 để extension cũ (nếu còn cài) hiểu rõ là phải gỡ.
    if (p === '/api/muse-bridge/next' || p === '/api/muse-bridge/result' || p === '/api/muse-bridge/heartbeat') {
      return sendJson(res, 410, { ok: false, error: 'Endpoint cầu nối extension đã bị gỡ từ bản 2026.12.10-5 — Chat Bot nay gọi thẳng Muse2API, không cần extension nữa. Hãy gỡ extension Muse Bridge khỏi Chrome.' });
    }

    if (req.method === 'GET' && p === '/api/muse-bridge/status') {
      return sendJson(res, 200, bridgePublicStatus());
    }

    // ---- Cấu hình Muse2API (địa chỉ + API key + thư mục) ----
    // Từ bản 2026.12.10-6, key mặc định do DEMO TỰ SINH/TỰ QUẢN — mục này
    // chỉ còn là ⚙ Cài đặt nâng cao. Key là bí mật: chỉ ghi đè khi có key
    // mới (để trống = giữ key hiện tại). Người dùng DÁN KEY THỦ CÔNG ->
    // muse2apiKeyManaged=false (tắt chế độ demo tự quản key). clearKey=true
    // -> bỏ key hiện tại và demo TỰ SINH key managed mới ngay.
    // Response chỉ trả trạng thái đã lưu + key dạng che.
    if (req.method === 'POST' && p === '/api/muse2api/config') {
      var mcb = await readBody(req);
      if (typeof mcb.base === 'string') localConfig.muse2apiBase = normalizeMuse2apiBase(mcb.base);
      if (typeof mcb.dir === 'string') localConfig.muse2apiDir = mcb.dir.trim();
      if (typeof mcb.key === 'string' && mcb.key.trim()) {
        localConfig.muse2apiKey = mcb.key.trim();
        localConfig.muse2apiKeyManaged = false; // key thủ công -> demo không tự quản key nữa
      }
      if (mcb.clearKey === true) {
        localConfig.muse2apiKey = '';
        localConfig.muse2apiKeyManaged = true;
        ensureMuse2apiKey(); // sinh ngay key managed mới để thay key vừa bỏ
      }
      saveConfig();
      apiProbe.at = 0; // cấu hình đổi -> lần /status tới thăm dò lại ngay
      refreshApiProbe();
      kickBridgeQueue(); // có job đang chờ mà nay mới có key/chạy API thì xử lý luôn
      return sendJson(res, 200, {
        ok: true,
        muse2apiBase: normalizeMuse2apiBase(localConfig.muse2apiBase),
        hasMuse2apiKey: !!String(localConfig.muse2apiKey || '').trim(),
        muse2apiKeyHint: maskKey(localConfig.muse2apiKey),
        muse2apiKeyManaged: localConfig.muse2apiKeyManaged === true,
        muse2apiDir: String(localConfig.muse2apiDir || ''),
        muse2apiProc: muse2apiProcStatus()
      });
    }

    // ---- Khởi động Muse2API chạy ngầm (nút ▶ ở tab Công cụ) ----
    // Demo tự tìm thư mục Muse2API + spawn detached bằng key demo đang
    // giữ. Đã có Muse2API trả lời /healthz thì KHÔNG spawn trùng.
    if (req.method === 'POST' && p === '/api/muse2api/ensure') {
      var ens = await muse2apiEnsureRunning('ui');
      apiProbe.at = 0;
      refreshApiProbe();
      return sendJson(res, 200, {
        ok: !!ens.ok,
        message: ens.message || '',
        error: ens.error || '',
        apiState: currentApiState(),
        muse2apiProc: muse2apiProcStatus()
      });
    }

    // ---- Tự tải & cài Muse2API (nút ↻ Tải lại ở tab Công cụ) ----
    // Kích hoạt quy trình tự tải bản portable + giải nén + chuẩn hoá vào
    // thư mục muse2api/ trong thư mục demo (chạy nền — theo dõi tiến độ
    // qua /api/muse-bridge/status). Cũng là đường THỬ LẠI sau khi một
    // lần cài đã thất bại (download-failed / install-failed). Đã có thư
    // mục Muse2API hợp lệ -> không tải lại, chỉ ensure chạy ngầm.
    if (req.method === 'POST' && p === '/api/muse2api/install') {
      var ins = startMuse2apiInstall('ui');
      if (ins.already) {
        var ensI = await muse2apiEnsureRunning('ui-install');
        return sendJson(res, 200, {
          ok: true, already: true,
          message: ensI.message || 'Đã có Muse2API hợp lệ — không cần tải lại.',
          muse2apiProc: muse2apiProcStatus(),
          apiState: currentApiState()
        });
      }
      return sendJson(res, 200, {
        ok: !!ins.ok,
        installing: !!ins.installing,
        message: ins.message || '',
        error: ins.error || '',
        muse2apiProc: muse2apiProcStatus(),
        apiState: currentApiState()
      });
    }

    // ---- Khởi động lại Muse2API ----
    // CHỈ khởi động lại được tiến trình do demo quản (managed). Tiến trình
    // chạy bên ngoài -> 400 kèm hướng dẫn (demo không đụng vào).
    if (req.method === 'POST' && p === '/api/muse2api/restart') {
      var rst = await muse2apiRestartManaged();
      apiProbe.at = 0;
      refreshApiProbe();
      return sendJson(res, rst.ok ? 200 : 400, {
        ok: !!rst.ok,
        message: rst.message || '',
        error: rst.error || '',
        apiState: currentApiState(),
        muse2apiProc: muse2apiProcStatus()
      });
    }

    // ---- Đổi key Muse2API (nút 🔑 ở tab Công cụ, bản 2026.12.10-11) ----
    // 1 click khép kín (xem muse2apiRotateKey): sinh key mới -> ghi vào
    // .env của Muse2API -> khớp config demo -> khởi động lại dịch vụ
    // nếu demo quản (external thì KHÔNG giết tiến trình lạ, trả
    // needsManualRestart để UI hướng dẫn) -> kiểm chứng bằng key mới.
    // Key mới KHÔNG bao giờ rời server dạng đầy đủ — chỉ keyHint đã che.
    if (req.method === 'POST' && p === '/api/muse2api/rotate-key') {
      var rot = await muse2apiRotateKey();
      return sendJson(res, rot.ok ? 200 : 400, {
        ok: !!rot.ok,
        state: rot.state || '',
        message: rot.message || '',
        error: rot.error || '',
        keyHint: rot.keyHint || '',
        wroteEnv: !!rot.wroteEnv,
        restarted: !!rot.restarted,
        verified: !!rot.verified,
        needsManualRestart: !!rot.needsManualRestart,
        apiState: currentApiState(),
        muse2apiProc: muse2apiProcStatus()
      });
    }

    // ---- Kiểm tra kết nối Muse2API ----
    // Body { base?, key? }: có truyền thì dùng giá trị ở ô nhập (để thử
    // trước khi lưu), không thì dùng giá trị đã lưu trong config.
    if (req.method === 'POST' && p === '/api/muse2api/check') {
      var mkb = await readBody(req);
      var chkBase = (typeof mkb.base === 'string' && mkb.base.trim()) ? mkb.base : localConfig.muse2apiBase;
      var chkKey = (typeof mkb.key === 'string' && mkb.key.trim()) ? mkb.key.trim() : String(localConfig.muse2apiKey || '').trim();
      var chkRes = await probeMuse2api(chkBase, chkKey);
      // Key MỚI gõ ở ô nâng cao mà kiểm tra OK -> TỰ LƯU làm key thủ
      // công ngay (bản -13, như bấm "Lưu cấu hình"); kiểm tra THẤT
      // BẠI -> giữ nguyên key cũ. Ô key để trống -> chkKey chính là
      // key đã lưu nên không có gì thay đổi.
      var m2aKeySaved = false;
      if (chkRes.state === 'ok' && typeof mkb.key === 'string' && mkb.key.trim() &&
          chkKey !== String(localConfig.muse2apiKey || '').trim()) {
        localConfig.muse2apiKey = chkKey;
        localConfig.muse2apiKeyManaged = false;
        saveConfig();
        m2aKeySaved = true;
      }
      // Đang kiểm tra đúng cấu hình đã lưu -> cập nhật luôn trạng thái chung
      if (normalizeMuse2apiBase(chkBase) === normalizeMuse2apiBase(localConfig.muse2apiBase) &&
          chkKey === String(localConfig.muse2apiKey || '').trim()) {
        setApiProbe(chkRes.state, chkRes.message);
      }
      return sendJson(res, 200, {
        ok: chkRes.state === 'ok',
        state: chkRes.state,
        message: chkRes.message,
        base: normalizeMuse2apiBase(chkBase),
        savedKey: m2aKeySaved
      });
    }

    // ---- Danh sách tài khoản Muse2API (cho 2 ô ghim tài khoản) ----
    // Proxy GET /admin/accounts của Muse2API bằng API key demo đang
    // giữ, CHỈ trả về { id, name, enabled } của từng tài khoản — tuyệt
    // đối không chuyển tiếp cookie hay bất kỳ trường nào khác của tài
    // khoản về UI/log. Kèm trạng thái ghim hiện tại + cờ stale (id ghim
    // không còn trong danh sách -> UI tự rơi về Tự động) / disabled
    // (tài khoản đã ghim đang tắt -> UI báo ngắn, giữ nguyên ghim). Lấy danh sách lỗi (dịch
    // vụ chưa chạy / chưa có key / HTTP lỗi) -> ok:false, accounts rỗng,
    // UI chỉ còn option Tự động — tính năng ghim không vỡ.
    if (req.method === 'GET' && p === '/api/muse2api/accounts') {
      var accBase = normalizeMuse2apiBase(localConfig.muse2apiBase);
      var accKey = String(localConfig.muse2apiKey || '').trim();
      var chatPin = sanitizeAccountId(localConfig.muse2apiChatAccountId);
      var kwPin = sanitizeAccountId(localConfig.muse2apiKeywordAccountId);
      var accFail = function (kind) {
        return sendJson(res, 200, {
          ok: false, error: kind, accounts: [],
          chatAccountId: chatPin, keywordAccountId: kwPin,
          chatStale: false, keywordStale: false,
          chatDisabled: false, keywordDisabled: false
        });
      };
      if (!accKey) return accFail('nokey');
      var accRes;
      try {
        accRes = await muse2apiRaw(accBase, '/admin/accounts', null, MUSE2API_PROBE_TIMEOUT_MS, accKey);
      } catch (e) { return accFail('unreachable'); }
      if (accRes.status === 401) return accFail('badkey');
      if (accRes.status < 200 || accRes.status >= 300 || !accRes.data || !Array.isArray(accRes.data.accounts)) {
        return accFail('unknown');
      }
      var accList = [];
      accRes.data.accounts.forEach(function (a) {
        if (!a || typeof a !== 'object') return;
        var aid = sanitizeAccountId(a.id);
        if (!aid) return;
        accList.push({
          id: aid,
          name: String(a.label || a.name || a.title || a.id || '').slice(0, 80),
          enabled: a.enabled !== false
        });
      });
      // stale = id ghim KHÔNG còn trong danh sách (đã bị xoá phía
      // Muse2API) -> UI tự rơi select về Tự động + xoá ghim ma khỏi
      // config. disabled = id còn nhưng tài khoản đang TẮT -> giữ
      // nguyên ghim, UI chỉ báo ngắn để người dùng chọn lại/bật lên.
      var pinState = function (pin) {
        if (!pin) return { stale: false, disabled: false };
        for (var i = 0; i < accList.length; i++) {
          if (accList[i].id === pin) return { stale: false, disabled: !accList[i].enabled };
        }
        return { stale: true, disabled: false };
      };
      var cs = pinState(chatPin), ks = pinState(kwPin);
      return sendJson(res, 200, {
        ok: true, accounts: accList,
        chatAccountId: chatPin, keywordAccountId: kwPin,
        chatStale: cs.stale, keywordStale: ks.stale,
        chatDisabled: cs.disabled, keywordDisabled: ks.disabled
      });
    }

    // ---- Lưu ghim tài khoản theo làn (2 ô select ở tab Công cụ) ----
    // Body { chatAccountId?, keywordAccountId? } — trường nào có mặt mới
    // ghi đè; giá trị qua sanitizeAccountId (id hỏng -> '' = Tự động).
    if (req.method === 'POST' && p === '/api/muse2api/account-pins') {
      var pinBody = await readBody(req);
      if (Object.prototype.hasOwnProperty.call(pinBody, 'chatAccountId')) {
        localConfig.muse2apiChatAccountId = sanitizeAccountId(pinBody.chatAccountId);
      }
      if (Object.prototype.hasOwnProperty.call(pinBody, 'keywordAccountId')) {
        localConfig.muse2apiKeywordAccountId = sanitizeAccountId(pinBody.keywordAccountId);
      }
      saveConfig();
      return sendJson(res, 200, {
        ok: true,
        chatAccountId: sanitizeAccountId(localConfig.muse2apiChatAccountId),
        keywordAccountId: sanitizeAccountId(localConfig.muse2apiKeywordAccountId)
      });
    }

    // Xóa chat: xóa LỊCH SỬ chat + các job đã xong/lỗi. Job đang chờ/đang
    // chạy được GIỮ NGUYÊN để không làm mất việc đang xếp hàng.
    if (req.method === 'POST' && p === '/api/muse-bridge/clear') {
      bridge.history = [];
      bridge.jobs = bridge.jobs.filter(function (j) { return j.status === 'queued' || j.status === 'running'; });
      saveBridge();
      return sendJson(res, 200, { ok: true });
    }

    // Xóa 1 KHỐI TỪ KHÓA ở tab Từ khóa (bản 2026.12.10-15): khối được
    // dựng từ mục lịch sử của job đó, nên chỉ gắn cờ kwDeleted lên mục
    // lịch sử — bong bóng chat giữ nguyên, giao diện bỏ qua khối đã xóa.
    // Lưu bền trong state bridge (atomic) nên F5/khởi động lại không hiện lại.
    if (req.method === 'POST' && p === '/api/muse-bridge/kw-block-delete') {
      var kdb = await readBody(req);
      var delJobId = typeof kdb.jobId === 'string' ? kdb.jobId : '';
      if (!delJobId) return sendJson(res, 400, { ok: false, error: 'Thiếu jobId của khối cần xóa.' });
      var found = false;
      bridge.history.forEach(function (h) {
        if (h.role === 'assistant' && h.jobId === delJobId) { h.kwDeleted = true; found = true; }
      });
      if (found) saveBridge();
      return sendJson(res, 200, { ok: true, found: found });
    }

    // Trạng thái TẤT CẢ luồng + cảnh báo key dùng chung (banner toàn trang)
    if (req.method === 'GET' && p === '/api/state') {
      return sendJson(res, 200, {
        ok: true,
        keyAlert: keyAlert,
        threads: threadOrder.map(function (id) { return publicState(threads[id]); })
      });
    }

    // ---- TỰ CẬP NHẬT QUA GITHUB: kiểm tra bản mới ----
    // Body { repo?, token? }: giá trị truyền vào được ưu tiên hơn giá trị đã
    // lưu trong config (để người dùng thử repo/token ngay tại ô nhập). Token
    // KHÔNG bao giờ được trả về trong bất kỳ response nào.
    if (req.method === 'POST' && p === '/api/update-check') {
      var ucb = await readBody(req);
      try {
        var uchk = await checkUpdate(
          Object.prototype.hasOwnProperty.call(ucb, 'repo') ? ucb.repo : undefined,
          Object.prototype.hasOwnProperty.call(ucb, 'token') ? ucb.token : undefined
        );
        updateRuntime.lastCheckAt = new Date().toISOString();
        updateRuntime.lastCheck = { repo: uchk.repo, latestVersion: uchk.latestVersion, hasUpdate: uchk.hasUpdate };
        return sendJson(res, 200, {
          ok: true, repo: uchk.repo,
          currentVersion: uchk.currentVersion, latestVersion: uchk.latestVersion,
          hasUpdate: uchk.hasUpdate, releaseName: uchk.releaseName,
          notes: uchk.notes, publishedAt: uchk.publishedAt,
          checkedAt: updateRuntime.lastCheckAt,
          message: uchk.hasUpdate
            ? 'Có bản mới: ' + uchk.latestVersion + ' (đang chạy bản ' + uchk.currentVersion + '). Bấm "Cập nhật ngay" để tải về và thay code.'
            : 'Đang ở bản mới nhất (' + uchk.currentVersion + ') — repo chưa có bản nào mới hơn.'
        });
      } catch (e) {
        return sendJson(res, 200, { ok: false, errorType: (e && e.errType) || 'unknown', error: String((e && e.message) || e), currentVersion: APP_VERSION });
      }
    }

    // ---- TỰ CẬP NHẬT QUA GITHUB: thực hiện cập nhật ----
    // CHỈ chạy khi KHÔNG có luồng nào đang chạy. Sau khi thay code thành
    // công, người dùng phải tắt và mở lại server (đợt này không tự restart).
    if (req.method === 'POST' && p === '/api/update-apply') {
      var uab = await readBody(req);
      if (updateRuntime.applying) {
        return sendJson(res, 200, { ok: false, errorType: 'busy', error: 'Đang có một lần cập nhật khác đang chạy dở — đợi lần đó xong rồi thử lại.' });
      }
      var runningList = anyThreadRunning();
      if (runningList.length) {
        return sendJson(res, 200, { ok: false, errorType: 'busy', error: 'Đang có luồng đang chạy (' + runningList.join(', ') + ') — hãy Dừng hoặc đợi các luồng chạy xong rồi mới cập nhật, để không làm gián đoạn phiên cào/check ảnh.' });
      }
      updateRuntime.applying = true;
      try {
        var ures = await applyUpdate(
          Object.prototype.hasOwnProperty.call(uab, 'repo') ? uab.repo : undefined,
          Object.prototype.hasOwnProperty.call(uab, 'token') ? uab.token : undefined
        );
        var uout = Object.assign({ ok: true }, ures);
        // Cập nhật THÀNH CÔNG -> server TỰ KHỞI ĐỘNG LẠI (bản
        // 2026.12.10-7): gắn cờ restarting cho trang web biết để hiện
        // dòng chờ + tự nạp lại; việc spawn tiến trình mới diễn ra SAU
        // khi response này đã về tới trình duyệt (scheduleSelfRestart
        // tự đệm thời gian). Thất bại/không có bản mới -> không restart.
        if (ures.updated) uout.restarting = true;
        sendJson(res, 200, uout);
        if (ures.updated) scheduleSelfRestart();
        return;
      } catch (e) {
        return sendJson(res, 200, { ok: false, errorType: (e && e.errType) || 'unknown', error: String((e && e.message) || e), currentVersion: APP_VERSION });
      } finally {
        updateRuntime.applying = false;
      }
    }

    if (req.method === 'GET' && p === '/api/config') {
      return sendJson(res, 200, publicConfig());
    }

    // Lưu cấu hình: apiKey (1 trường dùng chung) + danh sách luồng đầy đủ.
    // Mỗi phần tử threads: { id?, cookie?, maxProducts? } — có mặt trường
    // "cookie" mới ghi đè cookie của luồng đó (kể cả chuỗi rỗng = xóa cookie);
    // không có trường "cookie" = giữ nguyên cookie đã lưu.
    if (req.method === 'POST' && p === '/api/config') {
      var cb = await readBody(req);
      if (typeof cb.apiKey === 'string' && cb.apiKey.trim()) localConfig.apiKey = cb.apiKey.trim();
      // Cài đặt tự cập nhật GitHub: repo ghi đè mỗi khi có mặt (kể cả rỗng =
      // xóa repo); token chỉ ghi đè khi có giá trị mới (để trống = giữ token
      // đã lưu, giống hệt cách xử lý API key); clearGithubToken=true mới xóa.
      if (typeof cb.githubRepo === 'string') localConfig.githubRepo = cb.githubRepo.trim();
      if (typeof cb.githubToken === 'string' && cb.githubToken.trim()) localConfig.githubToken = cb.githubToken.trim();
      if (cb.clearGithubToken === true) localConfig.githubToken = '';
      if (typeof cb.autoCheckUpdate === 'boolean') localConfig.autoCheckUpdate = cb.autoCheckUpdate;
      if (Array.isArray(cb.threads)) {
        var list = cb.threads.map(function (e) {
          e = e || {};
          var id = sanitizeId(e.id);
          var existing = id ? threads[id] : null;
          var cookie;
          if (Object.prototype.hasOwnProperty.call(e, 'cookie')) cookie = String(e.cookie || '');
          else cookie = existing ? existing.cookie : '';
          if (!id) id = genThreadId();
          return {
            id: id,
            cookie: cookie,
            maxProducts: validMaxProducts(e.maxProducts, existing ? existing.maxProducts : '72'),
            schedule: e.schedule !== undefined ? sanitizeSchedule(e.schedule) : (existing ? existing.schedule : null)
          };
        });
        if (!list.length) list = [{ id: genThreadId(), cookie: '', maxProducts: '72' }];
        applyConfigThreads(list);
      } else if (Array.isArray(cb.cookies)) {
        // Tương thích ngược: client cũ gửi mảng cookies theo vị trí
        var list2 = cb.cookies.map(function (s, i) {
          var old = threads[threadOrder[i]];
          return {
            id: old ? old.id : genThreadId(),
            cookie: String(s || ''),
            maxProducts: old ? old.maxProducts : '72'
          };
        });
        if (!list2.length) list2 = [{ id: genThreadId(), cookie: '', maxProducts: '72' }];
        applyConfigThreads(list2);
      } else if (typeof cb.cookie === 'string' && cb.cookie.trim()) {
        var first = threads[threadOrder[0]];
        if (first) {
          first.cookie = cb.cookie;
          localConfig.threads[0].cookie = cb.cookie;
        }
      }
      if (cb.maxProducts !== undefined && !Array.isArray(cb.threads)) {
        // Tương thích ngược: maxProducts toàn cục cũ -> áp cho luồng đầu tiên
        // (qua validMaxProducts để di trú/kẹp giá trị cũ như 300 -> 600).
        var ft = threads[threadOrder[0]];
        if (ft) {
          ft.maxProducts = validMaxProducts(cb.maxProducts, ft.maxProducts);
          localConfig.threads[0].maxProducts = ft.maxProducts;
        }
      }
      saveConfig();
      return sendJson(res, 200, publicConfig());
    }

    // Kiểm tra API key qua GET /api/partner/me của đối tác (không trừ lượt gọi)
    if (req.method === 'POST' && p === '/api/check-key') {
      var kb = await readBody(req);
      var key = (typeof kb.apiKey === 'string' && kb.apiKey.trim()) ? kb.apiKey.trim() : String(localConfig.apiKey || '').trim();
      if (!key) {
        return sendJson(res, 400, { ok: false, error: 'Chưa nhập API key. Hãy dán key đối tác (bắt đầu bằng v69_ptn_) vào ô API key trước.' });
      }
      if (!/^v69_ptn_[A-Za-z0-9_\-]+$/.test(key) || key.length < 20) {
        return sendJson(res, 400, { ok: false, error: 'API key sai format: key đối tác thường bắt đầu bằng "v69_ptn_" và dài hơn 20 ký tự. Hãy kiểm tra lại đoạn đã dán (đừng lẫn khoảng trắng/chữ thừa).' });
      }
      try {
        var kctrl = new AbortController();
        var ktimer = setTimeout(function () { kctrl.abort(); }, 30000);
        var kres = await fetch(PARTNER_API + '/api/partner/me', {
          method: 'GET',
          headers: { 'X-API-Key': key },
          signal: kctrl.signal
        });
        clearTimeout(ktimer);
        var ktxt = await kres.text();
        var kdata = null;
        try { kdata = JSON.parse(ktxt); } catch (e) { kdata = null; }
        if (kres.status === 401 || kres.status === 403) {
          var kmsg1 = (kdata && (kdata.message || kdata.error)) || '';
          setKeyAlert('API key không hợp lệ hoặc đã hết hạn (kiểm tra key trả HTTP ' + kres.status + (kmsg1 ? ': ' + kmsg1 : '') + '). Key dùng chung cho mọi luồng — hãy kiểm tra lại key ở mục 1.');
          return sendJson(res, 200, { ok: false, error: 'API key không hợp lệ hoặc đã hết hạn (HTTP ' + kres.status + (kmsg1 ? ': ' + kmsg1 : '') + ').' });
        }
        if (!kres.ok) {
          var kmsg = (kdata && (kdata.message || kdata.error)) || '';
          return sendJson(res, 200, { ok: false, error: 'API đối tác trả HTTP ' + kres.status + (kmsg ? ': ' + kmsg : '') + '. Key có thể sai hoặc đã hết hạn.' });
        }
        if (!kdata) return sendJson(res, 200, { ok: false, error: 'API đối tác trả về dữ liệu không đọc được.' });
        if (kdata.success === false) {
          return sendJson(res, 200, { ok: false, error: 'API đối tác báo key không hợp lệ: ' + (kdata.message || kdata.error || 'không rõ lý do') });
        }
        clearKeyAlert();
        // Key HỢP LỆ -> TỰ LƯU ngay vào config.local.json (bản -13):
        // người dùng tưởng bấm "Kiểm tra key" là xong, trước đây phải
        // bấm thêm "Lưu cấu hình" nên khởi động lại là key chưa lưu.
        // Mọi nhánh key SAI đã return ở trên — không bao giờ ghi đè
        // key đang lưu bằng key kiểm tra thất bại.
        var keySaved = false;
        if (key !== String(localConfig.apiKey || '').trim()) {
          localConfig.apiKey = key;
          saveConfig();
          keySaved = true;
        }
        return sendJson(res, 200, { ok: true, info: summarizeMe(kdata), saved: keySaved });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: 'Không gọi được API đối tác để kiểm tra key: ' + ((e && e.message) || e) });
      }
    }

    // Kiểm tra cookie của 1 luồng: gọi search-products NHẸ NHẤT có thể
    // (1 từ khóa, maxProducts=24 = Trang 1 thật) — CHỈ chạy khi
    // người dùng bấm nút, và tốn 1 lượt cào nhỏ. Phân loại kết quả theo
    // đúng bảng phân loại lỗi: sống / chết (cookie) / key / quota / chưa kết luận.
    if (req.method === 'POST' && p === '/api/check-cookie') {
      var xb = await readBody(req);
      var xt = findThread(xb.threadId);
      if (!xt) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để kiểm tra cookie.' });
      var xlabel = threadLabel(xt);
      var xkey = String(localConfig.apiKey || '').trim();
      if (!xkey) {
        return sendJson(res, 200, { ok: false, verdict: 'key', message: 'Chưa nhập API key dùng chung — nhập key ở mục 1 trước khi kiểm tra cookie.' });
      }
      var xcookies = threadCookies(xt);
      if (!xcookies.length) {
        return sendJson(res, 200, { ok: false, verdict: 'dead', message: xlabel + ' chưa có cookie nào được lưu — hãy dán cookie vào cụm rồi bấm Lưu cấu hình trước.' });
      }
      var xStartedAt = Date.now();
      try {
        var xr = await callSearchProducts(xkey, {
          country: 'sg',
          keywords: ['bag'],
          cookies: xcookies,
          maxProducts: 24,
          sortBy: 'sales',
          checkCommission: false,
          onlyWithCommission: false
        }, PARTNER_PROBE_TIMEOUT_MS);
        if (xr.data === null) {
          return sendJson(res, 200, { ok: false, verdict: 'inconclusive', message: 'Chưa kết luận được — biết chắc khi cào thật. (API đối tác trả HTTP ' + xr.httpStatus + ' nhưng dữ liệu không đọc được.)' });
        }
        var xlist = findProductArray(xr.data);
        var xce = classifyPartnerError(xt, {
          httpStatus: xr.httpStatus, data: xr.data, rawText: xr.rawText,
          listLen: xlist ? xlist.length : 0
        });
        if (xce) {
          if (xce.type === 'key') { setKeyAlert(xce.message); return sendJson(res, 200, { ok: false, verdict: 'key', message: xce.message }); }
          if (xce.type === 'cookie') return sendJson(res, 200, { ok: false, verdict: 'dead', message: xce.message });
          if (xce.type === 'quota') return sendJson(res, 200, { ok: false, verdict: 'quota', message: xce.message });
          return sendJson(res, 200, { ok: false, verdict: 'inconclusive', message: 'Chưa kết luận được — biết chắc khi cào thật. (' + xce.message + ')' });
        }
        var xsummary = (xr.data.summary && typeof xr.data.summary === 'object') ? xr.data.summary : null;
        var loaded = xsummary ? xsummary.cookies_loaded : null;
        if ((xlist && xlist.length > 0) || (loaded !== null && loaded !== undefined && Number(loaded) >= 1)) {
          clearKeyAlert();
          return sendJson(res, 200, {
            ok: true, verdict: 'alive',
            message: 'Cookie của ' + xlabel + ' còn SỐNG — API đối tác nạp được cookie' +
              (loaded !== null && loaded !== undefined ? ' (' + loaded + ' cookie)' : '') +
              ' và trả dữ liệu bình thường' + (xlist ? ' (' + xlist.length + ' SP trong lượt kiểm tra, không check hoa hồng, mất ' +
              Math.round((Date.now() - xStartedAt) / 1000) + ' giây)' : '') + '.'
          });
        }
        return sendJson(res, 200, { ok: false, verdict: 'inconclusive', message: 'Chưa kết luận được — biết chắc khi cào thật. (API không báo lỗi nhưng cũng không thấy cookie nào được nạp / không có sản phẩm nào trả về.)' });
      } catch (e) {
        return sendJson(res, 200, {
          ok: false, verdict: 'inconclusive',
          message: 'Chưa kết luận được — biết chắc khi cào thật. (Không gọi được API đối tác: ' +
            ((e && e.name === 'AbortError') ? 'quá thời gian chờ ' + Math.round(PARTNER_PROBE_TIMEOUT_MS / 1000) + ' giây' : ((e && e.message) || String(e))) + '.)'
        });
      }
    }

    // Lấy TỪ KHÓA ĐANG HOT của Shopee SG cho 1 luồng: server gọi thẳng
    // search_suggestion của Shopee (kèm cookie của luồng đó nếu đã lưu —
    // cookie KHÔNG bao giờ trả về client), lọc bỏ mục tên shop + khử trùng,
    // rồi LƯU danh sách + thời điểm lấy vào state của luồng (ghi atomic như
    // mọi state khác — F5/restart/kill -9 không mất).
    if (req.method === 'POST' && p === '/api/hot-keywords') {
      var hb = await readBody(req);
      var ht = findThread(hb.threadId);
      if (!ht) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để lấy từ khóa hot.' });
      try {
        var hkList = await fetchHotKeywords(ht);
        var hkAt = new Date().toISOString();
        ht.state.hotKeywords = { fetchedAt: hkAt, list: hkList };
        saveThreadState(ht);
        return sendJson(res, 200, { ok: true, threadId: ht.id, fetchedAt: hkAt, count: hkList.length, keywords: hkList });
      } catch (e) {
        return sendJson(res, 200, {
          ok: false,
          errorType: (e && e.errType) || 'unknown',
          error: (e && e.message) || String(e)
        });
      }
    }

    // Từ khóa KHÔNG ĐƯỢC CHẠY TAY: đã có trong sổ đã dùng 30 ngày hoặc
    // thuộc danh sách cấm cào — dù chỉ 1 từ lẫn trong danh sách cũng
    // chặn cả lượt chạy và trả danh sách từ bị chặn cho UI hiện popup.
    function blockedKeywords(kws) {
      var usedSet = usedKeywordSet();
      return {
        used: kws.filter(function (k) { return usedSet[k.toLowerCase()]; }),
        banned: kws.filter(function (k) { return isBannedKeyword(k); })
      };
    }

    if (req.method === 'POST' && p === '/api/run') {
      var b = await readBody(req);
      var t = findThread(b.threadId);
      if (!t) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để chạy. Hãy bấm Lưu cấu hình trước.' });
      if (t.running || autoLoopRunning(t)) return sendJson(res, 400, { ok: false, error: threadLabel(t) + ' đang có một phiên chạy (hoặc đang chạy vòng lặp ⚡ Tự động). Hãy dừng hoặc đợi xong.' });
      var keywords = [];
      if (Array.isArray(b.keywords)) keywords = b.keywords;
      else if (typeof b.keywords === 'string') keywords = b.keywords.split(/\r?\n/);
      keywords = keywords.map(function (k) { return String(k).trim(); }).filter(Boolean);
      if (!keywords.length) return sendJson(res, 400, { ok: false, error: 'Chưa nhập từ khóa nào cho ' + threadLabel(t) + '.' });
      var productType = ['Nội địa', 'Ngoài nước (CB)', 'Cả hai'].indexOf(b.productType) !== -1 ? b.productType : 'Cả hai';
      var checkConc = Number(b.checkConcurrency);
      var crawlConc = Number(b.crawlConcurrency);
      if (t._incCheck) { t._incCheck.gen++; t._incCheck.queue.length = 0; t._incCheck.checkedNew = 0; t._incCheck.netFail = 0; t._incCheck.netFailStop = false; }
      t.state = emptyState();
      var nowRun = new Date().toISOString();
      t.state.createdAt = nowRun;
      t.state.startedAt = nowRun; // mốc bắt đầu PHIÊN — giữ nguyên qua Dừng/Chạy tiếp/restart, chỉ phiên mới mới có mốc mới
      t.state.input = {
        keywords: keywords,
        minSold: Math.max(0, Number(b.minSold) || 0),
        minCommission: Math.max(0, Number(b.minCommission) || 0),
        productType: productType,
        checkLimit: Math.max(0, Number(b.checkLimit) || 0),
        checkConcurrency: clampCheckConcurrency(checkConc, CHECK_CONCURRENCY_DEFAULT),
        crawlConcurrency: clampCrawlConcurrency(crawlConc, CRAWL_CONCURRENCY_DEFAULT),
        maxProducts: t.maxProducts
      };
      var blockedRun = blockedKeywords(keywords);
      if (blockedRun.used.length || blockedRun.banned.length) {
        return sendJson(res, 400, {
          ok: false, blocked: blockedRun,
          error: 'Không thể chạy: có từ khóa đã dùng trong 30 ngày hoặc thuộc danh sách cấm cào.'
        });
      }
      addLog(t, 'Tạo phiên mới: ' + keywords.length + ' từ khóa, maxProducts=' + t.maxProducts + ' (theo cấu hình của luồng).');
      saveThreadState(t);
      runPipeline(t);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/resume') {
      var rb = await readBody(req);
      var rt = findThread(rb.threadId);
      if (!rt) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để chạy tiếp.' });
      if (rt.running || autoLoopRunning(rt)) return sendJson(res, 400, { ok: false, error: threadLabel(rt) + ' đang chạy rồi (hoặc đang chạy vòng lặp ⚡ Tự động).' });
      if (!rt.state.input) return sendJson(res, 400, { ok: false, error: threadLabel(rt) + ' chưa có phiên nào để chạy tiếp.' });
      // Đã Lọc luôn phần đã cào thì phiên chốt Hoàn tất cho file tạm,
      // nhưng cào vẫn còn thiếu: Chạy tiếp vẫn phải cào nốt phần còn
      // lại rồi lọc + check trên tổng mới (stageCrawlApi hạ cờ lọc/check
      // khi cào bổ sung xong). Chỉ chặn khi cào cũng đã xong hết.
      if (rt.state.finished && rt.state.crawl.done) return sendJson(res, 400, { ok: false, error: 'Phiên của ' + threadLabel(rt) + ' đã hoàn tất.' });
      if (rt.state.finished && !rt.state.crawl.done) {
        rt.state.finished = false;
        rt.state.finishedAt = null;
      }
      var rConc = Number(rb.checkConcurrency);
      if (rb.checkConcurrency !== undefined && isFinite(rConc)) {
        rt.state.input.checkConcurrency = clampCheckConcurrency(rConc, CHECK_CONCURRENCY_DEFAULT);
      }
      var rCrawlConc = Number(rb.crawlConcurrency);
      if (rb.crawlConcurrency !== undefined && isFinite(rCrawlConc)) {
        rt.state.input.crawlConcurrency = clampCrawlConcurrency(rCrawlConc, CRAWL_CONCURRENCY_DEFAULT);
      }
      rt.state.stage = 'running';
      rt.state.error = '';
      rt.state.errorType = '';
      rt.state.errorStage = null;
      saveThreadState(rt);
      runPipeline(rt);
      return sendJson(res, 200, { ok: true });
    }

    // CHẠY LẠI RIÊNG 1 BƯỚC bằng thông số HIỆN TẠI trong các ô nhập:
    //  - stage 'crawl' : cào lại từ đầu (từ khóa/cookie/maxProducts hiện
    //    tại); dữ liệu cào mới thay dữ liệu cũ; kết quả check ảnh cũ GIỮ
    //    NGUYÊN theo URL để tái dùng sau khi lọc lại.
    //  - stage 'filter': lọc lại từ dữ liệu cào ĐÃ LƯU — TUYỆT ĐỐI không
    //    gọi API cào — bằng ngưỡng hiện tại (đã bán / hoa hồng / loại SP).
    //  - stage 'check' : chỉ check link trong tập đã lọc CHƯA có kết quả
    //    (kể cả link từng check lỗi cũng không thử lại); riêng link KHÔNG
    //    ĐẠT được tự check lại tối đa 5 lần/link ngay trong lượt check
    //    vừa chạy, khi còn từ 10 link không đạt trở lên.
    if (req.method === 'POST' && p === '/api/rerun-stage') {
      var ub2 = await readBody(req);
      var ut = findThread(ub2.threadId);
      if (!ut) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để chạy lại.' });
      if (ut.running || autoLoopRunning(ut)) return sendJson(res, 400, { ok: false, error: threadLabel(ut) + ' đang chạy (hoặc đang chạy vòng lặp ⚡ Tự động) — hãy bấm Dừng hoặc đợi chạy xong rồi mới chạy lại từng bước.' });
      var stageName = String(ub2.stage || '');
      if (stageName !== 'crawl' && stageName !== 'crawl-remaining' && stageName !== 'filter' && stageName !== 'filter-check' && stageName !== 'check') {
        return sendJson(res, 400, { ok: false, error: 'Bước chạy lại không hợp lệ (chỉ nhận crawl | filter | check).' });
      }
      var ust = ut.state;
      var concIn = Number(ub2.checkConcurrency);
      var crawlConcIn = Number(ub2.crawlConcurrency);
      if (stageName === 'crawl-remaining') {
        var rkws = [];
        if (Array.isArray(ub2.keywords)) rkws = ub2.keywords;
        else if (typeof ub2.keywords === 'string') rkws = ub2.keywords.split(/\r?\n/);
        rkws = rkws.map(function (k) { return String(k).trim(); }).filter(Boolean);
        if (!ust.input) {
          ust.input = { keywords: [], minSold: 0, minCommission: 0, productType: 'Cả hai', checkLimit: 0, checkConcurrency: CHECK_CONCURRENCY_DEFAULT, crawlConcurrency: CRAWL_CONCURRENCY_DEFAULT, maxProducts: ut.maxProducts };
        }
        // Gộp từ khóa trong ô nhập vào phiên (giữ thứ tự, bỏ trùng) —
        // từ đã cào xong giữ nguyên kết quả, chỉ cào phần chưa xong.
        var merged = (ust.input.keywords || []).slice();
        rkws.forEach(function (k) { if (merged.indexOf(k) === -1) merged.push(k); });
        if (!merged.length) return sendJson(res, 400, { ok: false, error: 'Chưa nhập từ khóa nào cho ' + threadLabel(ut) + ' để cào.' });
        var remaining = merged.filter(function (k) { return !(ust.crawl.perKeyword[k] && ust.crawl.perKeyword[k].done); });
        if (!remaining.length) return sendJson(res, 400, { ok: false, error: threadLabel(ut) + ' đã cào xong tất cả ' + merged.length + ' từ khóa — không còn từ nào chưa cào. Muốn cào lại từ đầu thì bấm Làm mới (xóa phiên) rồi Chạy.' });
        var blockedRem = blockedKeywords(remaining);
        if (blockedRem.used.length || blockedRem.banned.length) {
          return sendJson(res, 400, {
            ok: false, blocked: blockedRem,
            error: 'Không thể cào phần còn thiếu: có từ khóa chưa cào đã dùng trong 30 ngày hoặc thuộc danh sách cấm cào.'
          });
        }
        ust.input.keywords = merged;
        ust.input.maxProducts = ut.maxProducts;
        if (ub2.crawlConcurrency !== undefined && isFinite(crawlConcIn)) ust.input.crawlConcurrency = clampCrawlConcurrency(crawlConcIn, CRAWL_CONCURRENCY_DEFAULT);
        if (ub2.minSold !== undefined) ust.input.minSold = Math.max(0, Number(ub2.minSold) || 0);
        if (ub2.minCommission !== undefined) ust.input.minCommission = Math.max(0, Number(ub2.minCommission) || 0);
        if (ub2.productType !== undefined && ['Nội địa', 'Ngoài nước (CB)', 'Cả hai'].indexOf(ub2.productType) !== -1) ust.input.productType = ub2.productType;
        if (ub2.checkConcurrency !== undefined && isFinite(concIn)) ust.input.checkConcurrency = clampCheckConcurrency(concIn, CHECK_CONCURRENCY_DEFAULT);
        ust.crawl.done = false;
        ust.finished = false;
        ust.finishedAt = null;
        if (!ust.createdAt) ust.createdAt = new Date().toISOString();
        if (!ust.startedAt) ust.startedAt = ust.createdAt;
        addLog(ut, '↻ Cào phần còn thiếu: ' + remaining.length + '/' + merged.length + ' từ khóa chưa cào — ' + (merged.length - remaining.length) + ' từ đã xong giữ nguyên kết quả, không cào lại.');
        saveThreadState(ut);
        runSingleStage(ut, 'crawl');
        return sendJson(res, 200, { ok: true });
      }
      if (stageName === 'crawl') {
        var kws = [];
        if (Array.isArray(ub2.keywords)) kws = ub2.keywords;
        else if (typeof ub2.keywords === 'string') kws = ub2.keywords.split(/\r?\n/);
        kws = kws.map(function (k) { return String(k).trim(); }).filter(Boolean);
        if (!kws.length && ust.input && Array.isArray(ust.input.keywords)) kws = ust.input.keywords.slice();
        if (!kws.length) return sendJson(res, 400, { ok: false, error: 'Chưa nhập từ khóa nào cho ' + threadLabel(ut) + ' để cào lại.' });
        var blockedRe = blockedKeywords(kws);
        if (blockedRe.used.length || blockedRe.banned.length) {
          return sendJson(res, 400, {
            ok: false, blocked: blockedRe,
            error: 'Không thể cào lại: có từ khóa đã dùng trong 30 ngày hoặc thuộc danh sách cấm cào.'
          });
        }
        if (!ust.input) {
          ust.input = { keywords: [], minSold: 0, minCommission: 0, productType: 'Cả hai', checkLimit: 0, checkConcurrency: CHECK_CONCURRENCY_DEFAULT, crawlConcurrency: CRAWL_CONCURRENCY_DEFAULT, maxProducts: ut.maxProducts };
        }
        ust.input.keywords = kws;
        ust.input.maxProducts = ut.maxProducts;
        if (ub2.crawlConcurrency !== undefined && isFinite(crawlConcIn)) ust.input.crawlConcurrency = clampCrawlConcurrency(crawlConcIn, CRAWL_CONCURRENCY_DEFAULT);
        if (ub2.minSold !== undefined) ust.input.minSold = Math.max(0, Number(ub2.minSold) || 0);
        if (ub2.minCommission !== undefined) ust.input.minCommission = Math.max(0, Number(ub2.minCommission) || 0);
        if (ub2.productType !== undefined && ['Nội địa', 'Ngoài nước (CB)', 'Cả hai'].indexOf(ub2.productType) !== -1) ust.input.productType = ub2.productType;
        if (ub2.checkConcurrency !== undefined && isFinite(concIn)) ust.input.checkConcurrency = clampCheckConcurrency(concIn, CHECK_CONCURRENCY_DEFAULT);
        // Reset bước cào + lọc + cờ check.done/hoàn tất; check.results GIỮ NGUYÊN
        ust.crawl = emptyState().crawl;
        ust.filter = { done: false, funnel: null, products: [] };
        ust.check.done = false;
        ust.finished = false;
        ust.finishedAt = null;
        if (!ust.createdAt) ust.createdAt = new Date().toISOString();
        if (!ust.startedAt) ust.startedAt = ust.createdAt;
        addLog(ut, '↻ Cào lại từ đầu với ' + kws.length + ' từ khóa hiện tại trong ô nhập (dữ liệu cào cũ bị thay bằng dữ liệu mới; kết quả check ảnh cũ vẫn giữ theo URL để tái dùng sau khi lọc).');
        saveThreadState(ut);
        runSingleStage(ut, 'crawl');
        return sendJson(res, 200, { ok: true });
      }
      if (stageName === 'filter' || stageName === 'filter-check') {
        if (!ust.input || !(ust.crawl.products && ust.crawl.products.length)) {
          return sendJson(res, 400, { ok: false, error: threadLabel(ut) + ' chưa có dữ liệu cào để lọc — hãy chạy cào trước.' });
        }
        if (ub2.minSold !== undefined) ust.input.minSold = Math.max(0, Number(ub2.minSold) || 0);
        if (ub2.minCommission !== undefined) ust.input.minCommission = Math.max(0, Number(ub2.minCommission) || 0);
        if (ub2.productType !== undefined && ['Nội địa', 'Ngoài nước (CB)', 'Cả hai'].indexOf(ub2.productType) !== -1) ust.input.productType = ub2.productType;
        ust.finished = false;
        ust.finishedAt = null;
        addLog(ut, (stageName === 'filter-check'
          ? '▶ Dùng luôn ' + ust.crawl.products.length + ' SP đã cào được để lọc 3 tầng + check ảnh (bỏ qua phần cào còn thiếu'
          : '↻ Lọc lại từ dữ liệu cào đã lưu (KHÔNG gọi API cào') +
          ') — ngưỡng hiện tại: đã bán ≥ ' + ust.input.minSold + ', hoa hồng ≥ ' + ust.input.minCommission + ' SGD, loại SP: ' + ust.input.productType + '.');
        if (ub2.checkConcurrency !== undefined && isFinite(concIn)) ust.input.checkConcurrency = clampCheckConcurrency(concIn, CHECK_CONCURRENCY_DEFAULT);
        saveThreadState(ut);
        runSingleStage(ut, stageName);
        return sendJson(res, 200, { ok: true });
      }
      // stageName === 'check'
      if (!ust.input || !ust.filter.done) {
        return sendJson(res, 400, { ok: false, error: threadLabel(ut) + ' chưa có kết quả lọc để check ảnh — hãy chạy lọc trước.' });
      }
      if (ub2.checkConcurrency !== undefined && isFinite(concIn)) ust.input.checkConcurrency = clampCheckConcurrency(concIn, CHECK_CONCURRENCY_DEFAULT);
      var retryN = 0;
      ust.check.done = false;
      ust.finished = false;
      ust.finishedAt = null;
      addLog(ut, '↻ Check tiếp: chỉ check các link trong tập đã lọc CHƯA có kết quả — link đã có kết quả (kể cả từng lỗi) không check lại.');
      saveThreadState(ut);
      runSingleStage(ut, 'check');
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/stop') {
      var sb = await readBody(req);
      var st2 = findThread(sb.threadId);
      if (!st2) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để dừng.' });
      st2.stopRequested = true;
      st2.autoStopRequested = true; // dừng cả vòng lặp ⚡ Tự động nếu đang chạy
      abortThreadRequests(st2); // hủy ngay request cào/check đang bay
      return sendJson(res, 200, { ok: true });
    }

    // ⚡ VÒNG LẶP TỰ ĐỘNG ĐỦ LINK FINAL: bấm nút với mục tiêu N link đạt —
    // demo tự lặp xin từ khóa mới -> cào -> lọc -> check -> cộng dồn tới
    // khi đủ N (tối đa 10 vòng). Dữ liệu cộng dồn vào chính phiên hiện
    // tại của Luồng (chưa có phiên thì tạo phiên mới với ngưỡng gửi kèm).
    if (req.method === 'POST' && p === '/api/auto-loop') {
      var alb = await readBody(req);
      var alt = findThread(alb.threadId);
      if (!alt) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để chạy tự động. Hãy bấm Lưu cấu hình trước.' });
      if (alt.running || autoLoopRunning(alt)) return sendJson(res, 400, { ok: false, error: threadLabel(alt) + ' đang chạy — hãy dừng hoặc đợi xong rồi mới chạy tự động.' });
      var target = Math.floor(Number(alb.target) || 0);
      if (!isFinite(target) || target < 1 || target > 10000) {
        return sendJson(res, 400, { ok: false, error: 'Số link final cần đạt phải từ 1 đến 10000.' });
      }
      if (!String(localConfig.apiKey || '').trim()) {
        return sendJson(res, 400, { ok: false, error: 'CHƯA NHẬP API KEY đối tác — nhập key ở tab Kết nối API rồi bấm lại.' });
      }
      if (!threadCookies(alt).length) {
        return sendJson(res, 400, { ok: false, error: 'CHƯA DÁN COOKIE Shopee cho ' + threadLabel(alt) + ' — dán cookie rồi bấm lại.' });
      }
      var alProductType = ['Nội địa', 'Ngoài nước (CB)', 'Cả hai'].indexOf(alb.productType) !== -1 ? alb.productType : null;
      if (!alt.state.input) {
        var nowAl = new Date().toISOString();
        alt.state = emptyState();
        alt.state.createdAt = nowAl;
        alt.state.startedAt = nowAl;
        alt.state.input = {
          keywords: [], minSold: 0, minCommission: 0, productType: 'Cả hai',
          checkLimit: 0, checkConcurrency: CHECK_CONCURRENCY_DEFAULT,
          crawlConcurrency: CRAWL_CONCURRENCY_DEFAULT, maxProducts: alt.maxProducts
        };
      }
      // Ngưỡng/thông số hiện tại trong ô nhập của Luồng áp cho các vòng tới
      if (alb.minSold !== undefined) alt.state.input.minSold = Math.max(0, Number(alb.minSold) || 0);
      if (alb.minCommission !== undefined) alt.state.input.minCommission = Math.max(0, Number(alb.minCommission) || 0);
      if (alProductType) alt.state.input.productType = alProductType;
      if (alb.checkConcurrency !== undefined && isFinite(Number(alb.checkConcurrency))) {
        alt.state.input.checkConcurrency = clampCheckConcurrency(Number(alb.checkConcurrency), CHECK_CONCURRENCY_DEFAULT);
      }
      if (alb.crawlConcurrency !== undefined && isFinite(Number(alb.crawlConcurrency))) {
        alt.state.input.crawlConcurrency = clampCrawlConcurrency(Number(alb.crawlConcurrency), CRAWL_CONCURRENCY_DEFAULT);
      }
      if (alb.maxProducts !== undefined) {
        // Số trang cào chọn ngay trong khối ⚡ Tự động — lưu thành độ sâu
        // của Luồng luôn (đồng bộ với ô ở mục ① Kết nối).
        alt.maxProducts = validMaxProducts(alb.maxProducts, alt.maxProducts);
        var cfgTh = localConfig.threads.filter(function (x) { return x.id === alt.id; })[0];
        if (cfgTh) { cfgTh.maxProducts = alt.maxProducts; saveConfig(); }
      }
      alt.state.input.maxProducts = alt.maxProducts;
      var prevLoop = alt.state.autoLoop;
      alt.state.autoLoop = {
        target: target,
        round: 0,
        maxRounds: 10,
        status: 'running',
        keywords: (prevLoop && Array.isArray(prevLoop.keywords)) ? prevLoop.keywords : [],
        // Từ khóa người dùng đã kiểm tra trong popup 👁 — vòng 1 cào đúng
        // các từ này, không xin Muse lại; vòng sau mới xin từ mới.
        firstKeywords: (Array.isArray(alb.firstKeywords) ? alb.firstKeywords : [])
          .filter(function (k) { return typeof k === 'string' && k.trim() && !isBannedKeyword(k.trim()); })
          .map(function (k) { return k.trim(); }).slice(0, 20),
        topic: typeof alb.topic === 'string' ? alb.topic.trim().slice(0, 500) : '',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        lastError: ''
      };
      alt.autoStopRequested = false;
      addLog(alt, '⚡ Bắt đầu vòng lặp tự động: mục tiêu ' + target + ' link final (đã có ' + countPassFinal(alt.state) + '), tối đa 10 vòng, mỗi vòng 20 từ khóa mới không trùng sổ đã dùng 30 ngày.');
      saveThreadState(alt);
      runAutoLoop(alt);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/auto-loop/stop') {
      var asb = await readBody(req);
      var ast = findThread(asb.threadId);
      if (!ast) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để dừng tự động.' });
      ast.autoStopRequested = true;
      ast.stopRequested = true;
      abortThreadRequests(ast); // hủy ngay request cào/check đang bay
      return sendJson(res, 200, { ok: true });
    }

    // Sổ từ khóa đã dùng 30 ngày: UI lấy để tránh khi tự động tạo + hiện
    // số lượng; nút xóa sổ nằm ở tab ⚡ Tự động.
    if (req.method === 'GET' && p === '/api/used-keywords') {
      pruneUsedKeywords();
      var items = Object.keys(usedKeywords.used)
        .map(function (k) { return usedKeywords.used[k]; })
        .sort(function (a, b) { return b.at - a.at; })
        .slice(0, 500)
        .map(function (x) { return { kw: x.kw, at: x.at }; });
      return sendJson(res, 200, {
        ok: true, count: items.length,
        keywords: items.map(function (x) { return x.kw; }),
        items: items
      });
    }
    if (req.method === 'POST' && p === '/api/used-keywords/clear') {
      usedKeywords.used = {};
      saveUsedKeywords();
      return sendJson(res, 200, { ok: true });
    }
    // Xóa TỪNG từ khóa khỏi sổ (để được phép dùng lại ngay, không chờ 30 ngày)
    if (req.method === 'POST' && p === '/api/used-keywords/delete') {
      var udb = await readBody(req);
      var ukw = typeof udb.keyword === 'string' ? udb.keyword.trim() : '';
      if (!ukw) return sendJson(res, 400, { ok: false, error: 'Chưa chỉ định từ khóa cần xóa khỏi sổ.' });
      delete usedKeywords.used[ukw.toLowerCase()];
      saveUsedKeywords();
      return sendJson(res, 200, { ok: true });
    }

    // Danh sách từ khóa CẤM CÀO: xem / thêm / xóa cụm cấm (lưu bền,
    // dùng chung mọi Luồng). Áp dụng ngay cho lượt cào + tự động tạo sau đó.
    if (req.method === 'GET' && p === '/api/banned-keywords') {
      return sendJson(res, 200, { ok: true, terms: bannedKeywords.terms, defaults: BANNED_KW_DEFAULTS });
    }
    if (req.method === 'POST' && p === '/api/banned-keywords') {
      var bkb = await readBody(req);
      var term = typeof bkb.term === 'string' ? bkb.term.trim().slice(0, 80) : '';
      if (!term) return sendJson(res, 400, { ok: false, error: 'Chưa nhập cụm cấm.' });
      if (bkb.action === 'add') {
        var exists = bannedKeywords.terms.some(function (x) {
          return normalizeKwText(x) === normalizeKwText(term);
        });
        if (!exists) { bannedKeywords.terms.push(term); saveBannedKeywords(); }
      } else if (bkb.action === 'delete') {
        // Cụm MẶC ĐỊNH không xóa được — tránh xóa nhầm hàng nhạy cảm.
        var isDefault = BANNED_KW_DEFAULTS.some(function (x) {
          return normalizeKwText(x) === normalizeKwText(term);
        });
        if (isDefault) {
          return sendJson(res, 400, { ok: false, error: '"' + term + '" là cụm cấm mặc định — không xóa được để tránh xóa nhầm.' });
        }
        bannedKeywords.terms = bannedKeywords.terms.filter(function (x) {
          return normalizeKwText(x) !== normalizeKwText(term);
        });
        saveBannedKeywords();
      } else {
        return sendJson(res, 400, { ok: false, error: 'Hành động không hợp lệ (chỉ nhận add | delete).' });
      }
      return sendJson(res, 200, { ok: true, terms: bannedKeywords.terms });
    }

    // Làm mới (xóa phiên) CỦA RIÊNG 1 LUỒNG — luồng khác không bị đụng tới.
    if (req.method === 'POST' && p === '/api/reset') {
      var db = await readBody(req);
      var dt = findThread(db.threadId);
      if (!dt) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để xóa phiên.' });
      if (dt.running || autoLoopRunning(dt)) return sendJson(res, 400, { ok: false, error: threadLabel(dt) + ' đang chạy (hoặc đang chạy vòng lặp ⚡ Tự động), hãy dừng trước khi xóa phiên.' });
      resetThread(dt);
      return sendJson(res, 200, { ok: true });
    }

    // Xóa phiên của TẤT CẢ luồng (nút ở đầu trang — UI luôn hỏi xác nhận trước)
    if (req.method === 'POST' && p === '/api/reset-all') {
      var anyRunning = threadOrder.some(function (id) { return threads[id].running; });
      if (anyRunning) return sendJson(res, 400, { ok: false, error: 'Đang có luồng chạy — hãy dừng hết trước khi xóa toàn bộ phiên.' });
      threadOrder.forEach(function (id) { resetThread(threads[id]); });
      return sendJson(res, 200, { ok: true });
    }

    // Tải Excel ĐÃ LỌC của 1 luồng — đúng 5 cột chuẩn, gồm các SP qua 3 tầng
    // lọc của LUỒNG ĐÓ. Khả dụng ngay khi lọc xong, không cần chờ check ảnh.
    if (req.method === 'GET' && p === '/api/export-filtered') {
      var et = findThread(u.searchParams.get('thread'));
      if (!et) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để xuất file.' });
      if (!et.state.filter.done) return sendJson(res, 400, { ok: false, error: threadLabel(et) + ' chưa có kết quả lọc để xuất.' });
      var faoa = [['name', 'url', 'historical_sold', 'product_type', 'commission_amount']];
      et.state.filter.products.forEach(function (pr) {
        faoa.push([
          pr.name || '',
          pr.url || '',
          (pr.historical_sold === null || pr.historical_sold === undefined) ? '' : pr.historical_sold,
          pr.product_type || '',
          (pr.commission_amount === null || pr.commission_amount === undefined) ? '' : pr.commission_amount
        ]);
      });
      var fbuf = Buffer.from(XLSX.buildXlsx(faoa));
      res.writeHead(200, {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': 'attachment; filename="shopee-da-loc-' + et.id + '.xlsx"',
        'content-length': fbuf.length
      });
      return res.end(fbuf);
    }

    // Tải file Excel CUỐI của 1 luồng — đúng 6 cột theo mẫu tool Check Ảnh cũ:
    // shopee_url, item_id, shop_id, title, images (chỉ URL ảnh đầu), description.
    // CHỈ gồm sản phẩm ĐẠT mức C sau check ảnh CỦA LUỒNG ĐÓ.
    if (req.method === 'GET' && p === '/api/export') {
      var xt2 = findThread(u.searchParams.get('thread'));
      if (!xt2) return sendJson(res, 400, { ok: false, error: 'Không tìm thấy luồng để xuất file.' });
      if (!xt2.state.filter.done) return sendJson(res, 400, { ok: false, error: threadLabel(xt2) + ' chưa có kết quả lọc để xuất.' });
      var eaoa = [['shopee_url', 'item_id', 'shop_id', 'title', 'images', 'description']];
      var nPass = 0;
      xt2.state.filter.products.forEach(function (pr) {
        var c = xt2.state.check.results[pr.url];
        if (!c || c.ghi_chu !== 'Đạt') return;
        var m = /\/product\/(\d+)\/(\d+)/.exec(pr.url || '');
        var shopId = m ? Number(m[1]) : '';
        var itemId = m ? Number(m[2]) : '';
        eaoa.push([pr.url || '', itemId, shopId, c.title || '', c.first_image || '', c.description || '']);
        nPass++;
      });
      if (!nPass) return sendJson(res, 400, { ok: false, error: threadLabel(xt2) + ' chưa có sản phẩm nào ĐẠT sau check ảnh để xuất file cuối.' });
      var ebuf = Buffer.from(XLSX.buildXlsx(eaoa));
      res.writeHead(200, {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': 'attachment; filename="shopee-file-cuoi-' + xt2.id + '.xlsx"',
        'content-length': ebuf.length
      });
      return res.end(ebuf);
    }

    // Static
    if (req.method === 'GET') {
      var rel = p === '/' ? 'index.html' : p.replace(/^\//, '');
      var file = path.join(PUBLIC_DIR, rel);
      if (file.indexOf(PUBLIC_DIR) === 0 && fs.existsSync(file) && fs.statSync(file).isFile()) {
        var ext = path.extname(file).toLowerCase();
        res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
        return res.end(fs.readFileSync(file));
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Không tìm thấy');
    }

    res.writeHead(405); res.end();
  } catch (e) {
    sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
});

initThreads();
// Muse2API tự quản (từ bản 2026.12.10-6): đảm bảo demo luôn có sẵn 1 API
// key của riêng nó TRƯỚC khi nhận request — chưa có key thì tự sinh +
// đánh dấu managed + lưu config ngay (key người dùng đã đặt thủ công ở các
// bản trước được tôn trọng nguyên vẹn, không sinh đè).
ensureMuse2apiKey();
// Tự cài Muse2API (bản 2026.12.10-7): dọn phần tải/giải nén DỞ của lần
// chạy trước (nếu server từng bị kill -9 giữa lúc tải) — lượt cài mới sẽ
// làm lại sạch sẽ từ đầu khi ensure chạy.
cleanupMuse2apiDownloads();

function onServerListening() {
  console.log('Shopee Pipeline Demo (đa luồng) đang chạy: http://localhost:' + PORT);
  // Chat Bot Muse: thăm dò trạng thái Muse2API + xử lý tiếp các job chat
  // còn đang chờ/dang dở từ trước khi server tắt (job running đã được trả
  // về queued lúc nạp state).
  refreshApiProbe();
  kickBridgeQueue();
  // Tự chạy Muse2API ngầm nếu tìm thấy thư mục của nó và chưa có bản nào
  // đang chạy ở địa chỉ cấu hình (không spawn trùng). Demo tắt thì
  // Muse2API vẫn chạy tiếp — nó là dịch vụ ngầm độc lập.
  muse2apiEnsureRunning('startup').then(function (r) {
    if (r && (r.ok || r.error)) {
      console.log('- Muse2API: ' + (r.message || r.error || ''));
    }
  }, function (e) { console.error('Lỗi tự khởi động Muse2API:', (e && e.message) || e); });
  threadOrder.forEach(function (id) {
    var t = threads[id];
    if (t.state.input && !t.state.finished) {
      console.log('- ' + threadLabel(t) + ' (' + id + '): có phiên chưa hoàn tất được lưu từ trước — mở web và bấm "Chạy tiếp" trong cụm của luồng để đi tiếp.');
    }
    // Vòng lặp ⚡ Tự động đang dở khi server tắt -> chạy tiếp ngay khi
    // server lên (từ khóa đã cào không cào lại, link đã đạt giữ nguyên).
    if (autoLoopRunning(t)) {
      console.log('- ' + threadLabel(t) + ' (' + id + '): vòng lặp ⚡ Tự động đang dở (' +
        countPassFinal(t.state) + '/' + t.state.autoLoop.target + ' link final) — tự chạy tiếp.');
      addLog(t, '⚡ Server khởi động lại — vòng lặp tự động chạy tiếp từ ' + countPassFinal(t.state) + '/' + t.state.autoLoop.target + ' link final.');
      saveThreadState(t);
      runAutoLoop(t);
    }
  });
}

// Mở cổng 4893. Trường hợp ĐẶC BIỆT của tự khởi động lại sau cập nhật
// (env DEMO_SELF_RESTART=1): tiến trình cũ có thể chưa nhả cổng kịp ->
// gặp EADDRINUSE thì THỬ LẠI mỗi 500ms, tối đa ~20 giây, thay vì chết
// ngay. Khởi động THƯỜNG (không có env này) mà trùng cổng -> báo lỗi và
// thoát ngay như cũ (tránh nuốt lỗi khi người dùng mở 2 server thật).
var LISTEN_RETRY_DEADLINE = Date.now() + 20000;
server.on('error', function (e) {
  if (e && e.code === 'EADDRINUSE' && process.env.DEMO_SELF_RESTART === '1' && Date.now() < LISTEN_RETRY_DEADLINE) {
    console.log('Cổng ' + PORT + ' đang bận (tiến trình server cũ chưa nhả) — thử mở lại sau 500ms…');
    setTimeout(function () { server.listen(PORT, onServerListening); }, 500);
    return;
  }
  if (e && e.code === 'EADDRINUSE') {
    // Bản 2026.12.10-10: khởi động THƯỜNG mà trùng cổng — phần lớn là do
    // server demo CŨ vẫn đang chạy (người dùng mở start.bat lần 2 mà cửa
    // sổ console cũ chưa đóng). Thăm dò chính demo ở cổng này trước khi
    // bỏ cuộc thay vì chết với thông điệp thô EADDRINUSE như trước.
    handleListenPortBusy();
    return;
  }
  console.error('Không khởi động được server demo: ' + ((e && e.message) || e));
  process.exit(1);
});

// Thăm dò http://127.0.0.1:PORT/api/config (timeout ~1,5 giây):
// - HTTP 200 + JSON có trường version -> cổng đang do CHÍNH demo này
//   phục vụ (server cũ còn chạy): in thông điệp thân thiện (tiếng Việt
//   không dấu, cùng phong cách start.bat) rồi thoát 0 — start.bat thấy
//   mã 0 thì không pause, cửa sổ tự đóng, không ai tưởng tool hỏng.
// - Thăm dò thất bại / không phải demo -> cổng bị chương trình KHÁC
//   chiếm: báo dễ hiểu và thoát 1 như cũ. Mọi đường đều process.exit
//   tường minh — không treo tiến trình.
async function handleListenPortBusy() {
  var isDemo = false;
  try {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 1500);
    try {
      var res = await fetch('http://127.0.0.1:' + PORT + '/api/config', { signal: ctrl.signal });
      if (res.status === 200) {
        var data = null;
        try { data = await res.json(); } catch (e2) { data = null; }
        if (data && typeof data.version === 'string' && data.version) isDemo = true;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (e) { isDemo = false; }
  if (isDemo) {
    console.log('');
    console.log('Demo DANG CHAY SAN roi o http://localhost:' + PORT);
    console.log('Mo trinh duyet vao dia chi do la dung tiep duoc.');
    console.log('Cua so nay chi la ban mo thua (server cu van dang chay) - dong cua so nay di, khong sao ca.');
    process.exit(0);
  }
  console.error('Cong ' + PORT + ' dang bi mot chuong trinh KHAC chiem dung, demo khong mo duoc.');
  console.error('Hay dong chuong trinh do (hoac khoi dong lai may) roi chay lai start.bat.');
  process.exit(1);
}
server.listen(PORT, onServerListening);
