# Shopee Pipeline Demo — Hướng dẫn

Web demo cho quy trình Shopee affiliate, mô hình **ĐA LUỒNG**: mỗi **Luồng** là 1 phiên chạy
độc lập — **nhập từ khóa → cào THẬT qua API đối tác → lọc 3 tầng → check ảnh → tải file Excel**.
Chạy hoàn toàn bằng Node.js thuần, **không cần cài thêm thư viện nào**.

## Bố cục giao diện — mỗi luồng 1 trang (tab) riêng

Đầu trang là **thanh tab**: `[🔑 Kết nối API] [Luồng 1] [Luồng 2] … [＋ Thêm luồng]`. Chat Bot Muse **không còn là tab** — từ bản 2026.12.10-3 nó là **popup mini chat nổi ở góc dưới-phải** (nút `🤖 Chat Muse`), mở được từ mọi trang — xem mục riêng "Chat Bot Muse AI (qua Muse2API)" bên dưới.

- Tab **Kết nối API**: phần **dùng chung** — API key (nhập **1 lần**, dùng chung cho mọi luồng),
  nút Kiểm tra key, nút Lưu cấu hình và nút Xóa phiên tất cả luồng.
- **Popup 🤖 Chat Muse** (nút nổi cố định góc dưới-phải, có mặt ở mọi trang): mini chat gọi
  **Muse2API** (API cục bộ trên máy bạn — từ bản 2026.12.10-5, không còn extension lái phiên
  muse.ai) để xin từ khoá theo ngành / đào sâu
  từ khóa rồi đẩy sang ô từ khóa của luồng — chi tiết ở mục "Chat Bot Muse AI" bên dưới.
- Mỗi tab **Luồng N** mở ra **trang riêng của luồng đó**, chứa **toàn bộ thông số riêng**:
  cookie Shopee (+ proxy), số trang cào, từ khóa, ngưỡng lọc (đã bán tối thiểu, hoa hồng tối thiểu,
  loại sản phẩm), số luồng check ảnh song song, tiến trình, nhật ký, nút **Chạy / Chạy tiếp /
  Dừng / Làm mới**, nút **× Xóa luồng** và **nút tải file cuối riêng**.
- Ấn **＋ Thêm luồng** ở cuối thanh tab: tạo luồng mới và **tự chuyển sang trang của luồng đó**.
  Xóa luồng bằng nút **× Xóa luồng** trong trang của luồng (có hỏi xác nhận; không xóa được
  khi chỉ còn 1 luồng).
- **Chuyển tab không làm gián đoạn** luồng đang chạy ở tab khác. Tab của luồng đang chạy hiện
  **chấm xanh dương nhấp nháy**; luồng bị lỗi thì tab hiện **dấu ⚠ đỏ** kèm chấm đỏ — kể cả khi
  bạn đang xem tab khác. Banner lỗi key (dùng chung) và dòng tóm tắt lỗi của các luồng nằm ở
  **khu vực dính trên cùng**, thấy được từ mọi tab; bấm vào dòng tóm tắt là nhảy sang trang
  của luồng bị lỗi.
- Tab đang mở được **nhớ lại khi F5** / mở lại trình duyệt (lưu trong localStorage của
  trình duyệt theo id luồng).
- **Giao diện dùng full màn hình và tự co giãn theo kích cỡ màn**: nội dung trải rộng tối đa
  1920px (không còn bị bó vào cột hẹp ở giữa). Màn rất rộng: 4 thẻ công đoạn xếp 1 hàng,
  các ô thông số 4 ô/hàng. Màn vừa (1101–1500px): thẻ công đoạn xếp 2×2. Màn nhỏ
  (861–1100px): ô thông số rớt xuống 2 ô/hàng. Máy tính bảng (641–860px): thanh tab cuộn
  ngang được, khối cookie xếp 1 cột. Điện thoại (≤640px): mọi khối xếp 1 cột, nút bấm cao
  tối thiểu 40px cho dễ chạm; bảng kết quả cuộn ngang trong khung riêng, không phá trang.

## Cách chạy

1. Cài **Node.js** (bản 18 trở lên) nếu máy chưa có: https://nodejs.org
2. Mở thư mục `shopee-pipeline-demo`, chạy lệnh:

   ```
   node server.js
   ```

   (Trên Windows có thể nhấp đúp file `start.bat`.)
3. Mở trình duyệt vào: **http://localhost:4893**
4. Vào tab **Kết nối API**: nhập **API key** → chuyển sang tab **Luồng 1**: dán cookie, nhập từ
   khóa, đặt ngưỡng lọc → bấm **Lưu cấu hình** ở tab Kết nối API (hoặc bấm **Chạy** luôn,
   hệ thống tự lưu trước khi chạy).
5. Tải kết quả bằng nút **Tải file Excel cuối** nằm ngay trong **thẻ Hoàn tất** của từng
   luồng — có sau khi check ảnh xong, chỉ gồm sản phẩm đạt. (Dữ liệu đã lọc 5 cột xem
   trực tiếp trong bảng kết quả trên trang của luồng.)

Muốn tắt: quay lại cửa sổ đang chạy server và bấm `Ctrl + C`.

Nếu mở `start.bat` mà thấy báo **demo đang chạy sẵn** (server cũ vẫn còn chạy ở một cửa sổ console khác chưa đóng) thì không phải lỗi — cứ mở trình duyệt vào http://localhost:4893 dùng tiếp, cửa sổ vừa mở là bản thừa, đóng đi được. Muốn khởi động lại sạch thì đóng cửa sổ console cũ trước rồi mới chạy lại `start.bat`.

## Nhập API key + cookie (chỉ lưu trên máy của bạn)

1. **API key:** dán key đối tác của bạn (dạng `v69_ptn_...`, do viet69.phmax.vn cấp) vào ô API key
   ở tab **Kết nối API**. Bấm **Kiểm tra key** để gọi thử — màn hình hiện tên gói, hạn dùng và gói có được bật
   check hoa hồng hay không. Kiểm tra key **không trừ lượt cào**.
2. **Cookie Shopee (theo từng luồng):** đăng nhập Shopee bằng tài khoản của bạn trên trình duyệt,
   lấy chuỗi cookie của phiên đăng nhập đó rồi dán vào ô cookie **trong trang của luồng tương ứng**.
   Có proxy thì viết theo dạng `cookie | host:port:user:pass` trong cùng ô.
   Một trang luồng có thể dán nhiều dòng cookie (mỗi dòng = 1 luồng cào song song qua API).
   ⚠ Cookie coi như mật khẩu: **không dán cookie vào chat hay nơi công cộng**. Cookie từng bị lộ
   thì hãy đăng xuất Shopee (mọi thiết bị) rồi đăng nhập lại để được cấp cookie mới.
3. **Kiểm tra cookie (từng luồng):** mỗi trang luồng có nút **🍪 Kiểm tra cookie** — hệ thống gọi thử API
   đối tác bằng cookie của luồng đó (1 lượt cào nhỏ ở mức Trang 1 thật — maxProducts=24) và báo ngay:
   **cookie còn SỐNG** / **cookie đã CHẾT** / **chưa kết luận được** (khi đó biết chắc khi cào thật).
   Lưu ý: kiểm tra **tốn 1 lượt cào nhỏ** trong hạn mức của gói.
4. Bấm **Lưu cấu hình**. Key + cookie các luồng được lưu vào file `config.local.json`
   **ngay trong thư mục demo trên máy của bạn** để lần sau khỏi nhập lại.
   **TUYỆT ĐỐI không gửi file `config.local.json` cho bất kỳ ai, không đưa lên mạng/GitHub** —
   ai có file đó là dùng được key và tài khoản Shopee của bạn. (File này **không có trong file zip**
   của demo.)
5. Chưa nhập key hoặc luồng chưa có cookie mà bấm **Chạy** → luồng đó **dừng ngay ở công đoạn cào**
   và báo rõ đang thiếu key hay thiếu cookie. Nhập/Lưu xong thì bấm **Chạy tiếp** trong trang
   của luồng đó. Các luồng khác không bị ảnh hưởng.

### Lượt chạy đầu tiên — để mức Trang 1

- Độ sâu cào chọn theo **trang Shopee thật** trong trang luồng: chỉ còn
  **Trang 1 / 3 / 5 / 10**. API đối tác chỉ nhận số sản phẩm tối đa nên demo quy đổi
  ~24 SP/trang (maxProducts gửi API đối tác): **Trang 1 = 24 SP/từ khóa**,
  **Trang 3 = 72**, **Trang 5 = 120**, **Trang 10 = 240**.
  Luồng cũ đang để mức cũ sẽ tự chuyển thành cùng nhãn trang thật
  (vd Trang 3 cũ 600 SP -> Trang 3 thật 72 SP).
