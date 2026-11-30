import { Bill, BillSpec, type Category, type ReceiptScan } from '@/domain';

/** Trạng thái form hoá đơn đang sửa (có thể đổi). */
export interface BillDraft {
  /** null = hoá đơn mới */
  id: string | null;
  groupId: string;
  title: string;
  payerId: string;
  subtotal: number;
  participants: string[];
  category: Category;
  /** Ngày chi, epoch ms. */
  date: number;
}

export function createDraft(groupId: string, payerId: string, members: readonly string[], now = Date.now()): BillDraft {
  return {
    id: null,
    groupId,
    title: '',
    payerId,
    subtotal: 0,
    participants: [...members],
    category: 'AN_UONG',
    date: now,
  };
}

export function draftFrom(bill: Bill): BillDraft {
  const s = bill.spec;
  return {
    id: bill.id,
    groupId: bill.groupId,
    title: bill.title,
    payerId: s.payerId,
    subtotal: s.subtotal,
    participants: [...s.participants],
    category: bill.category,
    date: bill.createdAt,
  };
}

export function toSpec(d: BillDraft): BillSpec {
  return new BillSpec({ payerId: d.payerId, subtotal: d.subtotal, participants: d.participants });
}

/** Mọi người được nhắc tới trong bản nháp (người trả, người tham gia). */
export function referencedIds(d: BillDraft): string[] {
  return [d.payerId, ...d.participants];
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
