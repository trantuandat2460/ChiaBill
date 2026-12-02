import type { Bill } from '../model/Bill';
import type { SplitResult } from '../model/SplitResult';
import { type Debt, type DebtStatus, debtKeyOf, isOpen } from '../model/types';
import { split } from '../split/SplitEngine';
import { type PairBalance, pairWith, pairsOf } from './PairSettlement';

/**
 * Sổ nợ của toàn bộ dữ liệu: từ hoá đơn + trạng thái khoản nợ suy ra khoản nợ và số dư.
 * Bất biến, dựng lại mỗi khi dữ liệu đổi (dữ liệu của app nhỏ nên không cần tăng dần).
 *
 * Mỗi hoá đơn chia đều cho người tham gia theo đúng thứ tự trong spec.participants: đồng dư (nếu có)
 * về những người đứng đầu danh sách. Thứ tự này được giữ nguyên khi sửa hoá đơn (người mới nối vào cuối).
 */
export class Ledger {
  private readonly billList: readonly Bill[];
  private readonly splits = new Map<string, SplitResult>();
  private readonly debtList: Debt[] = [];

  /**
   * @param bills    mọi hoá đơn
   * @param statuses khoá debtKeyOf → trạng thái; thiếu = PENDING
   */
  constructor(bills: readonly Bill[], statuses: ReadonlyMap<string, DebtStatus>) {
    this.billList = [...bills];
    for (const b of this.billList) {
      const r = split(b.spec, b.spec.participants);
      this.splits.set(b.id, r);
      for (const l of r.lines) {
        if (l.memberId === b.payerId || l.amount <= 0) continue;
        this.debtList.push({
          key: debtKeyOf(b.id, l.memberId),
          billId: b.id,
          debtorId: l.memberId,
          creditorId: b.payerId,
          amount: l.amount,
          status: statuses.get(debtKeyOf(b.id, l.memberId)) ?? 'PENDING',
        });
      }
    }
  }

  bills(): readonly Bill[] {
    return this.billList;
  }

  splitOf(billId: string): SplitResult | undefined {
    return this.splits.get(billId);
  }

  bill(billId: string): Bill | undefined {
    return this.billList.find((b) => b.id === billId);
  }

  debts(): readonly Debt[] {
    return this.debtList;
  }

  debt(key: string): Debt | undefined {
    return this.debtList.find((d) => d.key === key);
  }

  debtsOfBill(billId: string): Debt[] {
    return this.debtList.filter((d) => d.billId === billId);
  }

  /** Số tiền người khác còn nợ userId (chưa xác nhận), trên một hoá đơn hoặc toàn bộ (billId = null). */
  owedTo(userId: string, billId: string | null = null): number {
    let s = 0;
    for (const d of this.debtList) {
      if (!isOpen(d.status) || d.creditorId !== userId) continue;
      if (billId == null || d.billId === billId) s += d.amount;
    }
    return s;
  }

  /** Số tiền userId còn nợ người khác (chưa xác nhận), trên một hoá đơn hoặc toàn bộ. */
  owedBy(userId: string, billId: string | null = null): number {
    let s = 0;
    for (const d of this.debtList) {
      if (!isOpen(d.status) || d.debtorId !== userId) continue;
      if (billId == null || d.billId === billId) s += d.amount;
    }
    return s;
  }

  /** Số khoản chưa xác nhận của một hoá đơn. */
  openDebtCount(billId: string): number {
    return this.debtsOfBill(billId).filter((d) => isOpen(d.status)).length;
  }

  /** Các khoản còn mở của userId, gộp theo từng người qua mọi hoá đơn (bù trừ hai chiều). */
  pairs(userId: string): PairBalance[] {
    return pairsOf(this.debtList, userId);
  }

  pair(userId: string, otherId: string): PairBalance {
    return pairWith(this.debtList, userId, otherId);
  }

  /** Mọi khoản (kể cả đã xong) giữa hai người, hai chiều. */
  debtsBetween(a: string, b: string): Debt[] {
    return this.debtList.filter(
      (d) => (d.debtorId === a && d.creditorId === b) || (d.debtorId === b && d.creditorId === a),
    );
  }
}
