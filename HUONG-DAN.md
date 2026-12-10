# Shopee Pipeline Demo — Hướng dẫn

Web demo cho quy trình Shopee affiliate, mô hình **ĐA LUỒNG**: mỗi **Luồng** là 1 phiên chạy
độc lập — **nhập từ khóa → cào THẬT qua API đối tác → lọc 3 tầng → check ảnh → tải file Excel**.
Chạy hoàn toàn bằng Node.js thuần, **không cần cài thêm thư viện nào**.

## Bố cục giao diện — mỗi luồng 1 trang (tab) riêng

Đầu trang là **thanh tab**: `[🔑 Kết nối API] [🤖 Chat Bot Muse] [Luồng 1] [Luồng 2] … [＋ Thêm luồng]`.

- Tab **Kết nối API**: phần **dùng chung** — API key (nhập **1 lần**, dùng chung cho mọi luồng),
  nút Kiểm tra key, nút Lưu cấu hình và nút Xóa phiên tất cả luồng.
- Tab **🤖 Chat Bot Muse**: khung chat lái phiên Muse.ai đã đăng nhập của bạn (qua extension
  cầu nối đi kèm) để xin từ khoá theo ngành / đào sâu từ khóa rồi đẩy sang ô từ khóa của luồng —
  xem mục riêng "Chat Bot Muse AI (lái phiên muse.ai)" bên dưới.
