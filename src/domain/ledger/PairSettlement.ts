import { Money } from '../model/Money';
import { type Debt, type DebtStatus, isOpen } from '../model/types';
import { sanitize, toAscii } from '../qr/TransferContent';
import { MAX_CONTENT } from '../qr/constants';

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

/** Một khoản trong lần tất toán, kèm tên và ngày của hoá đơn để giải thích (giữ cả khi hoá đơn đổi tên). */
export interface SettlementLine {
  readonly key: string;
  readonly billId: string;
  readonly title: string;
  /** Ngày chi của hoá đơn (epoch ms). */
  readonly date: number;
  readonly debtorId: string;
  readonly creditorId: string;
  readonly amount: number;
}

export type SettlementStatus = 'MARKED_PAID' | 'CONFIRMED' | 'DISPUTED';

/**
 * Một lần tất toán gộp: fromId chuyển amount cho toId, và số đó trả hết mọi khoản trong lines theo cả hai chiều
 * (amount = tổng fromId nợ − tổng toId nợ). toId xác nhận một lần là mọi khoản trong lines thành CONFIRMED.
 */
export interface Settlement {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly amount: number;
  readonly lines: readonly SettlementLine[];
  readonly status: SettlementStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * Thao tác gộp giữa hai người:
 *  - PAY (bên nợ ròng, hoặc hai bên bằng nhau): lập một lần tất toán gồm mọi khoản hai chiều; khoản mình nợ
 *    → MARKED_PAID. Người kia nhận một thông báo có giải thích.
 *  - CONFIRM (người nhận của lần tất toán đang chờ): đã nhận tiền → mọi khoản trong lần đó → CONFIRMED.
 *  - DISPUTE (người nhận): chưa nhận được → khoản người kia đã báo chuyển → DISPUTED; phần bù trừ giữ nguyên.
 *  - COLLECT (bên được trả, khi mình không nợ lại gì, vd khách trả tiền mặt): xác nhận các khoản người kia nợ.
 */
export type PairAction = 'PAY' | 'CONFIRM' | 'DISPUTE' | 'COLLECT';

/** Một khoản đổi trạng thái. */
export interface PairStep {
  readonly key: string;
  readonly billId: string;
  readonly debtorId: string;
  readonly from: DebtStatus;
  readonly to: DebtStatus;
}

export type Plan = { readonly steps: PairStep[] } | { readonly error: string };

/** Số hoá đơn tối đa trong một lần tất toán (rules tra tối đa 20 tài liệu mỗi lần ghi). */
export const MAX_SETTLEMENT_BILLS = 15;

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

/** Các khoản của cặp thành dòng tất toán: khoản mình nợ trước, rồi khoản người kia nợ; trong mỗi nhóm theo ngày. */
export function linesOf(p: PairBalance, bill: (billId: string) => { title: string; date: number }): SettlementLine[] {
  const line = (d: Debt): SettlementLine => {
    const b = bill(d.billId);
    return { key: d.key, billId: d.billId, title: b.title, date: b.date, debtorId: d.debtorId, creditorId: d.creditorId, amount: d.amount };
  };
  const byDate = (a: SettlementLine, b: SettlementLine) => a.date - b.date || a.key.localeCompare(b.key);
  return [...p.iOwe.map(line).sort(byDate), ...p.theyOwe.map(line).sort(byDate)];
}

/**
 * Lập lần tất toán khi mình (me) là bên trả. Trả số tiền chuyển và các khoản của mình chuyển MARKED_PAID.
 * Lỗi khi người kia mới là bên phải trả, hoặc người kia đã báo trả riêng một khoản (tránh trừ hai lần).
 */
export function planPay(p: PairBalance, me: string): Plan & { amount?: number } {
  if (p.iOwe.length === 0 && p.theyOwe.length === 0) return { error: 'Không còn khoản nào giữa hai bạn.' };
  if (p.net > 0) return { error: 'Người kia mới là bên cần trả. Chờ họ chuyển hoặc gửi nhắc.' };
  const early = p.theyOwe.find((d) => d.status === 'MARKED_PAID');
  if (early) return { error: 'Người kia đã báo trả riêng một khoản cho bạn. Xác nhận hoặc báo chưa nhận khoản đó trước rồi mới tất toán gộp.' };
  if (new Set([...p.iOwe, ...p.theyOwe].map((d) => d.billId)).size > MAX_SETTLEMENT_BILLS) {
    return { error: `Hai bạn còn hơn ${MAX_SETTLEMENT_BILLS} hoá đơn chưa xong. Trả riêng bớt vài khoản rồi tất toán phần còn lại.` };
  }
  const steps: PairStep[] = [];
  for (const d of p.iOwe) {
    if (d.debtorId !== me) continue;
    if (d.status === 'PENDING' || d.status === 'DISPUTED') {
      steps.push({ key: d.key, billId: d.billId, debtorId: d.debtorId, from: d.status, to: 'MARKED_PAID' });
    }
  }
  return { steps, amount: -p.net || 0 }; // || 0: tránh -0 (Firestore lưu thành số thực, rules đòi số nguyên)
}

/**
 * Người nhận (me = s.toId) xác nhận đã nhận: mọi khoản trong lần tất toán thành CONFIRMED.
 * current: trạng thái và số tiền hiện tại của từng khoản. Khoản đã đổi (hoá đơn bị sửa, trả riêng) thì không
 * xác nhận gộp được nữa vì số tiền chuyển không còn khớp.
 */
export function planConfirm(s: Settlement, me: string, current: (key: string) => Debt | undefined): Plan {
  if (s.toId !== me) return { error: 'Chỉ người nhận tiền xác nhận được.' };
  if (s.status !== 'MARKED_PAID') return { error: 'Lần tất toán này đã xử lý rồi.' };
  const steps: PairStep[] = [];
  for (const l of s.lines) {
    const d = current(l.key);
    if (!d || d.amount !== l.amount) return { error: changed(l) };
    if (d.status === 'CONFIRMED') continue; // đã xong theo cách khác, không cần ghi lại
    // Khoản người trả nợ mình phải đang "đã báo chuyển"; khoản mình nợ (bù trừ) phải chưa báo trả riêng.
    const ok = l.creditorId === me ? d.status === 'MARKED_PAID' : d.status === 'PENDING' || d.status === 'DISPUTED';
    if (!ok) return { error: changed(l) };
    steps.push({ key: l.key, billId: l.billId, debtorId: l.debtorId, from: d.status, to: 'CONFIRMED' });
  }
  return { steps };
}

function changed(l: SettlementLine): string {
  return `Khoản “${l.title}” đã thay đổi sau khi lập lần tất toán này (hoá đơn bị sửa hoặc đã trả riêng). Bấm “Chưa nhận được” nếu số tiền không khớp, rồi nhờ người kia tất toán lại.`;
}

/** Người nhận báo chưa nhận được: các khoản người trả đã báo chuyển → DISPUTED. */
export function planDispute(s: Settlement, me: string, current: (key: string) => Debt | undefined): Plan {
  if (s.toId !== me) return { error: 'Chỉ người nhận tiền báo được.' };
  if (s.status !== 'MARKED_PAID') return { error: 'Lần tất toán này đã xử lý rồi.' };
  const steps: PairStep[] = [];
  for (const l of s.lines) {
    if (l.creditorId !== me) continue;
    const d = current(l.key);
    if (d?.status === 'MARKED_PAID') steps.push({ key: l.key, billId: l.billId, debtorId: l.debtorId, from: 'MARKED_PAID', to: 'DISPUTED' });
  }
  return { steps };
}

/** Bên được trả, khi không nợ lại người kia: xác nhận đã nhận đủ các khoản người kia nợ (vd khách trả tiền mặt). */
export function planCollect(p: PairBalance): Plan {
  if (p.iOwe.length > 0) return { error: 'Hai bạn nợ qua lại: người cần trả bấm “Tôi đã chuyển” để tất toán gộp.' };
  if (p.theyOwe.length === 0) return { error: 'Không còn khoản nào giữa hai bạn.' };
  return { steps: p.theyOwe.map((d) => ({ key: d.key, billId: d.billId, debtorId: d.debtorId, from: d.status, to: 'CONFIRMED' as const })) };
}

/** Giải thích một lần tất toán: ai nợ ai những khoản nào, trừ ra sao. */
export interface Explanation {
  readonly fromOwes: readonly SettlementLine[];
  readonly toOwes: readonly SettlementLine[];
  readonly fromTotal: number;
  readonly toTotal: number;
  readonly amount: number;
  readonly billCount: number;
  /** Bản chữ để gửi qua Zalo, Messenger… */
  readonly text: string;
  /** Một câu ngắn cho thông báo. */
  readonly summary: string;
}

export function explain(
  s: { fromId: string; toId: string; lines: readonly SettlementLine[] },
  name: (id: string) => string,
): Explanation {
  const fromOwes = s.lines.filter((l) => l.debtorId === s.fromId);
  const toOwes = s.lines.filter((l) => l.debtorId === s.toId);
  const total = (ls: readonly SettlementLine[]) => ls.reduce((t, l) => t + l.amount, 0);
  const fromTotal = total(fromOwes);
  const toTotal = total(toOwes);
  const amount = fromTotal - toTotal;
  const billCount = new Set(s.lines.map((l) => l.billId)).size;
  const A = name(s.fromId);
  const B = name(s.toId);
  const item = (l: SettlementLine) => `- ${l.title} (${dayMonth(l.date)}): ${Money.format(l.amount)}`;
  const parts = [`Tất toán giữa ${A} và ${B}`];
  if (fromOwes.length > 0) parts.push(`${A} nợ ${B} ${Money.format(fromTotal)}:`, ...fromOwes.map(item));
  if (toOwes.length > 0) parts.push(`${B} nợ ${A} ${Money.format(toTotal)}:`, ...toOwes.map(item));
  if (toOwes.length > 0 && fromOwes.length > 0) {
    parts.push(`Bù trừ: ${Money.format(fromTotal)} − ${Money.format(toTotal)} = ${Money.format(amount)}`);
  }
  parts.push(
    amount > 0
      ? `→ ${A} chuyển ${B} ${Money.format(amount)} là xong cả ${billCount} hoá đơn.`
      : `→ Hai bên nợ nhau bằng nhau, không cần chuyển tiền; xong cả ${billCount} hoá đơn.`,
  );
  const titles = (ls: readonly SettlementLine[]) => shortList(ls.map((l) => l.title));
  const summary =
    toOwes.length > 0 && fromOwes.length > 0
      ? `${A} nợ ${B} ${Money.format(fromTotal)} (${titles(fromOwes)}) − ${B} nợ ${A} ${Money.format(toTotal)} (${titles(toOwes)}) = ${Money.format(amount)}`
      : `${A} nợ ${B} ${Money.format(fromTotal)} (${titles(fromOwes)})`;
  return { fromOwes, toOwes, fromTotal, toTotal, amount, billCount, text: parts.join('\n'), summary };
}

function shortList(xs: readonly string[], max = 4): string {
  const uniq = [...new Set(xs)];
  return uniq.length <= max ? uniq.join(', ') : `${uniq.slice(0, max).join(', ')} và ${uniq.length - max} hoá đơn khác`;
}

function dayMonth(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}`;
}

/**
 * Nội dung chuyển khoản (tối đa 25 ký tự theo chuẩn VietQR): tên các hoá đơn hai chiều nếu vừa,
 * vd "CB XE CA PHE TRU LAU"; không vừa thì "CB TT 3 HD DAT".
 */
export function transferMemo(
  s: { fromId: string; toId: string; lines: readonly SettlementLine[] },
  fromName: string,
): string {
  const words = (ls: readonly SettlementLine[]) => [...new Set(ls.map((l) => toAscii(l.title)))].join(' ');
  const mine = words(s.lines.filter((l) => l.debtorId === s.fromId));
  const theirs = words(s.lines.filter((l) => l.debtorId === s.toId));
  const full = theirs ? `CB ${mine} TRU ${theirs}` : `CB ${mine}`;
  const clean = (x: string) => sanitize(x.length > 200 ? x.substring(0, 200) : x);
  const untrimmed = toAscii(full).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/ +/g, ' ').trim();
  if (untrimmed.length <= MAX_CONTENT) return clean(full);
  const bills = new Set(s.lines.map((l) => l.billId)).size;
  return clean(`CB TT ${bills} HD ${fromName}`);
}

/** Tình trạng của cả cặp nhìn từ phía mình, để gắn nhãn. pending: lần tất toán đang chờ giữa hai người. */
export type PairState =
  /** Mình phải trả, chưa báo đã chuyển. */
  | 'TO_PAY'
  /** Mình đã báo chuyển, chờ người kia xác nhận. */
  | 'WAITING'
  /** Người kia báo đã chuyển, mình cần xác nhận. */
  | 'TO_CONFIRM'
  /** Người kia còn nợ mình, chưa báo gì. */
  | 'TO_COLLECT'
  /** Có khoản bị báo chưa nhận được. */
  | 'DISPUTED'
  /** Hai bên nợ nhau bằng nhau. */
  | 'EVEN';

export function pairState(p: PairBalance, me: string, pending: Settlement | null = null): PairState {
  if (pending) return pending.fromId === me ? 'WAITING' : 'TO_CONFIRM';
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

/** Lần tất toán đang chờ xác nhận giữa a và b (mới nhất), nếu có. */
export function pendingBetween(all: readonly Settlement[], a: string, b: string): Settlement | null {
  let best: Settlement | null = null;
  for (const s of all) {
    if (s.status !== 'MARKED_PAID') continue;
    const between = (s.fromId === a && s.toId === b) || (s.fromId === b && s.toId === a);
    if (between && (!best || s.createdAt > best.createdAt)) best = s;
  }
  return best;
}

export function parseSettlementStatus(x: unknown): SettlementStatus | undefined {
  return x === 'MARKED_PAID' || x === 'CONFIRMED' || x === 'DISPUTED' ? x : undefined;
}

export const PairSettlement = {
  pairsOf,
  pairWith,
  linesOf,
  planPay,
  planConfirm,
  planDispute,
  planCollect,
  explain,
  transferMemo,
  pairState,
  pairTotals,
  pendingBetween,
};