- Lượt đầu hãy chọn **Trang 1** và 1 từ khóa cho nhanh.
  Ổn rồi mới tăng lên (Trang 3 / Trang 5 / Trang 10).
- Ô **"Từ khóa cào song song (1–20)"** (mặc định 3): số từ khóa được cào CÙNG LÚC
  trong 1 luồng cho nhanh hơn. Kết quả gộp vẫn theo đúng thứ tự danh sách từ khóa
  như khi cào lần lượt; 1 từ khóa lỗi thì demo ngừng cào thêm từ khóa mới, các từ
  đang cào dở được lưu lại, bấm **Chạy tiếp** để cào nốt các từ chưa xong. Chọn 1
  = cào lần lượt từng từ khóa như trước. ⚠ Mức song song cao phụ thuộc giới hạn
  của API đối tác — đặt quá cao có thể bị API chặn/lỗi; khi đó demo báo lỗi rõ
  ràng và bấm **Chạy tiếp** (nên hạ mức song song xuống) là chạy tiếp được.
- Response gốc của các lượt cào của từng luồng (mỗi từ khóa 1 response, tích lũy
  trong cùng 1 file) được lưu nguyên văn ở
  **`state/last-api-raw-<id luồng>.json`** (chỉ chứa dữ liệu API trả về — **không chứa key,
  không chứa cookie**). Nếu API đổi format, gửi lại file này để đối chiếu. Sản phẩm thiếu
  trường nào thì **không qua được tầng lọc của trường đó** — hệ thống báo rõ chứ không tự
  điền số 0 (trừ trường hợp "không có hoa hồng" — xem bảng dưới).

## Từ khóa đang hot trên Shopee — ĐÃ GỠ khỏi giao diện

> Tính năng "🔥 Từ khóa đang hot" (nút + panel chip trong trang của mỗi luồng) đã được **gỡ khỏi
> giao diện từ bản 2026.12.10-3** — phần từ khóa nay do Chat Bot Muse lo. Endpoint phía server
> (`/api/hot-keywords`) vẫn được giữ nguyên phòng khi cần dùng lại, nhưng giao diện không còn nút nào gọi tới.

## Chat Bot Muse AI (qua Muse2API) — popup mini chat góc dưới-phải

Popup **🤖 Chat Muse** cho bạn "xin từ khoá" theo ngành từ Muse rồi
**đẩy thẳng list từ khóa sang ô từ khóa của một luồng** để cào.

> **Thay đổi lớn từ bản 2026.12.10-5:** Chat Bot **KHÔNG còn dùng extension
> lái phiên muse.ai nữa** (đã gỡ hẳn extension `muse-bridge-extension`).
> Demo nay gọi thẳng **Muse2API** — một server API chạy trên chính máy của
> bạn — nên **KHÔNG cần cài extension, KHÔNG cần mở tab muse.ai**. Muse2API
> tự lo phiên trình duyệt/tài khoản Muse của nó.
>
> **Từ bản 2026.12.10-6 — demo TỰ QUẢN Muse2API:** demo **tự tìm thư mục
> Muse2API, tự chạy nó NGẦM và tự sinh API key** cho nó. Bạn **không phải
> tự mở Muse2API, không phải lấy/dán key nữa**.
>
> **Từ bản 2026.12.10-7 — demo TỰ TẢI & TỰ CÀI Muse2API:** máy chưa có
> Muse2API thì demo **tự tải bản portable chính thức (v1.6.8) từ GitHub
> Releases của dự án Muse2API, tự giải nén và tự đặt vào đúng chỗ** rồi
> mới tự chạy ngầm như trên. Bạn **không phải tự tải, tự giải nén hay đặt
> thư mục nữa** — mở demo lên là demo tự lo hết.
>
> **Từ bản 2026.12.10-9 — chạy đúng CHẾ ĐỘ DỊCH VỤ + key dùng chung qua
> `.env`:** các bản trước demo mở file `Muse2API_Studio.exe` trơn — cách
> đó chỉ bật **giao diện Studio**, dịch vụ API **không chạy** (phải có
> người bấm nút **"Chạy dịch vụ"** trong cửa sổ Studio thì cổng API mới
> mở — đây là lý do chatbot mãi "đang khởi động" ở các bản trước). Từ
> bản này demo chạy bản portable bằng tham số **`--service`**: dịch vụ
> API chạy **nền, không cửa sổ**, không cần bấm nút nào. Đồng thời demo
> và Muse2API nay **dùng chung một API key qua file `.env`** nằm trong
> thư mục Muse2API: `.env` đã có key thì demo **nhận key đó**, chưa có
> thì demo **ghi key của nó vào** — nên kể cả khi bạn tự mở Studio và
> bấm "Chạy dịch vụ" ở đó, demo vẫn gọi API bằng đúng key đó, không bị
> lỗi 401. **Cửa sổ Studio từ nay chỉ còn cần khi bạn muốn tự xem/tự
> thao tác trong Muse2API** — việc đăng nhập tài khoản Muse vẫn làm
> ở **trang quản trị** như mục dưới.

### Thiết lập Muse2API (làm 1 lần)

1. **Mở demo** (`start.bat`) — demo tự lo toàn bộ phần Muse2API:
   - Nếu máy **chưa có Muse2API**: demo **tự tải bản portable chính thức**
     về (lần đầu sẽ lâu hơn tùy tốc độ mạng — theo dõi ở popup Chat Muse →
     tab **🧰 Công cụ**: dòng trạng thái hiện "⬇ Đang tự tải Muse2API… %"
     kèm thanh tiến độ, rồi "📦 Đang giải nén…"), tự cài vào thư mục con
     **`muse2api/`** ngay trong thư mục demo.
   - Sau đó demo **tự khởi động Muse2API chạy ngầm ở chế độ dịch vụ**
     (nếu chưa có bản nào đang chạy — bản portable được chạy bằng tham số
     `--service` nên **không hiện cửa sổ Studio**) và **tự lo API key**:
     key được đồng bộ qua file `.env` trong thư mục Muse2API để demo và
     Muse2API luôn dùng **chung một key**. Bạn không cần tải app, không
     cần mở app Muse2API, không cần lấy key ở đâu cả. Dòng trạng thái
     sẽ báo "✔ Muse2API đang chạy ngầm — đã kết nối, sẵn sàng chat". Có nút
     **▶ Khởi động Muse2API** (khi nó đang dừng) và **↻ Khởi động lại** (chỉ
     áp dụng cho bản do demo tự quản).
   - Nếu lần tự tải **thất bại** (mất mạng, GitHub không vào được, gói tải
     về lỗi): dòng trạng thái hiện rõ nguyên nhân kèm nút
     **↻ Tải lại Muse2API** — mạng ổn định lại thì bấm nút đó, demo tải
     lại từ đầu. Demo **không** tự thử lại vô hạn.
   - *Đường dự phòng (thường không cần):* nếu bạn đã có sẵn Muse2API và
     muốn dùng bản đó, cứ đặt thư mục của nó là `muse2api/` ngay trong thư
     mục demo (hoặc ngang cấp với thư mục demo) — demo thấy có bản hợp lệ
     thì **không tải gì thêm**. Để ở chỗ khác nữa thì mở tab 🧰 Công cụ →
     **⚙ Cài đặt nâng cao** → điền ô **Thư mục Muse2API** rồi bấm Lưu.
     Bản **portable**: trong thư mục phải có `Muse2API_Studio.exe`
     (demo chạy file này bằng tham số `--service` — chế độ dịch vụ nền,
     không mở cửa sổ Studio). Bản
     **mã nguồn**: phải có `windows_standalone.py` và **đã chạy
     `01_CAI_DAT.bat` 1 lần** trong thư mục đó (để có thư mục `.venv`) —
     chưa chạy thì trạng thái sẽ báo "chưa cài đặt".
2. **Việc tay duy nhất còn lại — đăng nhập Muse 1 lần**: bấm nút
   **🌐 Mở trang quản trị Muse2API** (ở tab 🧰 Công cụ) và **đăng nhập /
   import cookie tài khoản Muse** của bạn trong trang quản trị đó (làm
   1 lần — Muse2API dùng nó để chạy phiên Muse của nó; demo không hề chạm
   vào cookie này). Nếu chưa làm bước này, chat sẽ báo lỗi `noaccount` kèm
   nút mở thẳng trang quản trị.

