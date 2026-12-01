import { type Ledger, isOpen } from '@/domain';

/** Tình trạng một hoá đơn nhìn từ phía mình, để tab Hoá đơn gắn nhãn. */
export type BillStatus =
  /** Mình trả hộ, còn `count` người chưa xác nhận xong, tổng `amount`. */
  | { kind: 'COLLECT'; amount: number; count: number }
  /** Mình còn nợ `amount` (chưa trả hoặc bị báo chưa nhận). */
  | { kind: 'OWE'; amount: number }
  /** Mình đã báo chuyển, chờ người trả xác nhận. */
  | { kind: 'WAITING'; amount: number }
  /** Mọi khoản liên quan tới mình đã xong. */
  | { kind: 'DONE' }
  /** Mình không có khoản nào trong hoá đơn (vd chỉ là người tạo). */
  | { kind: 'NONE' };

export function billStatus(l: Ledger, billId: string, me: string): BillStatus {
  const debts = l.debtsOfBill(billId);
  const bill = l.bill(billId);
  if (bill?.payerId === me) {
    const open = debts.filter((d) => isOpen(d.status));
    if (open.length > 0) return { kind: 'COLLECT', amount: open.reduce((s, d) => s + d.amount, 0), count: open.length };
    return debts.length > 0 ? { kind: 'DONE' } : { kind: 'NONE' };
  }
  const mine = debts.find((d) => d.debtorId === me);
  if (!mine) return { kind: 'NONE' };
  if (mine.status === 'MARKED_PAID') return { kind: 'WAITING', amount: mine.amount };
  if (isOpen(mine.status)) return { kind: 'OWE', amount: mine.amount };
  return { kind: 'DONE' };
}
