import { useLang } from '@/i18n'

interface Entry {
  date: string
  area: string
  kind: 'Thêm mới' | 'Thay đổi' | 'Sửa lỗi'
  title: string
  impact: string
  /** released = confirmed live; repo = in the source repository, live deployment not confirmed. */
  state: 'released' | 'repo'
}

const ENTRIES: Entry[] = [
  { date: '2026-12-10', area: 'Giao dịch', kind: 'Sửa lỗi', title: 'Bản nháp kẹt ở "đang chờ lập chỉ mục" tự quay lại bước tạo ký quỹ khi giao dịch tạo escrow không lên chuỗi', impact: 'Máy chủ đối chiếu mã giao dịch với chuỗi; giao dịch bị rơi hoặc revert thì bản nháp về trạng thái sẵn sàng tạo lại. Có thêm nút thử lại thủ công.', state: 'repo' },
  { date: '2026-12-10', area: 'Giao dịch', kind: 'Thêm mới', title: 'Dọn dẹp danh sách: xóa lời mời nháp chưa ai tham gia, ẩn giao dịch đã hoàn tất, đã hủy hoặc hết hạn', impact: 'Mục đã ẩn xem và khôi phục được. Giao dịch còn tiền chờ nhận không bị ẩn. Dữ liệu trên chuỗi không bị xóa.', state: 'repo' },
  { date: '2026-12-10', area: 'Ví', kind: 'Sửa lỗi', title: 'Ví chỉ nhận địa chỉ RPC chính thức của mạng; lỗi RPC không gửi được giao dịch có nút sửa; công cụ dọn dữ liệu thử', impact: 'Khi ví dùng một RPC không hỗ trợ gửi giao dịch, ứng dụng nói đúng nguyên nhân và có nút cập nhật mạng trong ví. Chủ hợp đồng có thể dọn dữ liệu thử trên mạng thử nghiệm.', state: 'repo' },
  { date: '2026-12-09', area: 'Giao dịch', kind: 'Thêm mới', title: 'Hủy giao dịch bằng thỏa thuận; ký quỹ mới (V4) hoàn tiền ngay khi hủy', impact: 'Khi đang thương lượng chỉ cần bên kia đồng ý. Khi đang nạp tiền, hai ví cùng ký và một bên gửi lệnh hủy lên chuỗi; mỗi bên đã nạp nhận lại đúng số mình đã nạp ngay, không phạt. Hợp đồng ký quỹ chuyển sang địa chỉ mới.', state: 'repo' },
  { date: '2026-12-08', area: 'Giao dịch', kind: 'Sửa lỗi', title: 'Nạp tiền: chạy thử trên RPC công khai trước khi mở ví, đặt sẵn giới hạn gas, và hiện chi tiết kỹ thuật khi giao dịch bị từ chối', impact: 'Lý do thật (ví dụ chưa cho phép chuyển USDC, hay số dư thiếu) hiện ra thay vì dòng chung chung. Luật tiền và hợp đồng không đổi.', state: 'repo' },
  { date: '2026-12-08', area: 'Giao diện', kind: 'Thay đổi', title: 'Phòng giao dịch mới: đầu trang gọn, hai thẻ Điều khoản hiện tại và Số tiền ký quỹ cạnh nhau, một câu nói rõ đến lượt ai và việc gì; trang chủ gọn lại; form tạo giao dịch chia nhóm; dùng người mua, người bán, nhận tiền nhất quán; tên mạng lấy từ cấu hình', impact: 'Chỉ đổi cách hiển thị. API, ví, hợp đồng, quyền thao tác và cách tính tiền không đổi.', state: 'repo' },
  { date: '2026-11-26', area: 'Giao diện', kind: 'Thay đổi', title: 'Giao diện V2: nền trung tính, thẻ bo lớn, nút chính màu đen, thẻ số tiền tối, chế độ sáng và tối, tìm nhanh (Ctrl+K), thanh điều hướng dưới trên điện thoại', impact: 'Chỉ đổi cách hiển thị. Luật tiền, đăng nhập và hợp đồng không đổi. Khung chat trợ lý giữ nguyên.', state: 'repo' },
  { date: '2026-11-23', area: 'Bằng chứng', kind: 'Thêm mới', title: 'Người bán tải bằng chứng giao hàng sau khi tuyên bố bàn giao; người mua xem được và nhận thông báo', impact: 'Tối đa 10 tệp, mã hóa và kiểm tra cơ bản như mọi bằng chứng. Chỉ là bằng chứng hỗ trợ, không xác minh hàng.', state: 'repo' },
  { date: '2026-11-21', area: 'Trợ lý', kind: 'Thay đổi', title: 'Trợ lý thành khung chat nổi kéo thả được, không còn mục trên thanh công cụ; có danh sách việc cần làm theo từng bước giao dịch', impact: 'Trang Trợ lý riêng đã bỏ. Trả lời chung lấy từ tài liệu và hỏi đáp; mô hình chỉ bật khi có khóa.', state: 'repo' },
  { date: '2026-11-21', area: 'Trợ lý', kind: 'Thêm mới', title: 'Trang Trợ lý với 12 công cụ chỉ đọc và chỉ chuẩn bị, bản xem trước hết hạn sau 300 giây; chat bằng mô hình tắt cho tới khi có khóa', impact: 'Trợ lý không ký, không gửi, không phán quyết. Mọi hành động trên chuỗi vẫn do ví của bạn ký.', state: 'repo' },
  { date: '2026-11-21', area: 'Thông báo', kind: 'Thêm mới', title: 'Chuông và hộp thư thông báo tính từ trạng thái thật: nhắc hạn, việc bên kia làm, tranh chấp, phán quyết, tiền chờ nhận', impact: 'Chỉ trong ứng dụng, chưa gửi qua thư hay tin nhắn.', state: 'repo' },
  { date: '2026-11-21', area: 'Bằng chứng', kind: 'Thay đổi', title: 'Bằng chứng và tệp mô tả được mã hóa AES-256-GCM, tải bằng liên kết ký 300 giây, có nhật ký truy cập và kiểm tra cơ bản khi tải lên', impact: 'Kiểm tra cơ bản không phải phần mềm diệt virus. Tệp cũ được mã hóa lần đầu khi được đọc.', state: 'repo' },
  { date: '2026-11-21', area: 'Tài liệu', kind: 'Thay đổi', title: 'Bản tiếng Anh tham khảo cho 22 bài tài liệu, 7 chính sách và hỏi đáp', impact: 'Bản tiếng Việt là bản chính cho tới khi chỉ định người duyệt bản dịch.', state: 'repo' },
  { date: '2026-11-21', area: 'Ví', kind: 'Sửa lỗi', title: 'Kiểm tra ví đã cấp quyền cho đúng tài khoản trước khi ký hoặc gửi giao dịch; thông báo dễ hiểu cho lỗi "chưa được cấp quyền"', impact: 'Ví mới hoặc vừa đổi tài khoản không còn báo lỗi thô và có nút ngắt kết nối để kết nối lại.', state: 'repo' },
  { date: '2026-11-20', area: 'Quản trị', kind: 'Thay đổi', title: 'Console quản trị tách thành Tổng quan, Hồ sơ, Kháng cáo, Ký quỹ, Tài khoản, Nhật ký và Cài đặt; luồng cấm tài khoản cho quản trị bảo mật', impact: 'Chỉ ví giữ vai trò trên chuỗi mới vào được. Cấm chỉ chặn giao dịch mới và cần phán quyết cuối xác nhận gian lận.', state: 'repo' },
  { date: '2026-11-20', area: 'Giao dịch', kind: 'Sửa lỗi', title: 'Trang bản nháp kích hoạt bộ quét sau khi tạo ký quỹ, để mã công khai hiện ra trên Vercel', impact: 'Trước đó mã công khai có thể chậm hiện cho tới khi mở trang giao dịch.', state: 'repo' },
  { date: '2026-11-20', area: 'Tài khoản', kind: 'Sửa lỗi', title: 'Tạo lời mời hoạt động trên Vercel (trước đó trả 404); thêm trang Tài khoản', impact: 'Đường tạo lời mời nay dùng cùng dạng ?action= như các đường khác.', state: 'repo' },
  { date: '2026-11-20', area: 'Hợp đồng', kind: 'Thay đổi', title: 'Hợp đồng ký quỹ bản 3: phán quyết theo từng bên (hoàn cọc riêng, cờ lỗi và gian lận cho mỗi bên), gắn với mã băm thỏa thuận và gốc bằng chứng', impact: 'Địa chỉ mới ở trang Tin cậy. Bản 2 không có giao dịch nào nên không có gì bị kẹt.', state: 'released' },
  { date: '2026-11-20', area: 'Công khai', kind: 'Thêm mới', title: 'Trang Tin cậy, Trạng thái, tài liệu, chính sách, hỏi đáp và liên hệ', impact: 'Mọi số liệu trên chuỗi đọc trực tiếp; không đọc được thì ghi Chưa rõ.', state: 'repo' },
  { date: '2026-11-19', area: 'Giao dịch', kind: 'Thêm mới', title: 'Người mua đính kèm tệp mô tả hàng, khóa theo chữ ký', impact: 'Mã băm tệp nằm trong thỏa thuận hai bên ký.', state: 'repo' },
  { date: '2026-11-19', area: 'Giao dịch', kind: 'Thêm mới', title: 'Xóa bản nháp chưa có đối tác; nhận tiền tiền phạt cho ví phạt', impact: 'Người tạo xóa được bản nháp khi chưa ai tham gia.', state: 'repo' },
  { date: '2026-11-16', area: 'Hợp đồng', kind: 'Thêm mới', title: 'Hợp đồng ký quỹ bản 2 trên Arc Testnet: phán quyết, kháng nghị 72 giờ, phạt, neo mã băm bằng chứng', impact: 'Địa chỉ ở trang Tin cậy. Giao dịch trên bản 1 không còn hiện trong ứng dụng.', state: 'released' },
  { date: '2026-11-16', area: 'Quản trị', kind: 'Thêm mới', title: 'Trang /admin cho người phán quyết và người xem xét kháng nghị; tải bằng chứng', impact: 'Chỉ ví giữ vai trò trên chuỗi mới vào được.', state: 'repo' },
]

export default function Changelog() {
  const { tr } = useLang()
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header>
        <h1 className="display text-3xl font-bold">{tr('Nhật ký thay đổi', 'Changelog')}</h1>
        <p className="mt-2 text-sm text-[var(--muted)]">
          {tr('Chỉ ghi thay đổi có thật. "Trong mã nguồn" nghĩa là đã có trong kho mã nhưng chưa xác nhận đã triển khai trên trang đang chạy.', 'Only real changes are listed. "In repository" means the change is in the source repository but its live deployment is not confirmed.')}
        </p>
      </header>
      <ul className="space-y-3">
        {ENTRIES.map((e) => (
          <li key={e.title} className="card">
            <p className="mono text-xs text-[var(--subtle)]">{e.date} · {e.area} · {e.kind}</p>
            <p className="font-semibold">{e.title}</p>
            <p className="text-sm text-[var(--ink-2)]">{e.impact}</p>
            <span className="chip mt-2">{e.state === 'released' ? tr('Đã phát hành', 'Released') : tr('Trong mã nguồn', 'In repository')}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
