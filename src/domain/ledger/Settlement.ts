import { Money } from '../model/Money';
import { type Debt, isOpen } from '../model/types';
import { sanitize, toAscii } from '../qr/TransferContent';
import { MAX_CONTENT } from '../qr/constants';

/**
 * Tất toán: gộp các khoản còn mở giữa một nhóm người (qua mọi hoá đơn, kể cả khi họ không chung hoá đơn nào,
 * vd A nợ B, B nợ C, C nợ A) rồi tính số lần chuyển ít nhất. Hai người là trường hợp riêng của nhóm.
 *
 * Không khoản nào đổi trạng thái cho tới khi mọi người trong nhóm bấm xác nhận một lần:
 *   - người phải chuyển: "Tôi đã chuyển" (sau khi chuyển hết các lần của mình),
 *   - người được nhận: "Đã nhận đủ",
 *   - người không chuyển, không nhận (nợ và được nợ bằng nhau): "Đồng ý".
 * Người xác nhận cuối cùng đóng mọi khoản trong lần tất toán (CONFIRMED) trong cùng một lần ghi.
 * Ai cũng huỷ được khi chưa xong (vd "Chưa nhận được"); huỷ thì không khoản nào thay đổi.
 */

/** Một khoản trong lần tất toán, kèm tên và ngày hoá đơn để giải thích (người ngoài hoá đơn cũng đọc được). */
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

export interface Transfer {
  readonly from: string;
  readonly to: string;
  readonly amount: number;
}

export type SettlementStatus = 'OPEN' | 'CONFIRMED' | 'CANCELLED';
export type CancelReason = 'CANCELLED' | 'NOT_RECEIVED';

/** Kế hoạch tất toán trước khi lưu. */
export interface Draft {
  readonly memberIds: readonly string[];
  readonly lines: readonly SettlementLine[];
  readonly transfers: readonly Transfer[];
}