Lưu ý về vòng đời: Muse2API do demo spawn là **tiến trình chạy ngầm độc
lập** — **đóng demo KHÔNG tắt Muse2API**, nó vẫn chạy tiếp cho lần mở demo
sau (và demo mở lại sẽ nhận ra nó đang chạy, không spawn trùng). Muốn tắt
hẳn Muse2API, tắt tiến trình của nó trong Task Manager như một app bình
thường. Nhật ký khởi động của nó nằm ở `state/muse2api.log` trong thư mục
demo.

Từ bản 2026.12.10-9, demo và Muse2API **dùng chung key qua file `.env`**
trong thư mục Muse2API (demo tự đồng bộ trước mỗi lần chạy/thăm dò),
nên bản Muse2API bạn tự mở **từ chính thư mục đó** — kể cả khi bạn tự
bấm "Chạy dịch vụ" trong cửa sổ Studio — sẽ **không** còn gây lỗi key
nữa: demo tự nhận đúng key trong `.env` để gọi. Trạng thái **"key khác"
(key-mismatch)** từ nay chỉ còn xảy ra khi bản Muse2API đang chạy là
bản ở **một thư mục khác hẳn** (không dùng chung file `.env` với bản
demo quản) — khi đó hãy tắt bản bên ngoài đó đi để demo tự quản bản của
nó, hoặc dán đúng key của bản đang chạy vào mục **⚙ Cài đặt nâng cao**
(dán key thủ công sẽ tắt chế độ key tự quản của demo).

Mục **⚙ Cài đặt nâng cao** (trong khối Muse2API ở tab 🧰 Công cụ, mặc định
thu gọn) chỉ cần khi: đổi **địa chỉ/cổng** Muse2API, dùng **key thủ công**,
hoặc chỉ định **thư mục Muse2API** ở chỗ khác. Nút **🔍 Kiểm tra kết nối**
ở đó gọi lần lượt `GET /healthz` (không cần key) và `GET /v1/models` (có
key) và báo rõ: **đã kết nối** / **không gọi được** / **key bị từ chối**
(HTTP 401) / **chưa rõ**. Địa chỉ + key lưu trong `config.local.json` trên
máy của bạn; giao diện **không bao giờ hiện lại nguyên văn key** (chỉ hiện
trạng thái + vài ký tự che).

### Đổi key Muse2API (nút 🔑 Đổi key Muse2API)

Từ bản 2026.12.10-11, việc đổi API key của Muse2API làm **ngay trong
demo** — không cần tự mở file `.env`, không cần đối chiếu key giữa hai
bên bằng tay như trước. Trong popup Chat Muse → tab **🧰 Công cụ**,
khối **🔌 Muse2API**, bấm nút **🔑 Đổi key Muse2API** và xác nhận.
Demo tự làm khép kín toàn bộ:

1. Tự sinh key mới ngẫu nhiên (dạng `m2a_…`).
2. Ghi key mới vào file `.env` của Muse2API (chỉ sửa dòng
   `MUSE2API_KEY`, giữ nguyên các dòng khác) và khớp luôn key trong
   cấu hình của demo — hai bên không bao giờ lệch nhau nữa.
3. Tự khởi động lại dịch vụ Muse2API để nó nạp key mới (chỉ khi dịch
   vụ do demo quản). Nếu dịch vụ đang chạy là bản **bạn tự mở** (demo
   không quản), demo **không** tắt tiến trình đó — dòng trạng thái sẽ
   nhắc bạn bấm "Chạy lại dịch vụ" trong cửa sổ Studio Muse2API (hoặc
   tắt hẳn Studio để demo tự quản) để nó nạp key mới từ `.env`.
4. Tự kiểm chứng bằng chính key mới (`/healthz` + `/v1/models`) rồi
   báo kết quả ngay trong khối: xong là chat dùng được luôn.

Lưu ý sau khi đổi key:

- Key cũ **hết hiệu lực ngay**. Trang quản trị Muse2API (mở bằng nút
  🌐) sẽ **cần đăng nhập lại bằng key mới 1 lần**: key mới xem ở đâu?
  Trong demo, mở **⚙ Cài đặt nâng cao** — dòng trạng thái dưới ô key
  hiện key dạng che để đối chiếu; còn để LẤY key đầy đủ thì xem dòng
  `MUSE2API_KEY=` trong file `.env` trong thư mục Muse2API, hoặc
  dùng nút hiện key ngay trong trang quản trị sau khi đăng nhập. Giao
  diện demo **không bao giờ hiện nguyên văn key** (chỉ dạng che) và
  key **không** bị ghi vào nhật ký `state/muse2api.log`.
- Job chat đang chạy dở lúc đổi key có thể lỗi 1 lượt — gửi lại là
  được.
- Nếu Muse2API **chưa cài** trên máy, nút này vẫn đổi được key phía
  demo; khi Muse2API được cài/chạy lần tới, demo tự ghi key đó vào
  `.env` của nó như thường lệ.

### Tự khớp lại key khi nối lại (từ bản 2026.12.10-13)

Sau khi demo khởi động lại (kể cả tự khởi động lại sau cập nhật), nếu
dịch vụ Muse2API vẫn đang chạy nhưng key trong cấu hình demo bị từ
chối (401 — thường vì key thủ công đã cũ), demo **tự đọc key trong
file `.env` của Muse2API và thử lại**: key `.env` dùng được thì demo
tự nhận key đó làm key chung, bạn không phải nhập lại gì cả. Chỉ khi
cả hai key đều sai demo mới báo lỗi key như trước. Key trong cấu hình
vốn đang đúng thì demo không đụng vào.

### Chia tài khoản Muse2API theo việc: Chat / Từ khóa (từ bản 2026.12.10-13)

Nếu Muse2API của bạn có **2 tài khoản Muse trở lên**, bạn có thể
ghim mỗi loại việc một tài khoản để chúng chạy **song song** không
chặn nhau: trong tab **🧰 Công cụ**, ngay dưới hàng nút của khối
Muse2API có 2 ô chọn **Chat:** và **Từ khóa:** — danh sách tài khoản
được lấy trực tiếp từ Muse2API trên máy bạn (máy có tài khoản nào
hiện tài khoản đó, không có gì cài sẵn). Để **Tự động** là Muse2API
tự chọn như trước. Việc "từ khóa" (xin từ khóa ở tab 🔑 + đào sâu)
chạy ở làn riêng song song với chat thường; hai làn ghim **cùng một**
tài khoản thì tự xếp hàng chờ nhau cho an toàn. Tài khoản đã ghim mà
bị xoá phía Muse2API thì ô chọn tự về **Tự động** kèm một dòng báo;
tài khoản đang tắt thì ô chọn báo ngắn để bạn chọn lại hoặc bật lên
trong trang quản trị Muse2API.

### Mở popup + trạng thái kết nối

- **Nút nổi `🤖 Chat Muse`** nằm cố định ở **góc dưới-phải** mọi trang của demo. Trên nút có
  **chấm trạng thái kết nối Muse2API** (xanh lá = đã kết nối, đỏ = lỗi kết nối
  rõ ràng — chưa chạy / sai key / chưa có tài khoản, xám = chưa cấu hình hoặc
  chưa rõ) và **huy hiệu số job** đang chờ/đang chạy (chỉ hiện khi > 0). Bấm nút để mở
  popup, bấm lại (hoặc nút **×**) để đóng; trạng thái mở/đóng + cỡ panel được **nhớ qua F5**.
- Panel popup rộng ~400px × cao ~600px; nút **⛶** phóng to panel (~720px × 88vh) để thao tác với
  list từ khóa / đào sâu cho thoải mái, bấm lại để thu về. Trên màn hình nhỏ (≤640px) panel chiếm
  gần toàn màn hình.
