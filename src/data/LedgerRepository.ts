import type { BillSpec, Category, PaymentTarget } from '@/domain';
import type { Action, CancelReason, Draft, SettlementLine } from '@/domain';
import type { AppSnapshot } from './AppSnapshot';
import type { UserRecord } from './records';

/** Lỗi nghiệp vụ có thông điệp tiếng Việt, hiện thẳng cho người dùng. */
export class LedgerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LedgerError';
  }
}

/**
 * Hoá đơn người dùng muốn lưu. id = null nghĩa là tạo mới.
 * Người trong hoá đơn là người trả + spec.participants (theo thứ tự này khi chia phần lẻ), cộng người tạo.
 */
export interface BillInput {
  id: string | null;
  title: string;
  spec: BillSpec;
  category: Category;
  /** Ngày chi (epoch ms). 0 = hôm nay. */
  date: number;
}

export type Unsubscribe = () => void;

/**
 * Cổng dữ liệu duy nhất của UI. Hiện thực duy nhất là FirebaseLedgerRepository (Firestore).
 * Quyền và quy tắc tiền kiểm ở đây, và lặp lại trong firestore.rules; UI không tự kiểm.
 * Lỗi nghiệp vụ ném LedgerError; lỗi mạng ném nguyên lỗi của Firebase.
 */
export interface LedgerRepository {
  /** Toàn bộ dữ liệu của người dùng hiện tại, phát lại mỗi khi có thay đổi (kể cả thay đổi chưa lên server). */
  subscribe(
    userId: string,
    onSnapshot: (s: AppSnapshot) => void,
    onError?: (e: Error) => void,
  ): Unsubscribe;

  /**
   * Ngắt rồi nối lại kết nối tới server ngay, bỏ qua khoảng chờ tăng dần của SDK (có thể tới cả phút sau vài
   * lần thất bại, vd khi app vừa trở lại từ nền mà mạng chưa sẵn sàng). Listener đang mở vẫn giữ nguyên.
   */
  reconnect(): Promise<void>;

  /**
   * Tìm tài khoản theo đúng số điện thoại (chuẩn hoá trước khi so). Không tìm gần đúng, không liệt kê,
   * để không ai dò được danh bạ người dùng. Không thấy → null. Số sai định dạng → LedgerError.
   */
  findUserByPhone(rawPhone: string): Promise<UserRecord | null>;

  /**
   * Thêm vào danh sách bạn bè của userId (bỏ qua người đã là bạn, chính mình, khách, tài khoản không còn).
   * Trả số người thực sự được thêm.
   */
  addFriends(userId: string, friendIds: readonly string[]): Promise<number>;

  /** Bỏ một người khỏi danh sách bạn bè. Không ảnh hưởng hoá đơn hay khoản nợ chung. */
  removeFriend(userId: string, friendId: string): Promise<void>;

  /** Đổi tên hiển thị (FR13). */
  renameUser(userId: string, name: string): Promise<void>;

  setPaymentTarget(userId: string, target: PaymentTarget): Promise<void>;

  clearPaymentTarget(userId: string): Promise<void>;

  /**
   * Tạo một người khách (không có tài khoản) để đưa vào hoá đơn. Chỉ người tạo khách được đặt tên lại về sau.
   * Trả id của khách.
   */
  createGuest(name: string, actorId: string): Promise<string>;

  /**
   * Lưu hoá đơn (mới hoặc sửa). Chỉ người tạo hoặc người trả được sửa. Người trong hoá đơn nhận thông báo.
   * Không bỏ được người có khoản đã xác nhận đã trả. Trả id.
   */
  saveBill(input: BillInput, actorId: string): Promise<string>;

  /** Xoá hoá đơn. Chỉ người tạo hoặc người trả, và chỉ khi chưa ai được xác nhận trả hoặc mọi khoản đã xong. */
  deleteBill(billId: string, actorId: string): Promise<void>;

  /** Áp dụng một bước của máy trạng thái thanh toán; kiểm quyền theo vai trò của actor. */
  applyDebtAction(debtKey: string, action: Action, actorId: string): Promise<void>;

  /**
   * Tất toán (xem domain/ledger/Settlement.ts). with_ = một người: tất toán hai người, actor là người chuyển (hoặc
   * hai bên bằng nhau) nên lập cũng là xác nhận "Tôi đã chuyển". with_ = null: tất toán chung với mọi người có nợ
   * qua lại (kể cả qua người thứ ba), actor chưa xác nhận. Mọi người trong lần đó nhận thông báo. Trả id.
   */
  startSettlement(actorId: string, with_: string | null): Promise<string>;

  /** Kế hoạch tất toán chung từ góc nhìn của actor (chưa lưu), để xem trước. */
  circleDraft(actorId: string): Promise<{ draft: Draft; names: Record<string, string> }>;

  /**
   * Actor xác nhận phần của mình (đã chuyển / đã nhận đủ / đồng ý) sau khi kiểm các khoản có mình khớp với sổ.
   * Người xác nhận cuối đóng mọi khoản (CONFIRMED). Trả true nếu lần này đã xong.
   */
  approveSettlement(settlementId: string, actorId: string): Promise<boolean>;

  /** Huỷ lần tất toán đang mở (vd chưa nhận được tiền). Không khoản nào thay đổi. */
  cancelSettlement(settlementId: string, actorId: string, reason: CancelReason): Promise<void>;

  /** Mình không nợ lại người kia: xác nhận người kia đã trả đủ mọi khoản (vd khách trả tiền mặt). */
  collectFrom(otherId: string, actorId: string): Promise<number>;

  /** Chia sẻ các khoản còn mở của actor cho những người có nợ qua lại (để họ lập tất toán chung). */
  publishDebtSummary(actorId: string, lines: readonly SettlementLine[]): Promise<void>;

  /** Gửi nhắc (không đổi trạng thái). */
  sendReminder(
    recipientId: string,
    fromId: string,
    message: string,
    billId: string | null,
    debtKey: string | null,
    settlementId?: string | null,
  ): Promise<void>;
}
