import { type Debt, type DebtStatus, isOpen } from '../model/types';
import { type Draft, type Settlement, type SettlementLine, draftOf, lineOf, myStep } from './Settlement';

/**
 * Mọi khoản còn mở giữa mình và một người khác, gộp qua mọi hoá đơn.
 * net > 0: người kia cần trả mình net; net < 0: mình cần trả người kia -net; net = 0: bù trừ hết.
 */
export interface PairBalance {
  readonly otherId: string;
  /** Khoản mình nợ người kia (người kia là người trả hoá đơn), chưa xác nhận. */
  readonly iOwe: readonly Debt[];
  /** Khoản người kia nợ mình, chưa xác nhận. */
  readonly theyOwe: readonly Debt[];
  readonly iOweTotal: number;
  readonly theyOweTotal: number;
  readonly net: number;
}

/** Một khoản đổi trạng thái (dùng cho COLLECT: bên được trả xác nhận thẳng). */
export interface PairStep {
  readonly key: string;
  readonly billId: string;
  readonly debtorId: string;
  readonly from: DebtStatus;
  readonly to: DebtStatus;
}

export type Plan = { readonly steps: PairStep[] } | { readonly error: string };

/** Gom các khoản còn mở của userId theo từng người. Thứ tự: số tiền ròng lớn trước. */
export function pairsOf(debts: readonly Debt[], userId: string): PairBalance[] {
  const by = new Map<string, { iOwe: Debt[]; theyOwe: Debt[] }>();
  const slot = (id: string) => {
    let s = by.get(id);
    if (!s) by.set(id, (s = { iOwe: [], theyOwe: [] }));
    return s;
  };
  for (const d of debts) {
    if (!isOpen(d.status)) continue;
    if (d.debtorId === userId && d.creditorId !== userId) slot(d.creditorId).iOwe.push(d);
    else if (d.creditorId === userId && d.debtorId !== userId) slot(d.debtorId).theyOwe.push(d);
  }
  return [...by.entries()]
    .map(([otherId, s]) => makePair(otherId, s.iOwe, s.theyOwe))
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.otherId.localeCompare(b.otherId));
}

/** Cặp giữa userId và otherId (rỗng nếu không còn khoản nào). */
export function pairWith(debts: readonly Debt[], userId: string, otherId: string): PairBalance {
  return pairsOf(debts, userId).find((p) => p.otherId === otherId) ?? makePair(otherId, [], []);
}

function makePair(otherId: string, iOwe: Debt[], theyOwe: Debt[]): PairBalance {
  const sum = (ds: readonly Debt[]) => ds.reduce((s, d) => s + d.amount, 0);
  const iOweTotal = sum(iOwe);
  const theyOweTotal = sum(theyOwe);
  return { otherId, iOwe, theyOwe, iOweTotal, theyOweTotal, net: theyOweTotal - iOweTotal };
}

/** Các khoản của cặp thành dòng tất toán. */
export function linesOf(p: PairBalance, bill: (billId: string) => { title: string; date: number }): SettlementLine[] {
  return [...p.iOwe, ...p.theyOwe].map((d) => lineOf(d, bill));
}

/** Kế hoạch tất toán hai người (me lập): một lần chuyển số ròng, hoặc không lần nào nếu bằng nhau. */
export function pairDraft(me: string, p: PairBalance, bill: (billId: string) => { title: string; date: number }): Draft {
  return draftOf(linesOf(p, bill), me);
}

/** Bên được trả, khi không nợ lại người kia: xác nhận đã nhận đủ các khoản người kia nợ (vd khách trả tiền mặt). */
export function planCollect(p: PairBalance): Plan {
  if (p.iOwe.length > 0) return { error: 'Hai bạn nợ qua lại: người cần trả bấm “Tôi đã chuyển” để tất toán gộp.' };
  if (p.theyOwe.length === 0) return { error: 'Không còn khoản nào giữa hai bạn.' };
  return { steps: p.theyOwe.map((d) => ({ key: d.key, billId: d.billId, debtorId: d.debtorId, from: d.status, to: 'CONFIRMED' as const })) };
}

/** Tình trạng của cả cặp nhìn từ phía mình, để gắn nhãn. pending: lần tất toán đang mở có khoản giữa hai người. */
export type PairState =
  /** Mình phải trả, chưa báo đã chuyển. */
  | 'TO_PAY'
  /** Mình đã báo chuyển / đã xác nhận, chờ người khác. */
  | 'WAITING'
  /** Người kia báo đã chuyển (hoặc cần mình đồng ý), mình cần xác nhận. */
  | 'TO_CONFIRM'
  /** Người kia còn nợ mình, chưa báo gì. */
  | 'TO_COLLECT'
  /** Có khoản bị báo chưa nhận được. */
  | 'DISPUTED'
  /** Hai bên nợ nhau bằng nhau. */
  | 'EVEN';

export function pairState(p: PairBalance, me: string, pending: Settlement | null = null): PairState {
  if (pending) {
    const step = myStep(pending, me);
    if (step === 'TO_PAY') return 'TO_PAY';
    if (step === 'TO_CONFIRM' || step === 'TO_APPROVE') return 'TO_CONFIRM';
    if (step === 'WAITING_PAYMENT') return 'TO_COLLECT';
    return 'WAITING';
  }
  if (p.net < 0) {
    if (p.iOwe.some((d) => d.status === 'DISPUTED')) return 'DISPUTED';
    return p.theyOwe.length === 0 && p.iOwe.every((d) => d.status === 'MARKED_PAID') ? 'WAITING' : 'TO_PAY';
  }
  if (p.theyOwe.some((d) => d.status === 'DISPUTED')) return 'DISPUTED';
  if (p.iOwe.length === 0 && p.theyOwe.some((d) => d.status === 'MARKED_PAID')) return 'TO_CONFIRM';
  if (p.net === 0) return 'EVEN';
  return 'TO_COLLECT';
}

/** Tổng số mình cần trả và cần thu sau khi đã bù trừ với từng người. */
export function pairTotals(pairs: readonly PairBalance[]): { toPay: number; toCollect: number } {
  let toPay = 0;
  let toCollect = 0;
  for (const p of pairs) {
    if (p.net < 0) toPay -= p.net;
    else toCollect += p.net;
  }
  return { toPay, toCollect };
}

export const PairSettlement = {
  pairsOf,
  pairWith,
  linesOf,
  pairDraft,
  planCollect,
  pairState,
  pairTotals,
};
