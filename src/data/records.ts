import type { SettlementLine } from '@/domain';

/**
 * Hình dạng tài liệu Firestore. Tiền là số nguyên VND; thời gian là epoch ms (giống bản Room cũ).
 * Firestore không nhận `undefined` nên trường vắng mặt luôn là `null`.
 *
 *   users/{uid}                 tài khoản hoặc khách (id "guest-…")
 *   phones/{phone}              { uid }: tra cứu đúng số điện thoại, không liệt kê
 *   bills/{billId}              hoá đơn: tổng tiền + người tham gia (chia đều); memberIds = ai thấy hoá đơn
 *   debtStatuses/{billId:uid}   trạng thái khoản nợ; thiếu = PENDING
 *   inbox/{id}                  thông báo gửi tới một tài khoản
 *   users/{uid}/friends/{fid}   { addedAt }: danh bạ riêng của uid (một chiều, chỉ chủ đọc/ghi)
 *   recovery/{phone}            mật khẩu khoá bằng mã khôi phục (xem recoveryCrypto.ts)
 *   settlements/{id}            một lần tất toán gộp giữa hai người (xem PairSettlement)
 */

export interface UserRecord {
  id: string;
  name: string;
  colorIndex: number;
  /** Khách: có tên, chưa có tài khoản, không đăng nhập được. */
  guest: boolean;
  /** Số điện thoại đã chuẩn hoá (0912345678). Khách: null. */
  phone: string | null;
  bankBin: string | null;
  accountNo: string | null;
  accountName: string | null;
  /** Lúc đổi QR gần nhất, để cảnh báo "vừa đổi QR" (chống tráo QR). 0 = chưa khai. */
  qrUpdatedAt: number;
  createdAt: number;
  /** Chỉ có ở khách: tài khoản đã tạo khách này. */
  createdBy?: string | null;
}

export function hasPaymentProfile(u: UserRecord | null | undefined): boolean {
  return !!u && u.bankBin != null && u.accountNo != null && u.accountNo !== '';
}

export interface BillRecord {
  id: string;
  title: string;
  payerId: string;
  /** Tổng hoá đơn (VND). */
  subtotal: number;
  /** Những người cùng chia đều, theo thứ tự: đồng dư về người đứng đầu. Giữ thứ tự khi sửa. */
  participants: string[];
  /**
   * Mọi người thấy hoá đơn: người tạo, người trả, người tham gia. Truy vấn và rules dùng trường này
   * (where memberIds array-contains uid).
   */
  memberIds: string[];
  /** Tên hằng của Category. */
  category: string;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DebtStatusRecord {
  /** billId:debtorId */
  key: string;
  billId: string;
  debtorId: string;
  status: string;
  updatedAt: number;
}

export interface InboxRecord {
  id: string;
  recipientId: string;
  fromId: string;
  message: string;
  billId: string | null;
  debtKey: string | null;
  createdAt: number;
}

/**
 * Lần tất toán gộp: fromId chuyển amount cho toId để trả hết các khoản hai chiều trong lines.
 * debtKeys = khoá của lines (rules dùng để cho người nhận xác nhận cả phần bù trừ). memberIds = [fromId, toId].
 */
export interface SettlementRecord {
  id: string;
  fromId: string;
  toId: string;
  memberIds: string[];
  amount: number;
  debtKeys: string[];
  lines: SettlementLine[];
  /** MARKED_PAID (chờ người nhận) | CONFIRMED | DISPUTED */
  status: string;
  createdAt: number;
  updatedAt: number;
}

/** Một người trong danh sách bạn bè của mình. Một chiều: thêm bạn không cần người kia đồng ý. */
export interface FriendRecord {
  id: string;
  addedAt: number;
}