export interface Settlement extends Draft {
  readonly id: string;
  readonly createdBy: string;
  readonly approvedBy: readonly string[];
  readonly status: SettlementStatus;
  readonly cancelledBy: string | null;
  readonly cancelReason: CancelReason | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Tối đa trong một lần tất toán: rules tra tối đa 20 tài liệu mỗi lần ghi (mỗi hoá đơn một lần). */
export const MAX_SETTLEMENT_BILLS = 15;
export const MAX_SETTLEMENT_MEMBERS = 8;

export function isGuestId(id: string): boolean {
  return id.startsWith('guest-');
}

export function lineOf(d: Debt, bill: (billId: string) => { title: string; date: number }): SettlementLine {
  const b = bill(d.billId);
  return { key: d.key, billId: d.billId, title: b.title, date: b.date, debtorId: d.debtorId, creditorId: d.creditorId, amount: d.amount };
}

/** Số dư của từng người trên các khoản: > 0 là được nhận, < 0 là phải trả. */
export function netsOf(lines: readonly SettlementLine[]): Map<string, number> {
  const nets = new Map<string, number>();
  const add = (id: string, v: number) => nets.set(id, (nets.get(id) ?? 0) + v);
  for (const l of lines) {
    add(l.creditorId, l.amount);
    add(l.debtorId, -l.amount);
  }
  return nets;
}

/**
 * Ít lần chuyển nhất (gần đúng, tham lam): người phải trả nhiều nhất chuyển cho người được nhận nhiều nhất,
 * lặp lại tới khi hết. Tối đa n − 1 lần chuyển. Thứ tự cố định để mọi máy tính ra cùng một kết quả.
 */
export function minTransfers(nets: ReadonlyMap<string, number>): Transfer[] {
  const pay = [...nets].filter(([, v]) => v < 0).map(([id, v]) => ({ id, left: -v }));
  const get = [...nets].filter(([, v]) => v > 0).map(([id, v]) => ({ id, left: v }));
  const order = (a: { id: string; left: number }, b: { id: string; left: number }) => b.left - a.left || a.id.localeCompare(b.id);
  const out: Transfer[] = [];
  while (pay.length > 0 && get.length > 0) {
    pay.sort(order);
    get.sort(order);
    const p = pay[0];
    const g = get[0];
    const amount = Math.min(p.left, g.left);
    out.push({ from: p.id, to: g.id, amount });
    p.left -= amount;
    g.left -= amount;
    if (p.left === 0) pay.shift();
    if (g.left === 0) get.shift();
  }
  return out;
}

/** Kế hoạch từ các khoản: thành viên (người tạo trước), số lần chuyển ít nhất. */
export function draftOf(lines: readonly SettlementLine[], first: string): Draft {
  const ids = new Set<string>([first]);
  for (const l of lines) {
    ids.add(l.debtorId);
    ids.add(l.creditorId);
  }
  const sorted = [...lines].sort((a, b) => a.date - b.date || a.key.localeCompare(b.key));
  return { memberIds: [...ids], lines: sorted, transfers: minTransfers(netsOf(sorted)) };
}

/**
 * Chọn các khoản cho lần tất toán chung do me lập:
 *  - mọi khoản còn mở của me (trừ khoản với khách: khách không xác nhận được),
 *  - với người me nợ (X): các khoản X nợ người khác, vì me có thể trả thẳng cho chủ nợ của X;
 *  - với người nợ me (Y): các khoản người khác nợ Y, vì con nợ của Y có thể trả thẳng cho me.
 * Thêm lần lượt theo người có số lớn trước, dừng khi chạm giới hạn số người / số hoá đơn.
 * others: các khoản còn mở mà từng người me có nợ qua lại chia sẻ (debtSummaries), chưa kiểm.
 */
export function circleLines(
  me: string,
  mine: readonly SettlementLine[],
  others: ReadonlyMap<string, readonly SettlementLine[]>,
): SettlementLine[] {
  const ok = (l: SettlementLine) => !isGuestId(l.debtorId) && !isGuestId(l.creditorId) && l.amount > 0 && l.debtorId !== l.creditorId;
  const picked = new Map<string, SettlementLine>();
  for (const l of mine) if (ok(l) && (l.debtorId === me || l.creditorId === me)) picked.set(l.key, l);
  const fits = (extra: readonly SettlementLine[]) => {
    const all = [...picked.values(), ...extra];
    const people = new Set(all.flatMap((l) => [l.debtorId, l.creditorId]));
    return people.size <= MAX_SETTLEMENT_MEMBERS && new Set(all.map((l) => l.billId)).size <= MAX_SETTLEMENT_BILLS;
  };
  // Người có nợ qua lại với me, số lớn trước
  const weight = new Map<string, number>();
  for (const l of picked.values()) {
    const other = l.debtorId === me ? l.creditorId : l.debtorId;
    weight.set(other, (weight.get(other) ?? 0) + l.amount);
  }
  const owesMe = new Set([...picked.values()].filter((l) => l.creditorId === me).map((l) => l.debtorId));
  const iOwe = new Set([...picked.values()].filter((l) => l.debtorId === me).map((l) => l.creditorId));
  for (const x of [...weight.keys()].sort((a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0) || a.localeCompare(b))) {
    const theirs = (others.get(x) ?? []).filter((l) => ok(l) && !picked.has(l.key) && l.debtorId !== me && l.creditorId !== me);
    const extra = theirs.filter((l) => (iOwe.has(x) && l.debtorId === x) || (owesMe.has(x) && l.creditorId === x));
    if (extra.length > 0 && fits(extra)) for (const l of extra) picked.set(l.key, l);
  }
  return [...picked.values()];
}

/** Số lần chuyển nếu mỗi cặp tự trả nhau (đã bù trừ hai chiều trong cặp). */
export function pairwiseTransferCount(lines: readonly SettlementLine[]): number {
  const by = new Map<string, number>();
  for (const l of lines) {
    const [a, b] = l.debtorId < l.creditorId ? [l.debtorId, l.creditorId] : [l.creditorId, l.debtorId];
    const k = `${a}|${b}`;
    by.set(k, (by.get(k) ?? 0) + (l.debtorId === a ? l.amount : -l.amount));
  }
  return [...by.values()].filter((v) => v !== 0).length;
}

/** Lần tất toán chung có đáng lập không: từ 3 người trở lên và ít lần chuyển hơn từng cặp tự trả. */
export function worthIt(d: Draft): boolean {
  return d.memberIds.length >= 3 && d.transfers.length < pairwiseTransferCount(d.lines);
}

/**
 * Kiểm tra trước khi me xác nhận (hoặc lập): mọi khoản có me đúng với sổ của me (còn mở, đúng số tiền),
 * và số me chuyển / nhận đúng bằng số dư của me trên các khoản. Mỗi người kiểm phần của mình nên cả kế hoạch
 * đúng khi ai cũng đã xác nhận. Trả câu lỗi, hoặc null nếu ổn.
 */
export function verifyFor(d: Draft, me: string, mine: (key: string) => Debt | undefined): string | null {
  if (!d.memberIds.includes(me)) return 'Bạn không ở trong lần tất toán này.';
  const members = new Set(d.memberIds);
  for (const l of d.lines) {
    if (!members.has(l.debtorId) || !members.has(l.creditorId) || l.amount <= 0) return 'Lần tất toán có khoản không hợp lệ.';
    if (l.debtorId !== me && l.creditorId !== me) continue;
    const cur = mine(l.key);
    if (!cur || cur.amount !== l.amount || cur.debtorId !== l.debtorId || cur.creditorId !== l.creditorId) {
      return `Khoản “${l.title}” không còn khớp với hoá đơn (đã sửa hoặc xoá). Huỷ lần này rồi lập lại.`;
    }
    if (!isOpen(cur.status)) return `Khoản “${l.title}” đã xong rồi. Huỷ lần này rồi lập lại.`;
  }
  for (const t of d.transfers) {
    if (!members.has(t.from) || !members.has(t.to) || t.from === t.to || !Number.isSafeInteger(t.amount) || t.amount <= 0) {
      return 'Lần tất toán có lần chuyển không hợp lệ.';
    }
  }
  const net = netsOf(d.lines).get(me) ?? 0;
  const flow = d.transfers.reduce((s, t) => s + (t.to === me ? t.amount : 0) - (t.from === me ? t.amount : 0), 0);
  if (net !== flow) return 'Số tiền chuyển không khớp với các khoản của bạn. Huỷ lần này rồi lập lại.';
  return null;
}

export type Role = 'PAYER' | 'RECEIVER' | 'NEUTRAL';

export function roleOf(d: Draft, me: string): Role {
  if (d.transfers.some((t) => t.from === me)) return 'PAYER';
  if (d.transfers.some((t) => t.to === me)) return 'RECEIVER';
  return 'NEUTRAL';
}

/** Việc của me trong lần tất toán. */
export type MyStep =
  /** Phải chuyển, chưa bấm "Tôi đã chuyển". */
  | 'TO_PAY'
  /** Được nhận, người chuyển đã báo đủ: cần bấm "Đã nhận đủ". */
  | 'TO_CONFIRM'
  /** Được nhận, còn người chưa báo chuyển. */
  | 'WAITING_PAYMENT'
  /** Không chuyển, không nhận: cần bấm "Đồng ý". */
  | 'TO_APPROVE'
  /** Mình đã xác nhận, chờ người khác. */
  | 'WAITING'
  | 'DONE'
  | 'CANCELLED';

export function myStep(s: Settlement, me: string): MyStep {
  if (s.status === 'CONFIRMED') return 'DONE';
  if (s.status === 'CANCELLED') return 'CANCELLED';
  if (s.approvedBy.includes(me)) return 'WAITING';
  const role = roleOf(s, me);
  if (role === 'PAYER') return 'TO_PAY';
  if (role === 'NEUTRAL') return 'TO_APPROVE';
  const payers = s.transfers.filter((t) => t.to === me).map((t) => t.from);
  return payers.every((p) => s.approvedBy.includes(p)) ? 'TO_CONFIRM' : 'WAITING_PAYMENT';
}

/** Phần của một người: phải chuyển cho ai, được nhận từ ai, số dư. */
export function partOf(d: Draft, id: string): { out: Transfer[]; in: Transfer[]; net: number; owes: SettlementLine[]; owed: SettlementLine[] } {
  return {
    out: d.transfers.filter((t) => t.from === id),
    in: d.transfers.filter((t) => t.to === id),
    net: netsOf(d.lines).get(id) ?? 0,
    owes: d.lines.filter((l) => l.debtorId === id),
    owed: d.lines.filter((l) => l.creditorId === id),
  };
}

export interface Explanation {
  readonly billCount: number;
  /** Bản chữ để gửi qua Zalo, Messenger… */
  readonly text: string;
  /** Một câu ngắn cho thông báo. */
  readonly summary: string;
}

/** Giải thích: các khoản được gộp, số dư từng người, các lần chuyển. Hai người thì viết gọn dạng bù trừ. */
export function explain(d: Draft, name: (id: string) => string): Explanation {
  const billCount = new Set(d.lines.map((l) => l.billId)).size;
  const total = (ls: readonly SettlementLine[]) => ls.reduce((t, l) => t + l.amount, 0);
  const item = (l: SettlementLine) => `- ${l.title} (${dayMonth(l.date)}): ${Money.format(l.amount)}`;
  const titles = (ls: readonly SettlementLine[]) => shortList(ls.map((l) => l.title));

  if (d.memberIds.length === 2) {
    // Người chuyển trước (hoặc người lập nếu bằng nhau)
    const [a, b] = d.transfers[0] ? [d.transfers[0].from, d.transfers[0].to] : d.memberIds;
    const aOwes = d.lines.filter((l) => l.debtorId === a);
    const bOwes = d.lines.filter((l) => l.debtorId === b);
    const A = name(a);
    const B = name(b);
    const amount = total(aOwes) - total(bOwes);
    const parts = [`Tất toán giữa ${A} và ${B}`];
    if (aOwes.length > 0) parts.push(`${A} nợ ${B} ${Money.format(total(aOwes))}:`, ...aOwes.map(item));
    if (bOwes.length > 0) parts.push(`${B} nợ ${A} ${Money.format(total(bOwes))}:`, ...bOwes.map(item));
    if (aOwes.length > 0 && bOwes.length > 0) {
      parts.push(`Bù trừ: ${Money.format(total(aOwes))} − ${Money.format(total(bOwes))} = ${Money.format(amount)}`);
    }
    parts.push(
      amount > 0
        ? `→ ${A} chuyển ${B} ${Money.format(amount)} là xong cả ${billCount} hoá đơn.`
        : `→ Hai bên nợ nhau bằng nhau, không cần chuyển tiền; xong cả ${billCount} hoá đơn.`,
    );
    const summary =
      aOwes.length > 0 && bOwes.length > 0
        ? `${A} nợ ${B} ${Money.format(total(aOwes))} (${titles(aOwes)}) − ${B} nợ ${A} ${Money.format(total(bOwes))} (${titles(bOwes)}) = ${Money.format(amount)}`
        : `${A} nợ ${B} ${Money.format(total(aOwes))} (${titles(aOwes)})`;
    return { billCount, text: parts.join('\n'), summary };
  }

  const nets = netsOf(d.lines);
  const people = d.memberIds.map(name);
  const parts = [`Tất toán chung giữa ${people.join(', ')} (${billCount} hoá đơn)`, 'Các khoản:'];
  for (const l of d.lines) parts.push(`- ${name(l.debtorId)} nợ ${name(l.creditorId)} ${Money.format(l.amount)} · ${l.title} (${dayMonth(l.date)})`);
  parts.push('Sau khi bù trừ:');
  for (const id of d.memberIds) {
    const n = nets.get(id) ?? 0;
    parts.push(`- ${name(id)}: ${n > 0 ? `được nhận ${Money.format(n)}` : n < 0 ? `phải trả ${Money.format(-n)}` : 'không nợ ai'}`);
  }
  parts.push('Cần chuyển:');
  if (d.transfers.length === 0) parts.push('- Không ai cần chuyển tiền.');
  for (const t of d.transfers) parts.push(`- ${name(t.from)} chuyển ${name(t.to)} ${Money.format(t.amount)}`);
  parts.push(`→ Xong cả ${billCount} hoá đơn khi mọi người bấm xác nhận.`);
  const summary =
    d.transfers.length === 0
      ? `${d.lines.length} khoản giữa ${people.join(', ')} bù trừ hết, không ai cần chuyển tiền`
      : `${d.lines.length} khoản giữa ${people.join(', ')} gộp còn ${d.transfers.length} lần chuyển`;
  return { billCount, text: parts.join('\n'), summary };
}

/** Câu riêng cho từng người: phải chuyển cho ai, được nhận từ ai, hay chỉ cần đồng ý. */
export function partSentence(d: Draft, id: string, name: (id: string) => string): string {
  const p = partOf(d, id);
  const list = (ts: Transfer[], who: (t: Transfer) => string) => ts.map((t) => `${who(t)} ${Money.format(t.amount)}`).join(', ');
  if (p.out.length > 0) return `bạn cần chuyển ${list(p.out, (t) => name(t.to))}`;
  if (p.in.length > 0) return `bạn sẽ nhận ${list(p.in, (t) => `từ ${name(t.from)}`)}`;
  return 'bạn không cần chuyển gì, chỉ cần bấm Đồng ý';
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
 * Nội dung chuyển khoản (tối đa 25 ký tự theo chuẩn VietQR).
 * Hai người: tên các hoá đơn hai chiều nếu vừa, vd "CB XE CA PHE TRU LAU"; không vừa thì "CB TT 3 HD DAT".
 * Nhiều người: "CB TT <mã lần tất toán> <tên người chuyển>", để người nhận đối chiếu với bảng trong app.
 */
export function transferMemo(d: Draft, t: Transfer, fromName: string, settlementId: string | null): string {
  const bills = new Set(d.lines.map((l) => l.billId)).size;
  if (d.memberIds.length === 2) {
    const words = (ls: readonly SettlementLine[]) => [...new Set(ls.map((l) => toAscii(l.title)))].join(' ');
    const mine = words(d.lines.filter((l) => l.debtorId === t.from));
    const theirs = words(d.lines.filter((l) => l.debtorId === t.to));
    const full = theirs ? `CB ${mine} TRU ${theirs}` : `CB ${mine}`;
    const plain = toAscii(full).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/ +/g, ' ').trim();
    if (plain.length <= MAX_CONTENT) return sanitize(full);
    return sanitize(`CB TT ${bills} HD ${fromName}`);
  }
  const code = settlementId ? settlementCode(settlementId) : '';
  return sanitize(`CB TT ${code} ${fromName}`.replace(/ +/g, ' '));
}

/** Mã ngắn của lần tất toán (4 ký tự cuối của id, viết hoa) để ghi vào nội dung chuyển khoản. */
export function settlementCode(id: string): string {
  return id.replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase();
}

/** Lần tất toán đang mở có chứa khoản giữa a và b (mới nhất), nếu có. */
export function openBetween(all: readonly Settlement[], a: string, b: string): Settlement | null {
  let best: Settlement | null = null;
  for (const s of all) {
    if (s.status !== 'OPEN') continue;
    const has = s.lines.some((l) => (l.debtorId === a && l.creditorId === b) || (l.debtorId === b && l.creditorId === a));
    if (has && (!best || s.createdAt > best.createdAt)) best = s;
  }
  return best;
}

export function parseSettlementStatus(x: unknown): SettlementStatus | undefined {
  return x === 'OPEN' || x === 'CONFIRMED' || x === 'CANCELLED' ? x : undefined;
}

export function parseCancelReason(x: unknown): CancelReason | null {
  return x === 'CANCELLED' || x === 'NOT_RECEIVED' ? x : null;
}

export const Settlements = {
  lineOf,
  netsOf,
  minTransfers,
  draftOf,
  circleLines,
  pairwiseTransferCount,
  worthIt,
  verifyFor,
  roleOf,
  myStep,
  partOf,
  explain,
  partSentence,
  transferMemo,
  settlementCode,
  openBetween,
};
