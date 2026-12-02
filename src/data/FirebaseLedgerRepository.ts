import {
  type DocumentReference,
  type Firestore,
  type Transaction,
  collection,
  disableNetwork,
  doc,
  enableNetwork,
  getDoc,
  getDocs,
  query,
  runTransaction,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  type Action,
  BillSpec,
  Ledger,
  type PairAction,
  PairSettlement,
  type PairStep,
  type Plan,
  type Settlement,
  type DebtStatus,
  Money,
  PaymentStateMachine,
  type PaymentTarget,
  PhoneNumber,
  SplitEngine,
  debtKeyOf,
  parseDebtStatus,
  splitDebtKey,
} from '@/domain';
import type { AppSnapshot } from './AppSnapshot';
import { billFrom, settlementFrom, statusFrom, userFrom } from './docs';
import { type BillInput, LedgerError, type LedgerRepository, type Unsubscribe } from './LedgerRepository';
import { colorIndexFor, toBill, toSettlement } from './mappers';
import type { BillRecord, DebtStatusRecord, UserRecord } from './records';
import { watchSnapshot } from './watchSnapshot';

/** Giới hạn một lần ghi (batch Firestore tối đa 500 thao tác; giữ nhỏ cho nhanh). */
const MAX_FRIENDS_PER_CALL = 100;
/** Số người tối đa trong một hoá đơn (khớp firestore.rules). */
export const MAX_BILL_PEOPLE = 50;

function fail(message: string): never {
  throw new LedgerError(message);
}

/** Một thông báo chờ ghi vào inbox/. */
interface Notice {
  to: string;
  message: string;
  billId?: string | null;
  debtKey?: string | null;
}

/**
 * Hiện thực LedgerRepository trên Firestore. Không có nhóm: mỗi hoá đơn tự mang danh sách người
 * (memberIds) để truy vấn và để rules kiểm quyền. Mỗi thao tác ghi dùng một batch hoặc transaction
 * nên không để lại dữ liệu nửa vời.
 */
export class FirebaseLedgerRepository implements LedgerRepository {
  private readonly db: Firestore;
  private readonly now: () => number;