- Bên trong panel có **4 tab con** (chuyển qua lại không tải lại trang, tab đang chọn được nhớ qua F5):
  - **💬 Chat**: lịch sử chat + hàng chip câu hỏi mẫu (cuộn ngang) ngay trên ô nhập + nút Gửi.
    Khi chưa kết nối được Muse2API, đầu tab hiện **dòng cảnh báo đỏ** — prompt
    gửi lúc này **vẫn được xếp hàng đợi** (không bị nuốt mất) và sẽ tự chạy
    khi kết nối xong; lúc bấm Gửi cũng có hộp cảnh báo rõ điều này.
  - **🔑 Từ khóa**: khung **Hỏi xin từ khóa** ở trên (ô gõ nhiều dòng — Enter gửi,
    Shift+Enter xuống dòng — kèm chip mẫu tự thêm nếu có), ngay bên dưới là
    **các khối từ khóa** (khối mới nhất lên đầu, mỗi khối có nút **✕ Xóa khối**
    để dọn cho gọn) kèm chọn Luồng đích + nút Đẩy, rồi mới tới form
    **Đào sâu từ khóa**. Hỏi từ tab này (gõ tự do/Đào sâu) thì khối từ khóa hiện **ngay tại
    tab này** khi Muse trả lời xong.
    Khi có khối từ khóa mới về mà bạn đang ở tab khác, tab này hiện **huy hiệu đỏ ghi số khối mới**.
  - **⚡ Tự động** nằm ngay trong trang từng Luồng (dưới ô từ khóa), không còn ở
    popup chat: bấm **⚡ Tạo từ khóa tự động** là Muse tự tạo từ khóa Shopee SG
    (điền **chủ đề** nếu muốn, để trống thì Muse tự chọn ngành đang hot; chọn
    **số từ khóa**) rồi demo **tự nhập vào ô từ khóa của chính Luồng đó** — nối
    thêm, khử trùng, tối đa 20 từ trong ô. Khối từ khóa vẫn hiện ở tab
    🔑 Từ khóa như thường.
    Điền **Link final cần đạt** trong khối ⚡ của Luồng thì demo
    **tự lặp**: mỗi vòng xin 20 từ khóa mới → cào → lọc → check ảnh → cộng dồn
    link đạt, tới khi **đủ số link final** thì tự dừng (tối đa 10 vòng mỗi lần
    bấm, bấm **⏹ Dừng tự động** lúc nào cũng được; tắt máy mở lại vòng lặp tự
    chạy tiếp). File Excel cuối gộp toàn bộ link đạt của mọi vòng.
    **Sổ từ khóa đã dùng:** từ khóa đã cào thật được ghi sổ 30 ngày (dùng chung
    mọi Luồng) — tính năng tự động **không gọi lại** các từ trong sổ; xem danh sách + xóa sổ ở trang
    📚 Sổ từ khóa (tab ngang hàng với Kết nối API và các Luồng). Chạy tay bằng từ đã dùng vẫn được, chỉ
    có cảnh báo trong nhật ký.
    **🚫 Từ khóa cấm cào:** danh sách cụm cấm (mặc định: chất cấm, rượu bia, đồ
    có cồn + từ tiếng Anh tương đương) — từ khóa chứa cụm cấm **không được
    cào** kể cả gõ tay, và tự động tạo cũng tránh. Thêm/gỡ cụm ở trang 📚 Sổ từ khóa.
  - **🧰 Công cụ**: khối **🔌 Muse2API** — dòng trạng thái tiến trình (demo
    tự chạy ngầm + tự sinh key), nút **▶ Khởi động** / **↻ Khởi động lại**,
    nút **🌐 Mở trang quản trị Muse2API** (nơi đăng nhập tài khoản Muse
    1 lần), và mục thu gọn **⚙ Cài đặt nâng cao** (địa chỉ / API key thủ
    công / thư mục Muse2API / nút Kiểm tra kết nối); **Form trả lời mặc
    định**, quản lý **Câu hỏi mẫu của bạn** (thêm/sửa/xóa) và nút **Xóa lịch
    sử chat**.

### Cơ chế — đọc kỹ để hiểu đúng

- Demo gửi prompt tới Muse2API bằng API kiểu OpenAI:
  `POST {địa chỉ}/v1/chat/completions` với header
  `Authorization: Bearer <key m2a_...>` và lấy nội dung ở
  `choices[0].message.content` làm câu trả lời. Với job **xin từ khóa gửi từ
  tab 🔑 Từ khóa** và job **Đào sâu**, demo tự trích danh sách từ khóa từ câu
  trả lời — nhận cả danh sách đánh số `1. xxx`, gạch đầu dòng `- xxx` lẫn
  **list trơn mỗi dòng 1 từ khóa** (kể cả lẫn vài dòng giải thích ở đầu/cuối)
  — rồi hiện thành khối ở tab 🔑 Từ khóa. **Chat thường ở tab 💬 Chat không
  tạo khối từ khóa.** Nếu Muse trả lời mà không tách được từ khóa nào, dòng
  trạng thái ở tab Từ khóa báo đúng như vậy (không báo "Xong" sai) và câu trả
  lời gốc vẫn xem được ở tab Chat.
- Prompt bạn gửi được xếp vào **hàng đợi** trên server demo — server xử lý
  **lần lượt từng prompt một** (gọi Muse2API tuần tự). Job đang chạy mà
  server demo bị tắt/khởi động lại sẽ **tự quay lại hàng đợi** và được xử lý
  tiếp khi server lên — không kẹt, không mất.
- **Chat có thể chậm**: Muse2API trả lời qua phiên Muse thật của nó nên
  mỗi prompt có thể mất từ vài giây tới vài phút. Demo chờ tối đa **300 giây**
  cho mỗi prompt (đổi bằng biến môi trường `MUSE2API_TIMEOUT_MS`); quá hạn
  thì job chốt lỗi `timeout`.
- **Lịch sử chat lưu bền** trong `state/muse-bridge.json` (ghi nguyên tử như
  mọi state khác): tắt máy, mất điện, mở lại vẫn còn. Chỉ mất khi bạn bấm
  **Xóa lịch sử chat** (xóa lịch sử + các job đã xong; job đang chờ/đang chạy được giữ
  nguyên).

### Cách dùng

