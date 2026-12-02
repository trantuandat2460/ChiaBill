import {
  Bill,
  type DebtStatus,
  type Draft,
  Ledger,
  PairSettlement,
  PaymentTarget,
  type Settlement,
  type SettlementLine,
  Settlements,
  isGuestId,
  isOpen,
  parseDebtStatus,
} from '@/domain';
import { toBill, toSettlement, toTarget } from './mappers';
import type { BillRecord, DebtStatusRecord, FriendRecord, InboxRecord, SettlementRecord, UserRecord } from './records';

/** Ảnh chụp bất biến của toàn bộ dữ liệu tại một thời điểm, kèm sổ nợ đã tính. UI chỉ đọc từ đây. */
export class AppSnapshot {
  private readonly userMap = new Map<string, UserRecord>();
  private readonly billRecords = new Map<string, BillRecord>();
  /** Hoá đơn mới nhất trước (theo ngày chi, rồi lúc sửa). */
  private readonly billOrder: readonly BillRecord[];
  private readonly inboxList: readonly InboxRecord[];
  private readonly friendList: readonly FriendRecord[];
  private readonly ledgerValue: Ledger;
  /** Các lần tất toán gộp có mình, mới nhất trước. */
  private readonly settlementList: readonly Settlement[];

  constructor(
    users: readonly UserRecord[],
    bills: readonly BillRecord[],
    statuses: readonly DebtStatusRecord[],
    inbox: readonly InboxRecord[],
    friends: readonly FriendRecord[] = [],
    settlements: readonly SettlementRecord[] = [],
  ) {
    for (const u of users) this.userMap.set(u.id, u);
    const domainBills: Bill[] = [];
    for (const b of bills) {
      this.billRecords.set(b.id, b);
      try {
        domainBills.push(toBill(b));
      } catch {
        // Dữ liệu hỏng thì bỏ qua hoá đơn đó thay vì làm sập cả app.
      }
    }
    this.billOrder = [...bills].sort((a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt);
    const st = new Map<string, DebtStatus>();
    for (const s of statuses) {
      const parsed = parseDebtStatus(s.status);
      if (parsed) st.set(s.key, parsed); // trạng thái lạ → coi như PENDING
    }
    this.inboxList = [...inbox].sort((a, b) => b.createdAt - a.createdAt);
    this.friendList = [...friends];
    this.ledgerValue = new Ledger(domainBills, st);
    this.settlementList = settlements
      .map(toSettlement)
      .filter((x): x is Settlement => x != null)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  settlements(): readonly Settlement[] {
    return this.settlementList;
  }

  settlement(id: string): Settlement | undefined {
    return this.settlementList.find((x) => x.id === id);
  }

  /** Các lần tất toán đang mở có mình, mới nhất trước. */
  openSettlements(): Settlement[] {
    return this.settlementList.filter((x) => x.status === 'OPEN');
  }

  /** Lần tất toán đang mở có khoản giữa hai người, nếu có. */
  pendingSettlement(a: string, b: string): Settlement | null {
    return Settlements.openBetween(this.settlementList, a, b);
  }

  /** Lần tất toán đang mở có chứa khoản này (khi đó không trả / xác nhận riêng khoản đó). */
  pendingSettlementOfDebt(debtKey: string): Settlement | null {
    return this.settlementList.find((s) => s.status === 'OPEN' && s.lines.some((l) => l.key === debtKey)) ?? null;
  }

  /** Các lần tất toán đã xong hoặc đã huỷ có khoản giữa hai người, mới nhất trước. */
  settlementHistory(a: string, b: string): Settlement[] {
    return this.settlementList.filter(
      (s) => s.status !== 'OPEN' && s.lines.some((l) => (l.debtorId === a && l.creditorId === b) || (l.debtorId === b && l.creditorId === a)),
    );
  }

  /** Tên và ngày hoá đơn để giải thích. */
  billInfo(id: string): { title: string; date: number } {
    const b = this.billRecords.get(id);
    return { title: b?.title || 'Hoá đơn', date: b?.createdAt ?? 0 };
  }

  /** Kế hoạch tất toán hai người do me lập, từ các khoản đang mở. */
  pairDraft(me: string, other: string): Draft {
    return PairSettlement.pairDraft(me, this.ledgerValue.pair(me, other), (id) => this.billInfo(id));
  }

  /** Các khoản còn mở có me, để chia sẻ qua debtSummaries (bỏ khoản với khách). */
  myOpenLines(me: string): SettlementLine[] {
    return this.ledgerValue
      .debts()
      .filter((d) => isOpen(d.status) && (d.debtorId === me || d.creditorId === me) && !isGuestId(d.debtorId) && !isGuestId(d.creditorId))
      .map((d) => Settlements.lineOf(d, (id) => this.billInfo(id)))
      .sort((x, y) => x.key.localeCompare(y.key));
  }

  ledger(): Ledger {
    return this.ledgerValue;
  }

  user(id: string): UserRecord | undefined {
    return this.userMap.get(id);
  }

  name(id: string): string {
    return this.userMap.get(id)?.name ?? '?';
  }

  colorIndex(id: string): number {
    return this.userMap.get(id)?.colorIndex ?? 0;
  }

  accounts(): UserRecord[] {
    return [...this.userMap.values()].filter((u) => !u.guest);
  }

  paymentTarget(userId: string): PaymentTarget | null {
    return toTarget(this.userMap.get(userId));
  }

  /** Mọi hoá đơn mình thấy, mới nhất trước. */
  bills(): readonly BillRecord[] {
    return this.billOrder;
  }

  billRecord(billId: string): BillRecord | undefined {
    return this.billRecords.get(billId);
  }

  /** Người trong hoá đơn theo thứ tự hiển thị: người trả, rồi người tham gia, rồi người tạo (nếu khác). */
  peopleOf(billId: string): string[] {
    const b = this.billRecords.get(billId);
    if (!b) return [];
    return [...new Set([b.payerId, ...b.participants, ...b.memberIds])];
  }

  inboxOf(userId: string): InboxRecord[] {
    return this.inboxList.filter((e) => e.recipientId === userId);
  }

  /**
   * Bạn bè của người đang đăng nhập (danh sách là của riêng mình), xếp theo tên.
   * Bỏ người không còn tài khoản hoặc là khách.
   */
  friends(): UserRecord[] {
    const out: UserRecord[] = [];
    for (const f of this.friendList) {
      const u = this.userMap.get(f.id);
      if (u && !u.guest) out.push(u);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  }

  isFriend(id: string): boolean {
    return this.friendList.some((f) => f.id === id);
  }

  /** Gợi ý kết bạn: tài khoản từng chung hoá đơn với mình nhưng chưa là bạn, chung nhiều hơn lên trước. */
  friendSuggestions(me: string): { user: UserRecord; sharedBills: number }[] {
    const count = new Map<string, number>();
    for (const b of this.billOrder) {
      if (!b.memberIds.includes(me)) continue;
      for (const id of new Set(b.memberIds)) {
        if (id === me) continue;
        count.set(id, (count.get(id) ?? 0) + 1);
      }
    }
    const out: { user: UserRecord; sharedBills: number }[] = [];
    for (const [id, n] of count) {
      const u = this.userMap.get(id);
      if (!u || u.guest || this.isFriend(id)) continue;
      out.push({ user: u, sharedBills: n });
    }
    return out.sort((a, b) => b.sharedBills - a.sharedBills || a.user.name.localeCompare(b.user.name, 'vi'));
  }

  /** Số hoá đơn có cả hai người. */
  sharedBillCount(me: string, other: string): number {
    return this.billOrder.filter((b) => b.memberIds.includes(me) && b.memberIds.includes(other)).length;
  }
}