  constructor(db: Firestore, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  // ---------------------------------------------------------------- tham chiếu và đọc

  private ref(path: string, id: string): DocumentReference {
    return doc(this.db, path, id);
  }

  private async userNow(id: string): Promise<UserRecord | null> {
    const s = await getDoc(this.ref('users', id));
    return s.exists() ? userFrom(s) : null;
  }

  private async nameOf(id: string): Promise<string> {
    return (await this.userNow(id))?.name ?? '?';
  }

  private async billNow(id: string): Promise<BillRecord | null> {
    const s = await getDoc(this.ref('bills', id));
    return s.exists() ? billFrom(s) : null;
  }

  private async statusesOfBillNow(billId: string): Promise<DebtStatusRecord[]> {
    const q = await getDocs(query(collection(this.db, 'debtStatuses'), where('billId', '==', billId)));
    return q.docs.map(statusFrom);
  }

  /** Dựng thông báo gửi tới tài khoản thật. Khách không có app nên không nhận thông báo trong app. */
  private async inboxDocs(from: string, notices: readonly Notice[]) {
    const out: { ref: DocumentReference; data: Record<string, unknown> }[] = [];
    const guestCache = new Map<string, boolean>();
    for (const n of notices) {
      if (!guestCache.has(n.to)) {
        const u = await this.userNow(n.to);
        guestCache.set(n.to, u == null || u.guest);
      }
      if (guestCache.get(n.to)) continue;
      out.push({
        ref: doc(collection(this.db, 'inbox')),
        data: {
          recipientId: n.to,
          fromId: from,
          message: n.message,
          billId: n.billId ?? null,
          debtKey: n.debtKey ?? null,
          createdAt: this.now(),
        },
      });
    }
    return out;
  }

  // ---------------------------------------------------------------- dữ liệu cho UI

  subscribe(userId: string, onSnapshot: (s: AppSnapshot) => void, onError?: (e: Error) => void): Unsubscribe {
    return watchSnapshot(this.db, userId, onSnapshot, onError);
  }

  async reconnect(): Promise<void> {
    await disableNetwork(this.db);
    await enableNetwork(this.db);
  }

  // ---------------------------------------------------------------- tài khoản

  async findUserByPhone(rawPhone: string): Promise<UserRecord | null> {
    const p = PhoneNumber.normalize(rawPhone);
    if (p == null) return fail('Số điện thoại không hợp lệ. Nhập đủ 10 số, vd 0904 444 444.');
    const idx = await getDoc(this.ref('phones', p));
    if (!idx.exists()) return null;
    const u = await this.userNow(String(idx.data().uid));
    return u && !u.guest ? u : null;
  }

  async addFriends(userId: string, friendIds: readonly string[]): Promise<number> {
    const want = [...new Set(friendIds)].filter((id) => id !== userId && !id.startsWith('guest-'));
    if (want.length === 0) return 0;
    if (want.length > MAX_FRIENDS_PER_CALL) fail(`Mỗi lần thêm tối đa ${MAX_FRIENDS_PER_CALL} người.`);
    const b = writeBatch(this.db);
    let added = 0;
    for (const id of want) {
      const existing = await getDoc(doc(this.db, 'users', userId, 'friends', id));
      if (existing.exists()) continue;
      const u = await this.userNow(id);
      if (u == null || u.guest) continue;
      b.set(doc(this.db, 'users', userId, 'friends', id), { addedAt: this.now() });
      added++;
    }
    if (added > 0) await b.commit();
    return added;
  }

  async removeFriend(userId: string, friendId: string): Promise<void> {
    const b = writeBatch(this.db);
    b.delete(doc(this.db, 'users', userId, 'friends', friendId));
    await b.commit();
  }

  async renameUser(userId: string, name: string): Promise<void> {
    const n = (name ?? '').trim();
    if (n === '') fail('Tên không được để trống.');
    if (n.length > 40) fail('Tên tối đa 40 ký tự.');
    if ((await this.userNow(userId)) == null) fail('Tài khoản không còn.');
    const b = writeBatch(this.db);
    b.update(this.ref('users', userId), { name: n });
    await b.commit();
  }

  async setPaymentTarget(userId: string, t: PaymentTarget): Promise<void> {
    if ((await this.userNow(userId)) == null) return;
    const b = writeBatch(this.db);
    b.update(this.ref('users', userId), {
      bankBin: t.bankBin,
      accountNo: t.accountNo,
      accountName: t.accountName,
      qrUpdatedAt: this.now(),
    });
    await b.commit();
  }

  async clearPaymentTarget(userId: string): Promise<void> {
    if ((await this.userNow(userId)) == null) return;
    const b = writeBatch(this.db);
    b.update(this.ref('users', userId), { bankBin: null, accountNo: null, accountName: null, qrUpdatedAt: 0 });
    await b.commit();
  }

  // ---------------------------------------------------------------- khách

  async createGuest(name: string, actorId: string): Promise<string> {
    const n = (name ?? '').trim();
    if (n === '') fail('Tên không được để trống.');
    if (n.length > 40) fail('Tên tối đa 40 ký tự.');
    const id = 'guest-' + doc(collection(this.db, 'users')).id;
    const b = writeBatch(this.db);
    b.set(this.ref('users', id), {
      name: n,
      guest: true,
      phone: null,
      colorIndex: colorIndexFor(id),
      bankBin: null,
      accountNo: null,
      accountName: null,
      qrUpdatedAt: 0,
      createdAt: this.now(),
      createdBy: actorId,
    });
    await b.commit();
    return id;
  }

  // ---------------------------------------------------------------- hoá đơn

  async saveBill(input: BillInput, actorId: string): Promise<string> {
    const now = this.now();
    const old = input.id == null ? null : await this.billNow(input.id);
    if (input.id != null && old == null) return fail('Hoá đơn không còn.');
    if (old && actorId !== old.createdBy && actorId !== old.payerId) {
      return fail('Chỉ người tạo hoặc người trả được sửa hoá đơn này.');
    }

    // Thứ tự người tham gia quyết định ai nhận đồng dư. Sửa hoá đơn: người cũ giữ chỗ, người mới nối vào cuối.
    const wanted = [...new Set(input.spec.participants)];
    const kept = old?.participants ?? [];
    const participants = [...kept.filter((id) => wanted.includes(id)), ...wanted.filter((id) => !kept.includes(id))];
    const spec = new BillSpec({ payerId: input.spec.payerId, subtotal: input.spec.subtotal, participants });
    const invalid = SplitEngine.check(spec, participants);
    if (invalid != null) return fail(invalid);
    const result = SplitEngine.split(spec, participants);
    if (!result.isSavable()) return fail('Hoá đơn chưa có số tiền.');

    const createdBy = old?.createdBy ?? actorId;
    const memberIds = [...new Set([createdBy, spec.payerId, ...participants])];
    if (memberIds.length > MAX_BILL_PEOPLE) fail(`Một hoá đơn tối đa ${MAX_BILL_PEOPLE} người.`);
    const known = old?.memberIds ?? [];
    for (const id of memberIds) {
      if (id === actorId || known.includes(id)) continue;
      if ((await this.userNow(id)) == null) fail('Một hoặc nhiều người trong hoá đơn không còn tài khoản.');
    }

    const oldAmounts = new Map<string, number>();
    const oldPayer = old?.payerId ?? null;
    const statuses = old ? await this.statusesOfBillNow(old.id) : [];
    if (old) {
      for (const l of SplitEngine.split(toBill(old).spec, old.participants).lines) oldAmounts.set(l.memberId, l.amount);
      for (const s of statuses) {
        if (s.status !== 'CONFIRMED') continue;
        const line = result.lineOf(s.debtorId);
        if (line == null || line.amount <= 0 || s.debtorId === spec.payerId) {
          fail(`${await this.nameOf(s.debtorId)} đã được xác nhận trả, không bỏ khỏi hoá đơn được.`);
        }
        if (spec.payerId !== oldPayer) fail('Đã có khoản được xác nhận trả, không đổi người trả được.');
      }
    }

    const billRef = old ? this.ref('bills', old.id) : doc(collection(this.db, 'bills'));
    const title = input.title.trim() === '' ? 'Hoá đơn' : input.title.trim().slice(0, 100);
    const record = {
      title,
      payerId: spec.payerId,
      subtotal: spec.subtotal,
      participants,
      memberIds,
      category: input.category,
      createdBy,
      createdAt: input.date > 0 ? input.date : old ? old.createdAt : now,
      updatedAt: now,
    };

    const b = writeBatch(this.db);
    b.set(billRef, record);

    // Sửa hoá đơn: khoản đã xác nhận giữ nguyên; khoản đổi số tiền, đổi người nhận hoặc bị bỏ thì quay về PENDING.
    if (old) {
      const payerChanged = spec.payerId !== oldPayer;
      for (const s of statuses) {
        if (s.status === 'CONFIRMED') continue;
        const line = result.lineOf(s.debtorId);
        const before = oldAmounts.get(s.debtorId);
        if (payerChanged || line == null || before === undefined || before !== line.amount) {
          b.delete(this.ref('debtStatuses', s.key));
        }
      }
    }

    const actorName = await this.nameOf(actorId);
    const payerName = await this.nameOf(spec.payerId);
    const notices: Notice[] = [];
    for (const l of result.lines) {
      if (l.memberId === spec.payerId || l.memberId === actorId || l.amount <= 0) continue;
      const before = oldAmounts.get(l.memberId);
      if (old && before !== undefined && before === l.amount && spec.payerId === oldPayer) continue;
      const message =
        !old || before === undefined || before <= 0
          ? `${actorName} thêm bạn vào hoá đơn “${title}”: phần của bạn ${Money.format(l.amount)}, trả cho ${payerName}.`
          : `${actorName} sửa hoá đơn “${title}”: phần của bạn giờ là ${Money.format(l.amount)}, trả cho ${payerName}.`;
      notices.push({ to: l.memberId, message, billId: billRef.id, debtKey: debtKeyOf(billRef.id, l.memberId) });
    }
    if (old) {
      for (const id of old.memberIds) {
        if (memberIds.includes(id) || id === actorId) continue;
        notices.push({ to: id, message: `${actorName} đã bỏ bạn khỏi hoá đơn “${title}”.` });
      }
    }
    for (const d of await this.inboxDocs(actorId, notices)) b.set(d.ref, d.data);
    await b.commit();
    return billRef.id;
  }

  async deleteBill(billId: string, actorId: string): Promise<void> {
    const bill = await this.billNow(billId);
    if (bill == null) return;
    if (actorId !== bill.createdBy && actorId !== bill.payerId) {
      fail('Chỉ người tạo hoặc người trả được xoá hoá đơn này.');
    }
    const statuses = await this.statusesOfBillNow(billId);
    const confirmed = new Set(statuses.filter((s) => s.status === 'CONFIRMED').map((s) => s.debtorId));
    if (confirmed.size > 0) {
      // Xoá được khi chưa ai trả, hoặc khi mọi khoản đã xong; trả dở dang thì phải giữ lại làm bằng chứng.
      const debtors = SplitEngine.split(toBill(bill).spec, bill.participants)
        .lines.filter((l) => l.memberId !== bill.payerId && l.amount > 0)
        .map((l) => l.memberId);
      if (debtors.some((id) => !confirmed.has(id))) {
        fail('Hoá đơn đang thanh toán dở (đã có người được xác nhận trả). Chờ mọi khoản xong rồi mới xoá được.');
      }
    }
    const actorName = await this.nameOf(actorId);
    const notices = await this.inboxDocs(
      actorId,
      bill.memberIds
        .filter((id) => id !== actorId)
        .map((id) => ({ to: id, message: `${actorName} đã xoá hoá đơn “${bill.title}”.` })),
    );
    const b = writeBatch(this.db);
    for (const s of statuses) b.delete(this.ref('debtStatuses', s.key));
    b.delete(this.ref('bills', billId));
    for (const d of notices) b.set(d.ref, d.data);
    await b.commit();
  }

  // ---------------------------------------------------------------- khoản nợ

  async applyDebtAction(debtKey: string, action: Action, actorId: string): Promise<void> {
    const parts = splitDebtKey(debtKey) ?? fail('Khoản nợ không hợp lệ.');
    const { billId, debtorId } = parts;
    const be = (await this.billNow(billId)) ?? fail('Hoá đơn không còn.');
    const line = SplitEngine.split(toBill(be).spec, be.participants).lineOf(debtorId);
    if (line == null || debtorId === be.payerId || line.amount <= 0) fail('Khoản nợ không còn.');

    if ((await this.pendingSettlementsNow(actorId)).some((x) => x.lines.some((l) => l.key === debtKey))) {
      fail('Khoản này nằm trong một lần tất toán gộp đang chờ xác nhận. Mở màn Tất toán với người đó để xử lý.');
    }
    const role = PaymentStateMachine.roleOf(actorId, debtorId, be.payerId);
    const amount = Money.format(line.amount);
    const debtorName = await this.nameOf(debtorId);
    const creditorName = await this.nameOf(be.payerId);
    const notice: Notice =
      action === 'MARK_PAID'
        ? { to: be.payerId, message: `${debtorName} báo đã chuyển ${amount} cho “${be.title}”. Mở để xác nhận.` }
        : action === 'CONFIRM'
          ? { to: debtorId, message: `${creditorName} đã xác nhận nhận ${amount} (“${be.title}”). Xong khoản này.` }
          : { to: debtorId, message: `${creditorName} báo chưa nhận được ${amount} (“${be.title}”). Kiểm tra lại giao dịch.` };
    const [inbox] = await this.inboxDocs(actorId, [{ ...notice, billId, debtKey }]);

    // Đọc trạng thái hiện tại và ghi trạng thái mới trong cùng một transaction: hai người bấm cùng lúc
    // không thể nhảy cóc qua máy trạng thái.
    const statusRef = this.ref('debtStatuses', debtKey);
    await runTransaction(this.db, async (tx) => {
      const cur = await tx.get(statusRef);
      const from = parseDebtStatus(cur.exists() ? String(cur.data().status) : undefined) ?? 'PENDING';
      if (!PaymentStateMachine.canApply(from, action, role)) {
        fail('Không thực hiện được thao tác này ở trạng thái hiện tại.');
      }
      tx.set(statusRef, {
        billId,
        debtorId,
        status: PaymentStateMachine.apply(from, action, role),
        updatedAt: this.now(),
      });
      if (inbox) tx.set(inbox.ref, inbox.data);
    });
  }

  /** Sổ nợ dựng từ các hoá đơn có cả hai người, với trạng thái mới nhất trên server. */
  private async pairLedgerNow(a: string, b: string): Promise<{ ledger: Ledger; bills: Map<string, BillRecord> }> {
    const q = await getDocs(query(collection(this.db, 'bills'), where('memberIds', 'array-contains', a)));
    const bills = new Map(q.docs.map(billFrom).filter((x) => x.memberIds.includes(b)).map((x) => [x.id, x]));
    const statuses = new Map<string, DebtStatus>();
    for (const id of bills.keys()) {
      for (const st of await this.statusesOfBillNow(id)) {
        const parsed = parseDebtStatus(st.status);
        if (parsed) statuses.set(st.key, parsed);
      }
    }
    const domainBills = [...bills.values()].flatMap((x) => {
      try {
        return [toBill(x)];
      } catch {
        return [];
      }
    });
    return { ledger: new Ledger(domainBills, statuses), bills };
  }

  /** Các lần tất toán đang chờ có actor (truy vấn phải có array-contains để rules cho đọc). */
  private async pendingSettlementsNow(actorId: string): Promise<Settlement[]> {
    const q = await getDocs(query(collection(this.db, 'settlements'), where('memberIds', 'array-contains', actorId)));
    return q.docs
      .map((d) => toSettlement(settlementFrom(d)))
      .filter((x): x is Settlement => x != null && x.status === 'MARKED_PAID');
  }

  async applyPairAction(otherId: string, action: PairAction, actorId: string): Promise<number> {
    if (otherId === actorId) return fail('Không tất toán với chính mình.');
    const other = (await this.userNow(otherId)) ?? fail('Tài khoản không còn.');
    const { ledger, bills } = await this.pairLedgerNow(actorId, otherId);
    const pair = ledger.pair(actorId, otherId);
    const pending = PairSettlement.pendingBetween(await this.pendingSettlementsNow(actorId), actorId, otherId);
    const me = await this.nameOf(actorId);
    const name = (id: string) => (id === actorId ? me : id === otherId ? other.name : '?');
    const unwrap = (plan: Plan): PairStep[] => ('error' in plan ? fail(plan.error) : plan.steps);

    if (action === 'PAY') {
      if (other.guest) fail('Khách không có tài khoản nên không xác nhận được tất toán gộp. Trả từng khoản trong hoá đơn.');
      if (pending) {
        fail(pending.fromId === actorId
          ? 'Bạn đã báo chuyển rồi, đang chờ người kia xác nhận.'
          : `${other.name} vừa báo đã chuyển cho bạn. Xác nhận lần đó trước.`);
      }
      const plan = PairSettlement.planPay(pair, actorId);
      const steps = unwrap(plan);
      const lines = PairSettlement.linesOf(pair, (id) => ({ title: bills.get(id)?.title || 'Hoá đơn', date: bills.get(id)?.createdAt ?? 0 }));
      const ex = PairSettlement.explain({ fromId: actorId, toId: otherId, lines }, name);
      const message =
        ex.amount > 0
          ? `${me} báo đã chuyển ${Money.format(ex.amount)} để tất toán ${ex.billCount} hoá đơn: ${ex.summary}. Mở để xác nhận.`
          : `${me} đề nghị bù trừ hết ${ex.billCount} hoá đơn (hai bên nợ nhau bằng nhau): ${ex.summary}. Mở để xác nhận.`;
      const [inbox] = await this.inboxDocs(actorId, [{ to: otherId, message: message.slice(0, 1000) }]);
      const sref = doc(collection(this.db, 'settlements'));
      const expected = new Map([...pair.iOwe, ...pair.theyOwe].map((d) => [d.key, d.status]));
      await runTransaction(this.db, async (tx) => {
        await this.expectStatuses(tx, expected);
        const at = this.now();
        tx.set(sref, {
          fromId: actorId,
          toId: otherId,
          memberIds: [actorId, otherId],
          amount: ex.amount,
          debtKeys: lines.map((l) => l.key),
          lines: lines.map((l) => ({ ...l })),
          status: 'MARKED_PAID',
          createdAt: at,
          updatedAt: at,
        });
        for (const x of steps) this.setStatus(tx, x, sref.id);
        if (inbox) tx.set(inbox.ref, inbox.data);
      });
      return steps.length;
    }

    if (action === 'COLLECT') {
      if (pending) fail('Đang có lần tất toán chờ xác nhận giữa hai bạn.');
      const steps = unwrap(PairSettlement.planCollect(pair));
      const total = steps.reduce((t, x) => t + (ledger.debt(x.key)?.amount ?? 0), 0);
      const [inbox] = await this.inboxDocs(actorId, [
        { to: otherId, message: `${me} đã xác nhận nhận đủ ${Money.format(total)} (${steps.length} khoản). Xong các khoản giữa hai bạn.` },
      ]);
      await runTransaction(this.db, async (tx) => {
        await this.expectStatuses(tx, new Map(steps.map((x) => [x.key, x.from])));
        for (const x of steps) this.setStatus(tx, x, null);
        if (inbox) tx.set(inbox.ref, inbox.data);
      });
      return steps.length;
    }

    // CONFIRM / DISPUTE: người nhận xử lý lần tất toán đang chờ.
    if (!pending || pending.toId !== actorId) return fail('Không có lần tất toán nào chờ bạn xác nhận.');
    const current = (key: string) => ledger.debt(key);
    const steps = unwrap(
      action === 'CONFIRM'
        ? PairSettlement.planConfirm(pending, actorId, current)
        : PairSettlement.planDispute(pending, actorId, current),
    );
    const ex = PairSettlement.explain(pending, name);
    const message =
      action === 'CONFIRM'
        ? ex.amount > 0
          ? `${me} đã xác nhận nhận ${Money.format(ex.amount)}. Xong cả ${ex.billCount} hoá đơn giữa hai bạn.`
          : `${me} đã đồng ý bù trừ. Xong cả ${ex.billCount} hoá đơn giữa hai bạn.`
        : `${me} báo chưa nhận được ${Money.format(ex.amount)} bạn báo đã chuyển để tất toán. Kiểm tra lại giao dịch rồi tất toán lại.`;
    const [inbox] = await this.inboxDocs(actorId, [{ to: otherId, message }]);
    const sref = this.ref('settlements', pending.id);
    await runTransaction(this.db, async (tx) => {
      const cur = await tx.get(sref);
      if (!cur.exists() || cur.data()?.status !== 'MARKED_PAID') fail('Lần tất toán này vừa được xử lý. Mở lại màn này.');
      await this.expectStatuses(tx, new Map(steps.map((x) => [x.key, x.from])));
      tx.update(sref, { status: action === 'CONFIRM' ? 'CONFIRMED' : 'DISPUTED', updatedAt: this.now() });
      for (const x of steps) this.setStatus(tx, x, pending.id);
      if (inbox) tx.set(inbox.ref, inbox.data);
    });
    return steps.length;
  }

  /** Đọc lại trạng thái trong transaction; khác lúc lập kế hoạch thì dừng (người kia vừa thao tác). */
  private async expectStatuses(tx: Transaction, expected: Map<string, DebtStatus>): Promise<void> {
    const keys = [...expected.keys()];
    const cur = await Promise.all(keys.map((k) => tx.get(this.ref('debtStatuses', k))));
    keys.forEach((k, i) => {
      const now = parseDebtStatus(cur[i].exists() ? String(cur[i].data()?.status) : undefined) ?? 'PENDING';
      if (now !== expected.get(k)) fail('Có khoản vừa được người kia cập nhật. Mở lại màn này rồi thử lại.');
    });
  }

  private setStatus(tx: Transaction, x: PairStep, settlementId: string | null): void {
    tx.set(this.ref('debtStatuses', x.key), {
      billId: x.billId,
      debtorId: x.debtorId,
      status: x.to,
      updatedAt: this.now(),
      ...(settlementId ? { settlementId } : {}),
    });
  }

  async sendReminder(
    recipientId: string,
    fromId: string,
    message: string,
    billId: string | null,
    debtKey: string | null,
  ): Promise<void> {
    const docs = await this.inboxDocs(fromId, [{ to: recipientId, message, billId, debtKey }]);
    if (docs.length === 0) return;
    const b = writeBatch(this.db);
    for (const d of docs) b.set(d.ref, d.data);
    await b.commit();
  }
}

export function isPermissionDenied(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'permission-denied';
}
