import { type Debt, type DebtStatus, isOpen } from '../model/types';
import { type Action, canApply } from './PaymentStateMachine';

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

/**
 * Thao tác gộp cho cả cặp, mỗi khoản vẫn đi đúng máy trạng thái (PaymentStateMachine):
 *  - PAY (bên phải trả, net ≤ 0): mọi khoản mình nợ đang chưa trả / bị báo chưa nhận → MARKED_PAID.
 *  - SETTLE (bên được trả, net ≥ 0): mọi khoản người kia nợ mình → CONFIRMED (đã nhận số ròng);
 *    các khoản mình nợ người kia → MARKED_PAID (đã trả bằng bù trừ, người kia xác nhận sau).
 *    Với khách (không có tài khoản, không xác nhận được) thì không bù trừ: chỉ xác nhận phần nhận.
 *  - DISPUTE (bên được trả): các khoản người kia báo đã chuyển → DISPUTED.
 * Không ai tự xác nhận khoản mà mình là người nợ: phần bù trừ luôn chờ người kia xác nhận.
 */
export type PairAction = 'PAY' | 'SETTLE' | 'DISPUTE';

export interface PairStep {
  readonly debt: Debt;
  readonly action: Action;
  readonly from: DebtStatus;
  readonly to: DebtStatus;
}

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

/** Các bước đổi trạng thái của một thao tác gộp. Rỗng nghĩa là không có gì để làm. */
export function planPairAction(p: PairBalance, action: PairAction, opts: { offset: boolean } = { offset: true }): PairStep[] {
  const steps: PairStep[] = [];
  const add = (d: Debt, a: Action, role: 'DEBTOR' | 'CREDITOR') => {
    if (canApply(d.status, a, role)) steps.push({ debt: d, action: a, from: d.status, to: target(a) });
  };
  switch (action) {
    case 'PAY':
      if (p.net > 0) return [];
      for (const d of p.iOwe) add(d, 'MARK_PAID', 'DEBTOR');
      break;
    case 'SETTLE':
      if (p.net < 0) return [];
      for (const d of p.theyOwe) add(d, 'CONFIRM', 'CREDITOR');
      if (opts.offset) for (const d of p.iOwe) add(d, 'MARK_PAID', 'DEBTOR');
      break;
    case 'DISPUTE':
      if (p.net < 0) return [];
      for (const d of p.theyOwe) if (d.status === 'MARKED_PAID') add(d, 'DISPUTE', 'CREDITOR');
      break;
  }
  return steps;
}

function target(a: Action): DebtStatus {
  return a === 'MARK_PAID' ? 'MARKED_PAID' : a === 'CONFIRM' ? 'CONFIRMED' : 'DISPUTED';
}

/** Tình trạng của cả cặp nhìn từ phía mình, để gắn nhãn. */
export type PairState =
  /** Mình phải trả, chưa báo đã chuyển. */
  | 'TO_PAY'
  /** Mình đã báo chuyển hết, chờ người kia xác nhận. */
  | 'WAITING'
  /** Người kia báo đã trả (hoặc bù trừ), mình cần xác nhận. */
  | 'TO_CONFIRM'
  /** Người kia còn nợ mình, chưa báo gì. */
  | 'TO_COLLECT'
  /** Có khoản bị báo chưa nhận được. */
  | 'DISPUTED'
  /** Hai bên nợ nhau bằng nhau. */
  | 'EVEN';

export function pairState(p: PairBalance): PairState {
  if (p.net < 0) {
    if (p.iOwe.some((d) => d.status === 'DISPUTED')) return 'DISPUTED';
    return p.iOwe.every((d) => d.status === 'MARKED_PAID') ? 'WAITING' : 'TO_PAY';
  }
  if (p.theyOwe.some((d) => d.status === 'MARKED_PAID')) return 'TO_CONFIRM';
  if (p.theyOwe.some((d) => d.status === 'DISPUTED')) return 'DISPUTED';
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

export const PairSettlement = { pairsOf, pairWith, planPairAction, pairState, pairTotals };