- Mỗi tab **Luồng N** mở ra **trang riêng của luồng đó**, chứa **toàn bộ thông số riêng**:
  cookie Shopee (+ proxy), maxProducts, từ khóa, ngưỡng lọc (đã bán tối thiểu, hoa hồng tối thiểu,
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
   đối tác bằng cookie của luồng đó (1 lượt cào nhỏ, maxProducts=150) và báo ngay:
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

### Lượt chạy đầu tiên — để maxProducts = 150

- Lượt đầu hãy chọn **maxProducts = 150** (mức mặc định trong trang luồng) và 1 từ khóa cho nhanh.
  Ổn rồi mới tăng lên (300 / 600 / 1200 / max).
- Response gốc của các lượt cào của từng luồng (mỗi từ khóa 1 response, tích lũy
  trong cùng 1 file) được lưu nguyên văn ở
  **`state/last-api-raw-<id luồng>.json`** (chỉ chứa dữ liệu API trả về — **không chứa key,
  không chứa cookie**). Nếu API đổi format, gửi lại file này để đối chiếu. Sản phẩm thiếu
  trường nào thì **không qua được tầng lọc của trường đó** — hệ thống báo rõ chứ không tự
  điền số 0 (trừ trường hợp "không có hoa hồng" — xem bảng dưới).

## Từ khóa đang hot trên Shopee (nút 🔥 trong mỗi luồng)

Trong trang của mỗi luồng, ngay dưới ô nhập từ khóa có nút **🔥 Từ khóa đang hot**:

- Bấm nút → demo gọi thẳng tới Shopee lấy danh sách từ khóa đang hot **toàn sàn
  Shopee SG** (đúng danh sách Shopee hiển thị dưới ô tìm kiếm trang chủ), rồi hiện
  một panel ngay dưới ô từ khóa: mỗi từ khóa là 1 chip có số thứ hạng và ô tick chọn.
- **9 từ đầu được chọn sẵn** (đúng 9 từ Shopee show dưới ô tìm kiếm). Bấm
  **Chọn tất cả** / **Bỏ chọn** để thay đổi, rồi bấm **Thêm X từ khóa đã chọn vào ô
  từ khóa** — các từ mới được nối thêm vào ô từ khóa (mỗi từ 1 dòng); từ nào đã có
  trong ô (so khớp **không phân biệt hoa thường**) sẽ bị bỏ qua, và panel báo rõ
  "Đã thêm N từ khóa (bỏ qua M từ đã có)".
- Danh sách đã lấy được **lưu vào state của luồng** — F5, tắt máy mở lại vẫn còn;
  bấm nút 🔥 là xem lại danh sách đã lưu, muốn danh sách mới hơn thì bấm
  **↻ Lấy lại** trong panel.
- Nếu luồng đã lưu cookie Shopee, demo gửi kèm cookie đó khi gọi Shopee (cookie chỉ
  nằm trên máy bạn, không hiện ra ngoài). Chưa có cookie vẫn lấy thử được; nếu Shopee
  chặn (HTTP 403 / bắt đăng nhập), demo báo rõ: hãy nạp cookie Shopee cho luồng đó
  rồi lấy lại.

Lưu ý về danh sách hot:

- Đây là từ khóa hot **toàn sàn SG, không theo ngành hàng** — lẫn cả từ khóa của
  ngành khác; chỉ tick những từ liên quan tới ngành của bạn.
- Shopee **không công bố lượt tìm kiếm** của từng từ — thứ hạng chỉ là thứ tự trong
  danh sách, không có con số để so sánh hay sắp xếp lại.
- Shopee làm mới danh sách khoảng **6 phút/lần** (refresh 360 giây) — lấy lại liên
  tục trong vài phút thường vẫn ra cùng một danh sách.
- Các mục là **tên shop** (Shopee chèn lẫn vào danh sách) đã được demo **lọc bỏ tự
  động** — panel chỉ còn từ khóa thật.

## Chat Bot Muse AI (lái phiên muse.ai) — tab 🤖 Chat Bot Muse

Tab **🤖 Chat Bot Muse** cho bạn "xin từ khoá" theo ngành từ Muse.ai rồi
**đẩy thẳng list từ khóa sang ô từ khóa của một luồng** để cào — giống màn hình
chat bot Muse trong các tool mẫu.

### Cơ chế — đọc kỹ để hiểu đúng

- Demo chạy ở `localhost:4893` **không tự đọc/gõ được trang muse.ai** (khác
  nguồn gốc — trình duyệt chặn). Vì vậy gói demo có kèm **1 extension Chrome
  nhỏ** trong thư mục **`muse-bridge-extension/`** làm cầu nối — đúng họ kỹ
  thuật với extension Viet69 lái tab Shopee:
  extension chạy trên **tab muse.ai đã đăng nhập của chính bạn**, nhận prompt
  từ hàng đợi của server demo, **gõ prompt vào khung chat Muse.ai, chờ trả
  lời xong, trích text câu trả lời và gửi về demo**. Demo tự trích sẵn danh
  sách từ khóa từ câu trả lời (các dòng dạng danh sách đánh số `1. xxx` hoặc
  gạch đầu dòng `- xxx`).
- Prompt bạn gửi được xếp vào **hàng đợi** trên server demo — extension xử lý
  **lần lượt từng prompt một**. Job nào extension chết giữa chừng (tắt tab,
  sập trình duyệt) quá 180 giây chưa có kết quả sẽ **tự quay lại hàng đợi**,
  không kẹt.
- **Lịch sử chat lưu bền** trong `state/muse-bridge.json` (ghi nguyên tử như
  mọi state khác): tắt máy, mất điện, mở lại vẫn còn. Chỉ mất khi bạn bấm
  **Xóa chat** (xóa lịch sử + các job đã xong; job đang chờ/đang chạy được giữ
  nguyên).

### Cài extension (làm 1 lần)

1. Mở Chrome vào `chrome://extensions`.
2. Bật **Chế độ nhà phát triển (Developer mode)** ở góc phải trên.
3. Bấm **Load unpacked** → chọn thư mục **`muse-bridge-extension`** nằm trong
   thư mục demo này.
4. Mở sẵn **1 tab https://muse.ai** và **đăng nhập** tài khoản Muse của bạn
   trong tab đó. **Giữ tab này mở** trong lúc dùng chat bot.
5. Quay lại demo, mở tab **🤖 Chat Bot Muse**: dòng trạng thái phải hiện
   **Extension: ✔ Đã kết nối · Tab Muse.ai: ✔ Đã mở**. Icon extension trên
   thanh công cụ Chrome cũng hiện huy hiệu **ON** (xanh) khi nối được server
   demo, **OFF** (đỏ) khi server demo chưa chạy, **RUN** (xanh dương) khi đang
   xử lý 1 prompt. Bấm vào icon để xem popup trạng thái.

### Cách dùng

- **Gõ prompt tự do** ở ô chat cuối trang (Enter để gửi, Shift+Enter xuống
  dòng), hoặc bấm **nút mẫu có sẵn**:
  `✨ Xin 30 từ khoá Gia dụng SG` · `⚡ Xin 30 từ khoá Thiết bị điện SG` ·
  `💄 Xin 30 từ khoá Mỹ phẩm SG` · `👶 Xin 30 từ khoá Mẹ & Bé SG`
  (các nút này gửi prompt tiếng Anh dạng "Give me a numbered list of 30 …
  keywords on Shopee Singapore (English only, no explanation)").
- Khi câu trả lời về và trích được từ khóa, dưới bong bóng trả lời hiện **khối
  chip từ khóa** + ô chọn **Luồng đích** + nút **Đẩy thẳng sang ô từ khóa của
  Luồng đã chọn**: các từ được nối thêm vào ô từ khóa của luồng đó (mỗi từ
  1 dòng), **từ đã có trong ô sẽ bị bỏ qua** (so khớp không phân biệt hoa
  thường) và màn hình báo rõ "Đã thêm N (bỏ qua M từ đã có)". Sau đó mở tab
  của luồng đó để xem lại / bấm **Chạy** như bình thường.

### Câu hỏi mẫu tự thêm

- Ngoài 4 nút mẫu có sẵn (cố định, không sửa/xóa được), bạn **tự thêm nút mẫu
  của riêng mình**: trong mục **＋ Câu hỏi mẫu của bạn**, nhập **nhãn nút** +
  **nội dung câu hỏi đầy đủ** → bấm **＋ Thêm câu hỏi mẫu**. Nút mới hiện ngay
  cùng hàng với 4 nút có sẵn.
- Mỗi mẫu tự thêm có nút **✎** (sửa — nội dung được nạp lại vào form, sửa xong
  bấm **💾 Lưu sửa câu hỏi mẫu**) và nút **×** (xóa, có hỏi xác nhận).
- Mẫu tự thêm **lưu bền trong state bridge** trên máy này: F5, tắt máy mở lại
  vẫn còn; chỉ mất khi bạn tự bấm × xóa.

### Form trả lời mặc định

- Mục **Form trả lời mặc định** có 1 ô soạn thảo + công tắc bật/tắt. Khi
  **bật**, đoạn form bạn viết (vd: *"Trả lời dạng danh sách đánh số, tiếng
  Anh, không giải thích thêm."*) được **tự động nối vào cuối MỌI prompt gửi
  đi** — cả prompt gõ tay lẫn prompt từ nút mẫu (có sẵn và tự thêm).
- **Lịch sử chat chỉ hiển thị prompt gốc** của bạn cho gọn; Muse.ai vẫn nhận
  đầy đủ cả phần form nối thêm. Tắt công tắc là prompt gửi đi nguyên gốc trở
  lại. Form + trạng thái bật/tắt cũng **lưu bền** như câu hỏi mẫu.

### Đào sâu từ khóa

Khối **🔍 Đào sâu từ khóa** trong tab Chat Bot Muse: nhập **1 từ khóa gốc**
(vd `steam mop`) + **số lượng mong muốn** (mặc định 30) → bấm **🔍 Đào sâu**.

- Demo gửi cho Muse.ai một prompt cố định yêu cầu mở rộng từ khóa gốc thành
  các từ khóa **liên quan / long-tail** mà người mua thật hay tìm, **xếp theo
  nhóm chủ đề / ý định tìm kiếm** (mỗi nhóm có tiêu đề riêng và danh sách đánh
  số bên dưới). Job đào sâu đi **chung hàng đợi** với chat thường; nếu Form
  trả lời mặc định đang bật thì form vẫn được nối vào cuối prompt như mọi
  prompt khác.
- Kết quả hiện trong khung chat **theo từng nhóm**: tiêu đề nhóm + số từ,
  mỗi từ khóa là 1 chip có ô tick — **mặc định chọn tất cả** khi kết quả mới
  về. Có nút **Chọn nhóm / Bỏ chọn nhóm** cho từng nhóm, và tổng số từ đã
  chọn cập nhật trực tiếp. Chọn **Luồng đích** rồi bấm **Đẩy X từ khóa đã
  chọn sang ô từ khóa của Luồng đã chọn** — cơ chế khử trùng như panel từ
  khóa hot (báo rõ đã thêm N / bỏ qua M từ đã có).
- Kết quả đào sâu được **lưu bền** cùng lịch sử chat — tắt máy mở lại vẫn
  xem và đẩy tiếp được.
- ⚠ **Lưu ý quan trọng**: list đào sâu là do **Muse.ai nghĩ ra theo hiểu
  biết của nó**, **KHÔNG phải dữ liệu lượt tìm kiếm thật của Shopee** — không
  có con số nào đảm bảo các từ đó đang được tìm nhiều, và từ nào cào ra sản
  phẩm / có hoa hồng hay không thì **phải cào thử mới biết**. Hãy coi đây là
  nguồn gợi ý từ khóa để thử nghiệm, giống như brainstorm cùng trợ lý.

### Lỗi từ extension — ý nghĩa các MÃ CHẨN ĐOÁN

Khi extension không thao tác được trên muse.ai, câu trả lời trong khung chat
sẽ là 1 dòng lỗi kèm **mã chẩn đoán**. Hãy **gửi nguyên mã + dòng lỗi đó** lại
để hiệu chỉnh selector cho khớp giao diện muse.ai hiện tại:

| Mã | Nghĩa | Bạn nên làm |
|---|---|---|
| `NOT_LOGGED_IN` | Tab muse.ai chưa đăng nhập | Đăng nhập muse.ai trong tab đó rồi gửi lại prompt |
| `NO_COMPOSER` | Không tìm thấy ô nhập chat trên muse.ai | Gửi lại mã này để cập nhật selector ô nhập |
| `NO_SEND_BUTTON` | Không bấm được nút Gửi, phím Enter cũng không gửi được | Gửi lại mã này để cập nhật selector nút Gửi |
| `NO_RESPONSE` | Đã gửi nhưng 30 giây không thấy câu trả lời mới | Kiểm tra tab muse.ai có đang lỗi mạng/không, rồi gửi lại prompt |
| `TIMEOUT_RESPONSE` | Chờ 150 giây mà câu trả lời chưa ổn định xong | Câu hỏi có thể quá dài — thử chia nhỏ rồi gửi lại |
| `EMPTY_RESPONSE` | Trích được câu trả lời rỗng | Gửi lại mã này để kiểm tra cách trích text |
| (không có mã, khung chat đứng yên) | Extension chưa kết nối / tab muse.ai đã đóng / server demo chưa chạy | Xem dòng trạng thái đầu tab Chat Bot + huy hiệu trên icon extension |

### ⚠ CẢNH BÁO THẲNG — đọc trước khi dùng tính năng này

- Đây là cơ chế **KHÔNG CHÍNH THỐNG**: tự động hoá giao diện web muse.ai bằng
  phiên đăng nhập cá nhân của bạn. Nó **không phải** API hay tính năng được
  Meta cung cấp cho việc này.
- Giao diện muse.ai **thay đổi là có thể làm gãy** extension (không gõ được,
  không trích được trả lời) — khi đó cần **hiệu chỉnh lại selector** trong
  `muse-bridge-extension/content.js` theo mã chẩn đoán ở trên. Selector hiện
  tại là **bản đầu theo phỏng đoán tốt nhất** (nhiều lớp ứng viên phòng thủ),
  chưa kiểm chứng được trên muse.ai thật trong môi trường làm demo.
- **Chạy chậm** vì mọi thứ đi qua giao diện chat thật: mỗi prompt phải chờ
  Muse.ai gõ xong câu trả lời như người dùng bình thường.
- Dùng **tài khoản cá nhân để chạy tự động** luôn có **rủi ro bị giới hạn tài
  khoản** từ phía nhà cung cấp. Bạn tự cân nhắc và **tự chịu trách nhiệm với
  tài khoản Muse của mình** — demo chỉ là công cụ chạy trên máy của bạn, bằng
  phiên đăng nhập của bạn.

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

- **↻ Cào lại** (thẻ Cào): cào lại từ đầu bằng từ khóa / cookie / maxProducts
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
- **↻ Check tiếp / lại** (thẻ Check ảnh): chỉ check các link trong tập đã lọc
  **chưa có kết quả**, đồng thời **thử lại các link từng check lỗi**; link đã
  có kết quả (Đạt / Không đạt) giữ nguyên, không check lại.
- **Thẻ Hoàn tất** chứa chính nút **⬇ Tải file Excel cuối (6 cột)** — nút tải
  duy nhất của luồng; bật khi tập hiện tại có sản phẩm ĐẠT check ảnh.

Sau khi chạy lại một bước, các bước phía sau tự chuyển về trạng thái đúng
thực tế (vd lọc lại xong mà tập mới chưa check đủ: thẻ Check ảnh hiện "Đã
dừng / Chờ" kèm số link còn thiếu, thẻ Hoàn tất về "Chờ"). Lúc đó bấm
**↻ Check tiếp / lại** trong thẻ Check ảnh hoặc nút **Chạy tiếp** chính đều
đi tiếp được từ đúng điểm đó. Trong lúc luồng đang chạy (bất kỳ bước nào),
mọi nút chạy lại đều bị khóa; muốn dừng thì bấm **⏹ Dừng** ngay trong thẻ
của bước đang chạy hoặc nút Dừng chính — dữ liệu của bước đang chạy dở vẫn
được lưu như cơ chế dừng thường.

**Ví dụ đúng tình huống thường gặp:** chạy xong hết nhưng check ảnh ra ít
sản phẩm quá vì đã lọc quá tay ở tầng Loại sản phẩm → sửa ô **Loại sản phẩm**
từ `Nội địa` thành `Cả hai` → bấm **↻ Lọc lại** (tập lọc nở ra, không tốn
lượt cào, các link cũ giữ nguyên kết quả check) → bấm **↻ Check tiếp / lại**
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

- **Từ khóa:** mỗi dòng 1 từ khóa, tối đa 20 từ khóa/lượt — hệ thống gộp kết quả và khử trùng theo link sản phẩm.
- **Ngưỡng lọc** (trong trang từng luồng), cả 3 điều kiện phải thỏa cùng lúc (logic AND), theo đúng thứ tự:
  1. `historical_sold` ≥ mức đã bán tối thiểu
  2. `commission_amount` ≥ mức hoa hồng tối thiểu (SGD) — tự tính = giá × % hoa hồng của shop (`seller_commission_rate`) / 100, tức hoa hồng thực nhận (xem bảng ánh xạ ở trên)
  3. `product_type`: Nội địa / Ngoài nước (CB) / Cả hai

  Màn hình hiện số đếm sau từng tầng lọc (phễu), và đếm riêng số SP bị loại vì thiếu dữ liệu.
- **Check ảnh (chạy thật, không cần cookie):** sản phẩm **Đạt (mức C)** khi có **ít nhất 1 ảnh VÀ có mô tả sản phẩm**. Số luồng check song song **chọn được từ 1–20** trong trang từng luồng (mặc định 5) — tăng luồng thì check nhanh hơn nhưng dễ bị API ảnh giới hạn. Sản phẩm không đạt vẫn hiển thị trong bảng kết quả của luồng, ghi rõ lý do ở cột `ghi_chu`.
- **Nút tải file trong trang mỗi luồng (chỉ còn 1 nút):**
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

## Cập nhật tự động qua GitHub

Khối **"🔄 Cập nhật tự động qua GitHub"** nằm trong tab **Kết nối API**, ngay dưới khối nhập key.
Phiên bản hiện tại của bản demo đang chạy được ghi trong file `VERSION` ở thư mục gốc và hiện ngay đầu khối này.

### Thiết lập (làm 1 lần)

1. **Repo GitHub: KHÔNG cần nhập.** Repo của dự án (`namheheh/shopee-pipeline-tool`) đã được **cài sẵn**
   trong demo — ô Repo luôn hiện sẵn giá trị này kèm ghi chú "đã cài sẵn, không cần sửa", và nút
   **Kiểm tra cập nhật** bấm là chạy ngay. Chỉ khi được hướng dẫn dùng repo khác (ví dụ bản fork cho dev)
   mới cần sửa ô này (chấp nhận dạng `owner/tên-repo` hoặc dán cả URL `https://github.com/owner/tên-repo`).
2. Nếu repo để **Private** (repo của dự án đang để Private): nhập **GitHub Token** có quyền **đọc nội dung repo** (fine-grained token:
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
  (`server.js`, `public/`, `xlsx-mini.js`, `HUONG-DAN.md`, `start.bat`, `VERSION`, `muse-bridge-extension/`) →
  tự kiểm tra cú pháp `server.js` mới.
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

- **Cập nhật xong phải TẮT server rồi MỞ LẠI** (chạy lại `start.bat` hoặc `node server.js`) mới chạy code mới —
  tiến trình đang chạy vẫn giữ code cũ trong bộ nhớ, demo **không tự khởi động lại tiến trình**.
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
  server.js                          <- server + toàn bộ logic dây chuyền đa luồng + cầu nối Muse.ai
  VERSION                            <- số phiên bản của bản demo này (dùng cho tự cập nhật qua GitHub)
  public/index.html                  <- giao diện dạng tab (mỗi luồng 1 trang riêng + tab Kết nối API + tab Chat Bot Muse)
  xlsx-mini.js                       <- bộ xuất file .xlsx (mượn từ tool Check Ảnh)
  muse-bridge-extension/             <- extension Chrome cầu nối sang tab muse.ai (cho tab Chat Bot Muse)
    manifest.json                    <- khai báo extension MV3 (quyền tối thiểu: tabs, storage)
    background.js                    <- cầu nối mạng tới server demo + huy hiệu trạng thái
    content.js                       <- chạy trên tab muse.ai: gõ prompt, chờ + trích câu trả lời
    popup.html / popup.js            <- popup xem trạng thái kết nối
  state/thread-<id luồng>.json       <- tiến độ của TỪNG luồng (tự sinh khi chạy, 1 file/luồng)
  state/last-api-raw-<id luồng>.json <- response gốc các lượt cào của từng luồng, mỗi từ khóa 1 mục (tự sinh, không chứa key/cookie)
  state/muse-bridge.json            <- hàng đợi job + lịch sử chat Muse + câu hỏi mẫu tự thêm + form trả lời mặc định (tự sinh khi dùng tab Chat Bot)
  config.local.json                  <- apiKey + mảng threads (cookie/maxProducts từng luồng) + cài đặt cập nhật GitHub (repo/token) của BẠN (tự sinh khi bấm Lưu — KHÔNG có trong file zip, đừng chia sẻ)
  backup/                            <- bản sao lưu code cũ sau mỗi lần tự cập nhật (tự sinh, giữ tối đa 3 bản)
  HUONG-DAN.md                       <- file này
  start.bat                          <- nhấp đúp để chạy trên Windows
```
