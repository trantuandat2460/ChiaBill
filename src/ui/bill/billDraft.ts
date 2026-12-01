import { Bill, BillSpec, type Category, type ReceiptScan } from '@/domain';

/**
 * Trạng thái form hoá đơn đang sửa (có thể đổi).
 *
 * `people` là những người đang có mặt trong hoá đơn (để chọn người trả và người chia), theo thứ tự hiển thị.
 * `participants` ⊆ people là những người cùng chia đều. Người trả luôn nằm trong people, có thể không chia.
 * Khách thêm mới chưa có id thật: dùng id tạm `new-guest:<n>`, tới lúc lưu mới tạo và thay bằng id thật.
 */
export interface BillDraft {
  /** null = hoá đơn mới */
  id: string | null;
  title: string;
  payerId: string;
  subtotal: number;
  people: string[];
  participants: string[];
  category: Category;
  /** Ngày chi, epoch ms. */
  date: number;
}

export const NEW_GUEST_PREFIX = 'new-guest:';

export function isNewGuest(id: string): boolean {
  return id.startsWith(NEW_GUEST_PREFIX);
}

/** Hoá đơn mới: mình trả, chia đều cho mình và những người được chọn sẵn (vd mở từ tab Bạn bè). */
export function createDraft(me: string, preselected: readonly string[] = [], now = Date.now()): BillDraft {
  const people = unique([me, ...preselected]);
  return {
    id: null,
    title: '',
    payerId: me,
    subtotal: 0,
    people,
    participants: [...people],
    category: 'AN_UONG',
    date: now,
  };
}

/** Sửa hoá đơn: người trong hoá đơn là người tham gia (đúng thứ tự đã lưu) rồi người trả. */
export function draftFrom(bill: Bill): BillDraft {
  const s = bill.spec;
  return {
    id: bill.id,
    title: bill.title,
    payerId: s.payerId,
    subtotal: s.subtotal,
    people: unique([...s.participants, s.payerId]),
    participants: [...s.participants],
    category: bill.category,
    date: bill.createdAt,
  };
}

/** Thêm người vào hoá đơn (mặc định cùng chia). Đã có thì giữ nguyên. */
export function addPerson(d: BillDraft, id: string): BillDraft {
  if (d.people.includes(id)) return d;
  return { ...d, people: [...d.people, id], participants: [...d.participants, id] };
}

/** Bỏ một người khỏi hoá đơn. Bỏ người trả thì `fallbackPayer` (thường là mình) trả thay. */
export function removePerson(d: BillDraft, id: string, fallbackPayer: string): BillDraft {
  if (id === fallbackPayer) return d;
  const people = d.people.filter((x) => x !== id);
  const payerId = d.payerId === id ? fallbackPayer : d.payerId;
  return {
    ...d,
    people: people.includes(payerId) ? people : [payerId, ...people],
    participants: d.participants.filter((x) => x !== id),
    payerId,
  };
}

/** Bật/tắt một người trong danh sách cùng chia (vẫn ở trong hoá đơn). */
export function toggleParticipant(d: BillDraft, id: string): BillDraft {
  if (!d.people.includes(id)) return d;
  if (d.participants.includes(id)) return { ...d, participants: d.participants.filter((x) => x !== id) };
  // Giữ thứ tự theo people để xem trước khớp với lúc lưu (người cũ giữ chỗ, người mới nối cuối).
  return { ...d, participants: d.people.filter((x) => x === id || d.participants.includes(x)) };
}

export function toSpec(d: BillDraft): BillSpec {
  return new BillSpec({ payerId: d.payerId, subtotal: d.subtotal, participants: d.participants });
}

/** Thay id tạm của khách mới bằng id thật vừa tạo. */
export function resolveGuests(d: BillDraft, ids: ReadonlyMap<string, string>): BillDraft {
  const map = (id: string) => ids.get(id) ?? id;
  return { ...d, payerId: map(d.payerId), people: d.people.map(map), participants: d.participants.map(map) };
}

/** Mọi người được nhắc tới trong bản nháp (người trả, người tham gia). */
export function referencedIds(d: BillDraft): string[] {
  return unique([d.payerId, ...d.participants]);
}

/** Tên các ô vừa được điền từ ảnh, để màn hình báo cho người dùng kiểm tra lại. */
export type FilledField = 'title' | 'total' | 'date' | 'category';

/**
 * Điền bản nháp từ kết quả đọc ảnh hoá đơn. Chỉ ghi đè ô nào đọc được; tiêu đề người dùng đã gõ thì giữ nguyên.
 * Người trả và người tham gia không đổi: ảnh hoá đơn không cho biết ai đi ăn.
 */
export function applyReceipt(d: BillDraft, scan: ReceiptScan): { draft: BillDraft; filled: FilledField[] } {
  const next = { ...d };
  const filled: FilledField[] = [];
  if (scan.total != null) {
    next.subtotal = scan.total;
    filled.push('total');
  }
  if (scan.date != null) {
    next.date = scan.date;
    filled.push('date');
  }
  if (scan.title != null && d.title.trim() === '') {
    next.title = scan.title;
    filled.push('title');
  }
  if (scan.category != null) {
    next.category = scan.category;
    filled.push('category');
  }
  return { draft: next, filled };
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}