- Mở popup **🤖 Chat Muse** → tab **💬 Chat**. **Gõ prompt tự do** ở ô chat ở đáy
  panel (Enter để gửi, Shift+Enter xuống dòng), hoặc bấm **nút mẫu có sẵn** ở hàng
  chip ngay trên ô nhập:
  `✨ Xin 30 từ khoá Gia dụng SG` · `⚡ Xin 30 từ khoá Thiết bị điện SG` ·
  `💄 Xin 30 từ khoá Mỹ phẩm SG` · `👶 Xin 30 từ khoá Mẹ & Bé SG`
  (các nút này gửi prompt tiếng Anh dạng "Give me a numbered list of 30 …
  keywords on Shopee Singapore (English only, no explanation)").
- Khi câu trả lời của job xin từ khóa/đào sâu về và trích được từ khóa, bong
  bóng trả lời chỉ ghi tóm tắt ("Đã trích được N từ khóa"); **khối chip từ
  khóa đầy đủ** nằm ở tab **🔑 Từ khóa** của popup (tab này hiện huy hiệu đỏ nếu bạn đang ở tab khác): chọn
  **Luồng đích** rồi bấm **Đẩy thẳng sang ô từ khóa của Luồng đã chọn** — các từ
  được nối thêm vào ô từ khóa của luồng đó (mỗi từ 1 dòng), **từ đã có trong ô
  sẽ bị bỏ qua** (so khớp không phân biệt hoa thường) và màn hình báo rõ "Đã
  thêm N (bỏ qua M từ đã có)". Sau đó mở tab của luồng đó để xem lại / bấm
  **Chạy** như bình thường.

### Câu hỏi mẫu tự thêm

- Ngoài 4 nút mẫu có sẵn (cố định, không sửa/xóa được), bạn **tự thêm nút mẫu
  của riêng mình**: trong tab **🧰 Công cụ** của popup, mục **＋ Câu hỏi mẫu của
  bạn**, nhập **nhãn nút** +
  **nội dung câu hỏi đầy đủ** → bấm **＋ Thêm câu hỏi mẫu**. Nút mới hiện ngay
  cùng hàng với 4 nút có sẵn.
- Mỗi mẫu tự thêm có nút **✎** (sửa — popup tự nhảy sang tab 🧰 Công cụ và nạp
  nội dung vào form, sửa xong bấm **💾 Lưu sửa câu hỏi mẫu**) và nút **×** (xóa,
  có hỏi xác nhận).
- Mẫu tự thêm **lưu bền trong state chat** trên máy này: F5, tắt máy mở lại
  vẫn còn; chỉ mất khi bạn tự bấm × xóa.

### Form trả lời mặc định

- Mục **Form trả lời mặc định** (tab **🧰 Công cụ** của popup) có 1 ô soạn thảo + công tắc bật/tắt. Khi
  **bật**, đoạn form bạn viết (vd: *"Trả lời dạng danh sách đánh số, tiếng
  Anh, không giải thích thêm."*) được **tự động nối vào cuối MỌI prompt gửi
  đi** — cả prompt gõ tay lẫn prompt từ nút mẫu (có sẵn và tự thêm).
- **Lịch sử chat chỉ hiển thị prompt gốc** của bạn cho gọn; Muse vẫn nhận
  đầy đủ cả phần form nối thêm. Tắt công tắc là prompt gửi đi nguyên gốc trở
  lại. Form + trạng thái bật/tắt cũng **lưu bền** như câu hỏi mẫu.

### Đào sâu từ khóa

Form **🔍 Đào sâu từ khóa** nằm ở đầu tab **🔑 Từ khóa** trong popup: nhập
**từ khóa gốc** (vd `steam mop`; **nhiều từ thì mỗi dòng 1 từ**, tối đa 20 từ
mỗi lần bấm) + **số lượng mong muốn cho mỗi từ gốc** (mặc định 30) →
bấm **🔍 Đào sâu**. Demo đào sâu **từng từ gốc một**, mỗi từ ra **1 khối riêng**;
1 từ lỗi/không ra khối không làm hỏng các từ còn lại.

- Demo gửi cho Muse một prompt cố định yêu cầu mở rộng từ khóa gốc thành
  các từ khóa **liên quan / long-tail** mà người mua thật hay tìm, **xếp theo
  nhóm chủ đề / ý định tìm kiếm** (mỗi nhóm có tiêu đề riêng và danh sách đánh
  số bên dưới). Job đào sâu đi **chung hàng đợi** với chat thường; nếu Form
  trả lời mặc định đang bật thì form vẫn được nối vào cuối prompt như mọi
  prompt khác.
- Kết quả hiện ở tab **🔑 Từ khóa** (bong bóng trong tab 💬 Chat chỉ ghi tóm
  tắt; tab Từ khóa hiện huy hiệu đỏ khi có kết quả mới) **theo từng nhóm**: tiêu đề nhóm + số từ,
  mỗi từ khóa là 1 chip có ô tick — **mặc định chọn tất cả** khi kết quả mới
  về. Có nút **Chọn nhóm / Bỏ chọn nhóm** cho từng nhóm, và tổng số từ đã
  chọn cập nhật trực tiếp. Chọn **Luồng đích** rồi bấm **Đẩy X từ khóa đã
  chọn sang ô từ khóa của Luồng đã chọn** — cơ chế khử trùng giống nút Đẩy của
  khối từ khóa phẳng (báo rõ đã thêm N / bỏ qua M từ đã có).
- Kết quả đào sâu được **lưu bền** cùng lịch sử chat — tắt máy mở lại vẫn
  xem và đẩy tiếp được.
- ⚠ **Lưu ý quan trọng**: list đào sâu là do **Muse nghĩ ra theo hiểu
  biết của nó**, **KHÔNG phải dữ liệu lượt tìm kiếm thật của Shopee** — không
  có con số nào đảm bảo các từ đó đang được tìm nhiều, và từ nào cào ra sản
  phẩm / có hoa hồng hay không thì **phải cào thử mới biết**. Hãy coi đây là
  nguồn gợi ý từ khóa để thử nghiệm, giống như brainstorm cùng trợ lý.

### Lỗi Muse2API — đọc sao cho đúng

Khi Muse2API có vấn đề, job chat chốt **lỗi có phân loại** và bong bóng lỗi
trong khung chat ghi rõ **lỗi gì + nên làm gì**:

| Loại lỗi | Nghĩa | Bạn nên làm |
|---|---|---|
| `unreachable` | Không gọi được Muse2API (chưa chạy / sai địa chỉ / sai cổng) | Xem dòng trạng thái ở tab 🧰 Công cụ: chưa có Muse2API thì demo tự tải & cài (thất bại thì bấm **↻ Tải lại Muse2API**); đang dừng thì bấm **▶ Khởi động Muse2API** |
| `badkey` | Muse2API từ chối API key (HTTP 401) | Từ bản 2026.12.10-9 demo đã tự đồng bộ key qua file `.env` của Muse2API nên lỗi này hiếm gặp; thường là đang có Muse2API chạy từ MỘT THƯ MỤC KHÁC với key khác — tắt bản đó để demo tự quản; nếu bạn dùng key thủ công, kiểm tra lại key ở ⚙ Cài đặt nâng cao (tab 🧰 Công cụ) |
| `noaccount` | Muse2API chưa có tài khoản Muse khả dụng (nó báo "没有可用账号") | Bấm nút **🌐 Mở trang quản trị Muse2API** (tab 🧰 Công cụ, hoặc link ngay trong bong bóng lỗi) và **đăng nhập / import cookie tài khoản Muse** 1 lần |
| `timeout` | Quá 300 giây Muse2API chưa trả lời xong | Muse2API có thể đang bận — thử gửi lại sau; cần thì tăng `MUSE2API_TIMEOUT_MS` |
| `unknown` | Lỗi khác — bong bóng lỗi hiện **nguyên thông điệp + mã HTTP** của Muse2API | Đọc nguyên thông điệp đó; kiểm tra Muse2API còn chạy khỏe không rồi gửi lại |

Sau khi xử lý xong nguyên nhân, chỉ cần **gửi lại prompt** — các job lỗi
không tự chạy lại, và các job đang chờ khác trong hàng đợi vẫn được xử lý tiếp.

## Cách đọc thẻ công đoạn (Cào / Lọc / Check ảnh / Hoàn tất)

Mỗi thẻ chỉ hiện **tóm tắt ngắn gọn**: badge trạng thái + vài dòng số liệu chính
(vd thẻ Cào: số từ khóa · tổng SP sau gộp + khử trùng · số SP thô API trả ·
số luồng cào đã dùng · số trang đã cào · trường chuẩn đủ hay thiếu). Ghi chú chung của cả lượt
(vd "Cào qua API đối tác — lần lượt từng từ khóa") chỉ hiện **đúng
1 lần** trong thẻ. Chi tiết dài nằm trong mục **"Xem chi tiết"** ở cuối mỗi thẻ
(mặc định đóng, bấm vào để mở): danh sách từ khóa dạng nhãn (chip), các trường
API có trả, ngưỡng lọc đã dùng... Phễu lọc hiện **1 dòng mũi tên**:
`Vào → Đã bán → Hoa hồng → Loại SP`; SP thiếu trường (nếu có) hiện thành **1 dòng
cảnh báo màu cam** riêng. **Nhật ký chạy** mặc định chỉ hiện **5 dòng gần nhất** —
bấm nút **"Xem tất cả nhật ký"** ở cuối khung nhật ký để mở toàn bộ.

### Riêng thẻ Cào — cào lần lượt từng từ khóa + dòng tiến độ

Khâu cào gọi API **lần lượt từng từ khóa một** (mỗi từ khóa 1 lượt gọi riêng),
KHÔNG gọi gộp 1 lượt cho mọi từ khóa nữa. Lợi ích:

- **Thấy tiến độ thật khi đang cào**: thẻ Cào hiện đúng **1 dòng tiến độ + 1 thanh
  bar mỏng**, vd: `Đang cào từ khóa 3/9 · Đã lấy: 464 SP · Trang đã cào: 12 ·
  Thời gian: 00:42` — số tự cập nhật theo giao diện (làm mới mỗi 1,5 giây).
  Trong "Xem chi tiết", từ khóa nào cào xong có dấu **✓** kèm số SP và số trang
  của từ khóa đó.
- **Xong từ khóa nào là lưu đĩa ngay từ khóa đó**: lỗi (vd cookie hết hạn) hoặc
  tắt máy/mất điện ở từ khóa thứ k thì dữ kiện của các từ khóa trước **còn
  nguyên**; bấm **Chạy tiếp** là cào tiếp **từ đúng từ khóa thứ k**, KHÔNG cào
  lại các từ khóa đã xong. Thông báo lỗi cũng ghi rõ lỗi xảy ra ở từ khóa nào.
- Nhật ký ghi 1 dòng cho mỗi từ khóa cào xong: `Từ khóa "x": +N SP (M trang)`.

Khi cào xong hết, thẻ Cào trở về dạng tóm tắt như các thẻ khác (có thêm
**Trang đã cào** trong dòng số liệu).

### Riêng thẻ Hoàn tất — khoảng thời gian của phiên

Khi phiên chạy xong, thẻ Hoàn tất hiện **khoảng thời gian của phiên** trên
1 dòng, vd: `Bắt đầu: 09:12:03 → Hoàn tất: 09:17:54 · Tổng thời gian: 5 phút
51 giây`. Quy tắc:

- **Bắt đầu** là lúc bấm **Chạy** tạo phiên mới. Mốc này **giữ nguyên** qua
  Dừng / Chạy tiếp và qua tắt máy, mất điện, mở lại chương trình — chạy tiếp
  sau lỗi vẫn tính tổng thời gian từ mốc bắt đầu gốc. Chỉ khi bấm **Làm mới
  (xóa phiên)** rồi chạy phiên mới thì mốc bắt đầu mới được đặt lại.
- Cùng ngày thì chỉ hiện giờ; phiên kéo qua ngày thì cả hai đầu kèm ngày
  ngắn (vd `9/12 23:58:01 → 10/12 00:03:12`).
- Tổng thời gian viết dễ đọc: dưới 60 giây hiện "X giây", dưới 60 phút hiện
  "X phút Y giây", từ 1 giờ hiện "X giờ Y phút". Nhật ký chạy cũng ghi 1 dòng
  `Hoàn tất — tổng thời gian …` khi phiên hoàn tất.
- Phiên chưa hoàn tất thì thẻ Hoàn tất vẫn ở trạng thái chờ, không hiện
  khoảng thời gian. Phiên cũ từ bản trước (chưa có mốc bắt đầu) chỉ hiện giờ
  hoàn tất như trước đây.

## Chạy lại từng bước (Cào lại / Lọc lại / Check tiếp)

Mỗi thẻ công đoạn có **nút chạy lại của riêng bước đó** (và thẻ của bước đang
chạy có thêm nút **⏹ Dừng** nhỏ — cùng hành động dừng toàn phiên như nút Dừng
chính). Chạy lại bước nào thì bước đó dùng **giá trị hiện tại đang hiện trong
các ô nhập** phía trên, không dùng giá trị cũ của lần chạy trước:

- **↻ Cào lại** (thẻ Cào): cào lại từ đầu bằng từ khóa / cookie / số trang cào
  hiện tại. Dữ liệu cào mới **thay** dữ liệu cào cũ; các bước sau (Lọc, Check)
  quay về trạng thái chờ. Kết quả check ảnh cũ **vẫn được giữ theo link** để
  tái dùng sau khi lọc lại — sản phẩm còn xuất hiện sau lọc sẽ không phải
  check lại.
- **↻ Lọc lại** (thẻ Lọc): lọc lại từ **dữ liệu cào đã lưu** — **KHÔNG gọi
  API cào, không tốn lượt cào** — bằng ngưỡng hiện tại trong 3 ô (đã bán tối
  thiểu, hoa hồng tối thiểu, loại sản phẩm). Tập sản phẩm qua lọc được thay
  bằng tập mới:
  - Link **vẫn còn** trong tập mới: giữ nguyên kết quả check ảnh, không check lại.
  - Link **mới vào** tập: ở trạng thái chưa check (thẻ Check ảnh hiện "Đã check
    x/tổng mới" và số link còn thiếu).
  - Link **bị loại ra**: không tính vào số đã check và không vào file cuối nữa.
  - Nếu tập mới tình cờ đã có đủ kết quả check cho mọi link, phiên **Hoàn tất
    ngay** mà không cần check thêm link nào.
- **↻ Check tiếp** (thẻ Check ảnh): chỉ check các link trong tập đã lọc
  **chưa có kết quả** (link từng check lỗi cũng không thử lại). Riêng trong
  một lượt check vừa chạy, link **Không đạt** được tự check lại tối đa
  **5 lần/link** nếu còn từ **10 link không đạt** trở lên; dưới 10 thì chốt
  luôn. Bấm Check tiếp khi không còn link chưa check sẽ không check lại gì.
- **Thẻ Hoàn tất** chứa chính nút **⬇ Tải file Excel cuối (6 cột)** — nút tải
  duy nhất của luồng; bật khi tập hiện tại có sản phẩm ĐẠT check ảnh. Mỗi lần
  luồng vừa Hoàn tất, file cuối **tự tải về máy** luôn (trang demo phải đang
  mở; chạy vòng lặp ⚡ nhiều vòng thì chỉ tải một file tổng hợp khi vòng lặp
  xong hẳn; mở lại trang với phiên đã xong từ trước thì không tự tải lại,
  bấm nút tải như thường).

Sau khi chạy lại một bước, các bước phía sau tự chuyển về trạng thái đúng
thực tế (vd lọc lại xong mà tập mới chưa check đủ: thẻ Check ảnh hiện "Đã
dừng / Chờ" kèm số link còn thiếu, thẻ Hoàn tất về "Chờ"). Lúc đó bấm
**↻ Check tiếp** trong thẻ Check ảnh hoặc nút **Chạy tiếp** chính đều
đi tiếp được từ đúng điểm đó. Trong lúc luồng đang chạy (bất kỳ bước nào),
mọi nút chạy lại đều bị khóa; muốn dừng thì bấm **⏹ Dừng** ngay trong thẻ
của bước đang chạy hoặc nút Dừng chính — dữ liệu của bước đang chạy dở vẫn
được lưu như cơ chế dừng thường.

**Ví dụ đúng tình huống thường gặp:** chạy xong hết nhưng check ảnh ra ít
sản phẩm quá vì đã lọc quá tay ở tầng Loại sản phẩm → sửa ô **Loại sản phẩm**
từ `Nội địa` thành `Cả hai` → bấm **↻ Lọc lại** (tập lọc nở ra, không tốn
lượt cào, các link cũ giữ nguyên kết quả check) → bấm **↻ Check tiếp**
để check bổ sung đúng các link mới vào tập → tải file cuối trong thẻ Hoàn tất.

## Thông báo lỗi — đọc sao cho đúng

Lỗi luôn hiện **đủ 3 ý: lỗi gì — ở luồng/khâu nào — cần làm gì tiếp theo**, đồng thời hiện ở
4 nơi: **banner trong trang của luồng bị lỗi**, **dấu ⚠ trên tab của luồng đó** (thấy được
ngay cả khi đang xem tab khác), **dòng tóm tắt ở khu vực dính đầu trang** (bấm vào là nhảy
sang trang của luồng), và **nhật ký chạy** (kèm giờ).

| Loại lỗi | Khi nào | Cần làm gì |
|---|---|---|
| **Cookie hết hạn / không hợp lệ** | API báo lỗi cookie/login, hoặc API nạp được 0 cookie (`cookies_loaded = 0`), hoặc bị chặn (`blocked_attempts > 0`) mà ra 0 sản phẩm | Đăng nhập lại Shopee trên trình duyệt, lấy cookie mới dán vào **đúng luồng đó**, bấm **Chạy tiếp**. Chỉ luồng đó dừng ở khâu cào — luồng khác chạy bình thường |
| **API key không hợp lệ / hết hạn** | API trả HTTP 401/403, hoặc kiểm tra key báo hết hạn | Hiện **banner đỏ ở khu vực dính đầu trang — thấy được từ mọi tab** (vì key dùng chung). Kiểm tra/đổi key ở tab Kết nối API, bấm Lưu rồi Chạy tiếp |
| **Hết hạn mức** | API báo lỗi quota/hạn mức | Đợi qua ngày mới hoặc nâng gói, rồi Chạy tiếp |
| **API đối tác không phản hồi** | Mất mạng, máy chủ của họ lỗi, hoặc quá thời gian chờ (timeout) | Chờ ít phút rồi bấm **Chạy tiếp** |
| **Lỗi check ảnh** | API ảnh không phản hồi ổn định | Kết quả đã check **được giữ nguyên** — bấm **Chạy tiếp** để check tiếp phần còn lại, không check lại link đã xong |
| **Lỗi khác** | Không thuộc các loại trên | Màn hình hiện **nguyên thông điệp lỗi gốc của API + HTTP status**, không báo chung chung — gửi lại thông điệp đó (và file `state/last-api-raw-<id luồng>.json` nếu là lỗi khâu cào) để đối chiếu |

Khi bạn xử lý xong nguyên nhân (vd dán cookie mới) và **Chạy tiếp thành công**, banner lỗi
**tự biến mất**.

## Độ bền dữ liệu — tắt máy, mất điện cũng không mất

- **Mọi dữ liệu được lưu xuống đĩa NGAY khi thay đổi** (không chờ hết công đoạn): thông số đã
  nhập, tiến độ từng công đoạn, kết quả cào/lọc, kết quả check ảnh **từng link**, nhật ký —
  mỗi luồng một file riêng `state/thread-<id luồng>.json`.
- Cơ chế ghi **nguyên tử** (ghi file tạm rồi đổi tên đè): đang ghi mà mất điện cũng **không hỏng
  file**. Config (`config.local.json`) cũng ghi cùng cơ chế này.
- **Tắt server, tắt máy, mất điện đột ngột → mở lại là dữ liệu còn nguyên**: các luồng hiện đúng
  trạng thái dở dang, bấm **Chạy tiếp** là đi tiếp ngay. **F5 tải lại trang, đóng trình duyệt
  cũng không mất gì** — giao diện tự đọc lại state từ server và dựng lại đầy đủ (các tab luồng,
  thông số, tiến độ, kết quả, nút tải file vẫn dùng được với dữ liệu cũ), và **quay lại đúng
  tab bạn đang xem trước khi F5**.
- Dữ liệu **chỉ mất khi bạn chủ động xóa**: nút **Làm mới (xóa phiên)** trong trang từng luồng
  (chỉ xóa riêng luồng đó), nút **× Xóa luồng** (xóa cả luồng lẫn phiên của nó) hoặc nút
  **Xóa phiên tất cả luồng** ở tab Kết nối API — tất cả đều **hỏi xác nhận trước khi xóa thật**.
  Xóa phiên **không** xóa key/cookie đã lưu.

## Ánh xạ dữ liệu: API đối tác → 5 trường lọc

Format response thật của API **đã được kiểm chứng** bằng file response thật (219 SP, từ khóa
"bag") và ánh xạ như sau:

| Trường lọc | Lấy từ API | Ghi chú |
|---|---|---|
| `name` | `name` | Tên sản phẩm, lấy thẳng |
| `url` | `product_link` | Link sản phẩm Shopee |
| `historical_sold` | `sold` | API gọi là `sold` — đây là số bán **lũy kế** (số lớn bị làm tròn). KHÔNG dùng `monthly_sold` (đó là số bán theo tháng) |
| `product_type` | suy từ `shop_location` | `SG` → **Nội địa**; tên nước khác (Malaysia, Indonesia, Mainland China, Thailand, Vietnam, Philippines...) → **Ngoài nước (CB)** |
| `commission_amount` | tính: `price` × `commission.seller_commission_rate` / 100 | **Hoa hồng thực nhận** (SGD), làm tròn 2 số lẻ — chỉ tính phần % của shop trả. `price` của API đã là SGD thật |

- `commission_amount` chỉ tính theo `seller_commission_rate` — phần % hoa hồng **của shop**.
  % hoa hồng **tổng** (`commission_rate`) và phần của sàn (`shopee_commission_rate`) **không**
  dùng để tính số tiền lọc nữa.
- Sản phẩm **không có hoa hồng** (API trả `has_commission: false` / `checked: false` / thiếu
  object `commission`) → `commission_amount = 0` và ghi chú **"không có hoa hồng"** trong bảng
  kết quả của luồng. Đây là số 0 đúng nghĩa, không phải dữ liệu thiếu.
- Link affiliate rút gọn của từng SP (`commission.offer_link`, dạng `s.shopee.sg/...`) được
  lưu kèm trong dữ liệu phiên chạy (`offer_link`) để dùng sau này.

## Cách dùng chung

- **Từ khóa:** mỗi dòng 1 từ khóa, tối đa 20 từ khóa/lượt — hệ thống gộp kết quả và khử trùng theo link sản phẩm. Cạnh nhãn ô từ khóa của mỗi luồng có **số đếm X/20** cập nhật trực tiếp và nút **✕ Xóa hết** để dọn ô.
- **Ngưỡng lọc** (trong trang từng luồng), cả 3 điều kiện phải thỏa cùng lúc (logic AND), theo đúng thứ tự:
  1. `historical_sold` ≥ mức đã bán tối thiểu
  2. `commission_amount` ≥ mức hoa hồng tối thiểu (SGD) — tự tính = giá × % hoa hồng của shop (`seller_commission_rate`) / 100, tức hoa hồng thực nhận (xem bảng ánh xạ ở trên)
  3. `product_type`: Nội địa / Ngoài nước (CB) / Cả hai

  Màn hình hiện số đếm sau từng tầng lọc (phễu), và đếm riêng số SP bị loại vì thiếu dữ liệu.
- **Check ảnh (chạy thật, không cần cookie):** sản phẩm **Đạt (mức C)** khi có **ít nhất 1 ảnh VÀ có mô tả sản phẩm**. Số luồng check song song **chọn được từ 1–50** trong trang từng luồng (mặc định 5) — tăng luồng thì check nhanh hơn nhưng mức cao phụ thuộc giới hạn của API check ảnh, đặt quá cao có thể bị API chặn/lỗi; khi đó demo báo lỗi và bấm **Chạy tiếp** (nên hạ mức song song xuống) là check tiếp được các link chưa xong. Sản phẩm không đạt vẫn hiển thị trong bảng kết quả của luồng, ghi rõ lý do ở cột `ghi_chu`.
- **Nút tải file trong trang mỗi luồng (chỉ còn 1 nút):**
- **Caption sau check ảnh:** sản phẩm Đạt được Muse viết lại title (bỏ hashtag cũ + câu hook, gắn đúng 4 hashtag `#ShopeeSG #AI #<Category> #Shopping`, tổng không quá 150 ký tự) — caption này thay cột `title` trong file cuối và hiện luôn trong bảng kết quả. Phiên cũ chưa có caption (hoặc Muse lỗi lần trước): bấm **↻ Lọc lại** hoặc **↻ Check tiếp** để tạo caption, không cào/check lại.
  - **⬇ Tải file Excel cuối** (file `shopee-file-cuoi-<id luồng>.xlsx`) — xuất **sau check ảnh**, **chỉ gồm sản phẩm ĐẠT mức C của luồng đó**. Đúng **6 cột** theo format của tool Check Ảnh cũ: `shopee_url, item_id, shop_id, title, images, description` — trong đó `images` chỉ chứa **URL ảnh đầu tiên**, `item_id`/`shop_id` là số tách ra từ link sản phẩm.
  - Dữ liệu đã lọc **5 cột** (`name, url, historical_sold, product_type, commission_amount`) **không còn nút tải riêng** — xem trực tiếp trong bảng kết quả trên trang của luồng.

## Dừng và chạy tiếp (không chạy lại từ đầu)

- Tiến độ của từng luồng được **lưu tự động xuống đĩa** sau từng công đoạn và **sau từng link check ảnh**.
- Lỗi ở công đoạn nào, luồng đó **dừng đúng ở đó** và báo lỗi rõ (xem mục Thông báo lỗi).
  Tiến độ đã chạy không mất. **Các luồng khác vẫn chạy bình thường.**
- Bấm **Dừng** bất cứ lúc nào, hoặc tắt hẳn server/máy — mở lại vẫn thấy phiên cũ của mọi luồng.
- Bấm **Chạy tiếp** trong trang của luồng để đi tiếp từ đúng điểm đã dừng: link đã check ảnh xong sẽ **không bị check lại**.

## Nâng cao

- **Đổi địa chỉ API đối tác:** đặt biến môi trường `PARTNER_API_BASE` trước khi chạy
  (vd `PARTNER_API_BASE=http://localhost:9000 node server.js`) để trỏ demo sang máy chủ API
  khác/máy chủ test; không đặt thì dùng mặc định `https://viet69.phmax.vn`.
- **Đổi địa chỉ GitHub API (cho tự cập nhật):** biến môi trường `GITHUB_API_BASE`
  (mặc định `https://api.github.com`); timeout gọi GitHub: `GITHUB_TIMEOUT_MS` (mặc định 60000 ms).
- **Timeout chat Muse2API:** biến môi trường `MUSE2API_TIMEOUT_MS` (mặc định 300000 ms = 300 giây)
  — thời gian demo chờ tối đa cho mỗi prompt chat qua Muse2API. Địa chỉ + API key + thư mục của
  Muse2API thì đặt trong popup Chat Muse (tab 🧰 Công cụ → ⚙ Cài đặt nâng cao), không qua biến
  môi trường; mặc định demo tự tải (lần đầu), tự chạy Muse2API ngầm và tự sinh key nên không cần đặt gì.
- **Đổi nguồn tải Muse2API:** biến môi trường `MUSE2API_DOWNLOAD_URL` (mặc định là URL bản
  portable v1.6.8 chính thức trên GitHub Releases của dự án Muse2API) — chỉ đổi khi được hướng
  dẫn dùng nguồn tải khác/máy chủ test.

## Cập nhật tự động qua GitHub

Khối **"🔄 Cập nhật tự động qua GitHub"** nằm trong tab **Kết nối API**, ngay dưới khối nhập key.
Phiên bản hiện tại của bản demo đang chạy được ghi trong file `VERSION` ở thư mục gốc và hiện ngay đầu khối này.

### Thiết lập (làm 1 lần)

1. **Repo GitHub: KHÔNG cần nhập.** Repo của dự án (`namheheh/shopee-pipeline-tool`) đã được **cài sẵn**
   phía server trong demo, và nút **Kiểm tra cập nhật** bấm là chạy ngay. Từ bản 2026.12.10-3, 2 ô nhập
   **Repo GitHub** và **GitHub Token** được gom vào mục thu gọn **⚙ Cài đặt nâng cao** ở cuối khối Cập
   nhật (mặc định đóng) cho gọn — giá trị đã lưu vẫn được tôn trọng như trước. Chỉ khi được hướng dẫn
   dùng repo khác (ví dụ bản fork cho dev) mới cần mở mục đó ra sửa ô Repo (chấp nhận dạng
   `owner/tên-repo` hoặc dán cả URL `https://github.com/owner/tên-repo`).
2. Repo của dự án đang để **Public** nên **không cần token**. Chỉ khi dùng repo **Private** mới cần
   nhập **GitHub Token** (trong mục ⚙ Cài đặt nâng cao) có quyền **đọc nội dung repo** (fine-grained token:
   quyền *Contents: Read-only* trên đúng repo đó; hoặc classic token có scope `repo`). Repo **Public** thì không cần token.
   Token được lưu trong `config.local.json` trên máy này giống API key đối tác — giao diện **không bao giờ hiện lại
   nguyên văn token** (chỉ hiện trạng thái đã lưu + vài ký tự che), và token không được gửi đi đâu ngoài GitHub.
   Muốn xóa token đã lưu: hiện tại hãy sửa trực tiếp file `config.local.json` (xóa giá trị `githubToken`).
3. Công tắc **"Tự kiểm tra cập nhật khi mở web"** (mặc định bật): mỗi lần mở trang, demo tự hỏi GitHub
   xem có bản mới không; có thì nút **⬇ Cập nhật ngay** tự hiện ra trong khối này.

### Cách hoạt động

- **Kiểm tra cập nhật:** demo đọc *Release mới nhất* của repo. Số phiên bản lấy từ **tag** của release
  (vd `2026.12.10-2`) và so với file `VERSION` hiện tại — mới hơn thì báo "Có bản mới" kèm ghi chú phát hành.
  Repo chưa có release nào thì báo rõ "chưa có bản phát hành nào" (bản mới phải được đăng dạng Release,
  đính kèm asset tên `shopee-pipeline-demo.zip`; nếu release không có asset đó, demo dùng tạm zipball mã nguồn của tag).
- **Cập nhật ngay:** chỉ chạy khi **không có luồng nào đang chạy** (đang chạy thì bị từ chối — hãy Dừng/đợi xong trước).
  Trình tự: tải gói zip của release → giải nén bằng bộ giải nén tích sẵn trong demo (không cần máy có unzip) →
  **sao lưu toàn bộ code hiện tại** vào `backup/<phiên bản cũ>-<thời gian>` → thay **chỉ các file code**
  (`server.js`, `public/`, `xlsx-mini.js`, `HUONG-DAN.md`, `start.bat`, `VERSION`) →
  tự kiểm tra cú pháp `server.js` mới → đạt thì **server tự khởi động lại** và trang web tự nạp lại
  (từ bản 2026.12.10-7 — xem mục "Giới hạn hiện tại" bên dưới).
- **Những thứ KHÔNG BAO GIỜ bị đụng vào khi cập nhật:** `config.local.json` (key, cookie, token, cài đặt)
  và toàn bộ thư mục `state/` (phiên chạy, dữ liệu đã cào/check của mọi luồng) — kể cả khi gói mới có chứa
  các file đó, demo cũng bỏ qua.

### Sao lưu & khôi phục

- Mỗi lần cập nhật, code cũ được sao lưu vào thư mục `backup/` — giữ tối đa **3 bản gần nhất**, bản cũ hơn tự bị xóa.
- Nếu `server.js` của bản mới **lỗi cú pháp**, demo **tự khôi phục ngay từ bản sao lưu vừa tạo** và báo lỗi rõ ràng —
  bạn không cần làm gì thêm.
- Muốn quay về bản cũ thủ công: tắt server, chép các file code từ thư mục `backup/<bản muốn về>/` đè trở lại
  thư mục demo, rồi mở lại server.

### Giới hạn hiện tại (đọc kỹ)

- **Từ bản 2026.12.10-7: cập nhật xong server TỰ KHỞI ĐỘNG LẠI** — bấm **⬇ Cập nhật ngay** là xong:
  server tự tắt tiến trình cũ, mở tiến trình mới chạy code mới (dùng chung cửa sổ console của
  `start.bat`, không mở thêm cửa sổ đen), và **trang web tự nạp lại** khi server mới lên. Bạn không
  phải tắt console/mở lại `start.bat` bằng tay nữa. Mở lại `start.bat` thủ công chỉ còn là **phương
  án dự phòng** khi tự khởi động lại thất bại (trang web chờ quá ~30 giây không thấy server mới sẽ
  hiện hướng dẫn này). Cập nhật THẤT BẠI (vd bản mới lỗi cú pháp, đã tự khôi phục về bản cũ) thì
  server **không** tự khởi động lại — bản cũ cứ chạy tiếp như trước.
- Lỗi thường gặp: *"Không thấy repo hoặc token sai/thiếu quyền"* — repo Private mà thiếu/sai token cũng cho
  đúng thông báo này (GitHub cố tình trả 404 để giấu repo Private); *"repo chưa có bản phát hành nào"* —
  repo có code nhưng chưa ai đăng Release.

## Chưa có / lưu ý

- Format response của API `search-products` **đã kiểm chứng** bằng file response thật (219 SP)
  và mapping đã viết theo đúng format đó (bảng ánh xạ ở trên). Nếu sau này API đổi format,
  hệ thống vẫn lưu response gốc vào `state/last-api-raw-<id luồng>.json` và báo rõ trường nào thiếu.
- Chưa có đăng nhập team / phân quyền — mỗi người chạy một bản trên máy của mình, với key/cookie của chính mình.
- Chưa có bước tạo hình ảnh từ link sản phẩm đạt chuẩn (bước cuối của quy trình lớn — phân tích riêng).

## Cấu trúc thư mục

```
shopee-pipeline-demo/
  server.js                          <- server + toàn bộ logic dây chuyền đa luồng + chat Muse qua Muse2API
  VERSION                            <- số phiên bản của bản demo này (dùng cho tự cập nhật qua GitHub)
  public/index.html                  <- giao diện dạng tab (mỗi luồng 1 trang riêng + tab Kết nối API) + popup mini chat Muse nổi góc dưới-phải
  xlsx-mini.js                       <- bộ xuất file .xlsx (mượn từ tool Check Ảnh)
  state/thread-<id luồng>.json       <- tiến độ của TỪNG luồng (tự sinh khi chạy, 1 file/luồng)
  state/last-api-raw-<id luồng>.json <- response gốc các lượt cào của từng luồng, mỗi từ khóa 1 mục (tự sinh, không chứa key/cookie)
  state/muse-bridge.json            <- hàng đợi job + lịch sử chat Muse + câu hỏi mẫu tự thêm + form trả lời mặc định (tự sinh khi dùng popup Chat Muse; giữ tên file cũ để không mất lịch sử)
  state/muse2api.log                 <- nhật ký khởi động/vận hành của tiến trình Muse2API do demo tự spawn chạy ngầm (tự sinh, KHÔNG chứa key)
  muse2api/                          <- Muse2API do DEMO TỰ TẢI & TỰ CÀI vào đây từ bản 2026.12.10-7 (bản portable chính thức; hoặc bạn tự đặt sẵn 1 bản vào đây / ngang cấp với thư mục demo thì demo dùng luôn, không tải thêm); KHÔNG có sẵn trong file zip demo
  state/downloads/                   <- nơi demo tải dở gói Muse2API khi tự cài (tự sinh, tự dọn sạch mỗi lần server khởi động; không chứa key)
  config.local.json                  <- apiKey + mảng threads (cookie/maxProducts từng luồng) + cài đặt cập nhật GitHub (repo/token) + cấu hình Muse2API (địa chỉ + key m2a_ do demo TỰ SINH/tự quản, hoặc key thủ công của bạn) (tự sinh khi chạy — KHÔNG có trong file zip, đừng chia sẻ)
  backup/                            <- bản sao lưu code cũ sau mỗi lần tự cập nhật (tự sinh, giữ tối đa 3 bản)
  HUONG-DAN.md                       <- file này
  start.bat                          <- nhấp đúp để chạy trên Windows
```
