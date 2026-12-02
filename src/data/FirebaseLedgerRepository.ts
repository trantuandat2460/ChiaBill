import {
  type DocumentReference,
  type Firestore,
  collection,
  disableNetwork,
  doc,
  enableNetwork,
  getDoc,
  getDocs,
  query,
  runTransaction,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  type Action,
  BillSpec,
  type CancelReason,
  type Draft,
  Ledger,
  MAX_SETTLEMENT_BILLS,
  MAX_SETTLEMENT_MEMBERS,
  PairSettlement,
  type Settlement,
  type SettlementLine,
  Settlements,
  isGuestId,
  isOpen,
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
import { billFrom, linesFrom, settlementFrom, statusFrom, userFrom } from './docs';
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
  settlementId?: string | null;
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
          settlementId: n.settlementId ?? null,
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
    if (old) await this.failIfLocked(old.id, actorId, 'sửa');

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
    await this.failIfLocked(billId, actorId, 'xoá');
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

    if ((await this.lockedKeys(actorId)).has(debtKey)) {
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

  /** Sổ nợ của actor (mọi hoá đơn có actor), với trạng thái mới nhất trên server. only: chỉ hoá đơn có cả người này. */
  private async ledgerNow(actorId: string, only: string | null = null): Promise<{ ledger: Ledger; bills: Map<string, BillRecord> }> {
    const q = await getDocs(query(collection(this.db, 'bills'), where('memberIds', 'array-contains', actorId)));
    const recs = q.docs.map(billFrom).filter((x) => only == null || x.memberIds.includes(only));
    const bills = new Map(recs.map((x) => [x.id, x]));
    const statuses = new Map<string, DebtStatus>();
    for (const id of bills.keys()) {
      for (const st of await this.statusesOfBillNow(id)) {
        const parsed = parseDebtStatus(st.status);
        if (parsed) statuses.set(st.key, parsed);
      }
    }
    const domainBills = recs.flatMap((x) => {
      try {
        return [toBill(x)];
      } catch {
        return [];
      }
    });
    return { ledger: new Ledger(domainBills, statuses), bills };
  }

  private info(bills: Map<string, BillRecord>) {
    return (id: string) => ({ title: bills.get(id)?.title || 'Hoá đơn', date: bills.get(id)?.createdAt ?? 0 });
  }

  /** Các lần tất toán đang mở có actor (truy vấn phải có array-contains để rules cho đọc). */
  private async openSettlementsNow(actorId: string): Promise<Settlement[]> {
    const q = await getDocs(query(collection(this.db, 'settlements'), where('memberIds', 'array-contains', actorId)));
    return q.docs
      .map((d) => toSettlement(settlementFrom(d)))
      .filter((x): x is Settlement => x != null && x.status === 'OPEN');
  }

  /** Khoá: khoản đang nằm trong một lần tất toán mở thì không trả / sửa riêng. */
  private async lockedKeys(actorId: string, except: string | null = null): Promise<Map<string, Settlement>> {
    const out = new Map<string, Settlement>();
    for (const s of await this.openSettlementsNow(actorId)) {
      if (s.id === except) continue;
      for (const l of s.lines) out.set(l.key, s);
    }
    return out;
  }

  /** Hoá đơn có khoản nằm trong lần tất toán đang mở (mà actor thấy) thì không sửa / xoá được. */
  private async failIfLocked(billId: string, actorId: string, verb: string): Promise<void> {
    for (const s of await this.openSettlementsNow(actorId)) {
      if (s.lines.some((l) => l.billId === billId)) {
        fail(`Hoá đơn đang nằm trong một lần tất toán chưa xong. Xong hoặc huỷ lần đó rồi mới ${verb} được.`);
      }
    }
  }

  async publishDebtSummary(actorId: string, lines: readonly SettlementLine[]): Promise<void> {
    const counterparties = [...new Set(lines.flatMap((l) => [l.debtorId, l.creditorId]))].filter((id) => id !== actorId);
    await setDoc(this.ref('debtSummaries', actorId), {
      counterparties,
      lines: lines.map((l) => ({ ...l })),
      updatedAt: this.now(),
    });
  }

  async circleDraft(actorId: string): Promise<{ draft: Draft; names: Record<string, string> }> {
    const { ledger, bills } = await this.ledgerNow(actorId);
    const mine = ledger
      .debts()
      .filter((d) => isOpen(d.status) && (d.debtorId === actorId || d.creditorId === actorId))
      .map((d) => Settlements.lineOf(d, this.info(bills)));
    const others = new Map<string, SettlementLine[]>();
    for (const id of new Set(mine.flatMap((l) => [l.debtorId, l.creditorId]))) {
      if (id === actorId || isGuestId(id)) continue;
      try {
        const snap = await getDoc(this.ref('debtSummaries', id));
        if (snap.exists()) others.set(id, linesFrom(snap.data()?.lines));
      } catch {
        // Người kia chưa cập nhật danh sách (chưa mở app từ khi có khoản với mình): bỏ qua.
      }
    }
    // Khoản đang nằm trong lần tất toán mở khác của mình thì để lần đó xử lý.
    const locked = await this.lockedKeys(actorId);
    const lines = Settlements.circleLines(actorId, mine, others).filter((l) => !locked.has(l.key));
    const draft = Settlements.draftOf(lines, actorId);
    const names: Record<string, string> = {};
    for (const id of draft.memberIds) names[id] = await this.nameOf(id);
    return { draft, names };
  }

  async startSettlement(actorId: string, with_: string | null): Promise<string> {
    let draft: Draft;
    if (with_ != null) {
      if (with_ === actorId) fail('Không tất toán với chính mình.');
      const other = (await this.userNow(with_)) ?? fail('Tài khoản không còn.');
      if (other.guest) fail('Khách không có tài khoản nên không xác nhận được tất toán. Trả từng khoản trong hoá đơn.');
      const { ledger, bills } = await this.ledgerNow(actorId, with_);
      const p = ledger.pair(actorId, with_);
      if (p.iOwe.length + p.theyOwe.length === 0) fail('Không còn khoản nào giữa hai bạn.');
      if (p.net > 0) fail('Người kia mới là bên cần trả. Chờ họ chuyển hoặc gửi nhắc.');
      draft = PairSettlement.pairDraft(actorId, p, this.info(bills));
    } else {
      draft = (await this.circleDraft(actorId)).draft;
      if (draft.memberIds.length < 3) fail('Chưa có ai để tất toán chung: các khoản của bạn chỉ liên quan tới từng người một.');
    }
    if (draft.lines.length === 0) fail('Không còn khoản nào để tất toán.');
    if (new Set(draft.lines.map((l) => l.billId)).size > MAX_SETTLEMENT_BILLS) {
      fail(`Quá ${MAX_SETTLEMENT_BILLS} hoá đơn trong một lần. Trả riêng bớt vài khoản rồi tất toán phần còn lại.`);
    }
    if (draft.memberIds.length > MAX_SETTLEMENT_MEMBERS) fail(`Quá ${MAX_SETTLEMENT_MEMBERS} người trong một lần tất toán.`);
    const locked = await this.lockedKeys(actorId);
    const busy = draft.lines.find((l) => locked.has(l.key));
    if (busy) fail(`Khoản “${busy.title}” đang nằm trong một lần tất toán chưa xong. Xử lý lần đó trước.`);
    const { ledger } = await this.ledgerNow(actorId);
    const bad = Settlements.verifyFor(draft, actorId, (k) => ledger.debt(k));
    if (bad) fail(bad);

    // Hai người: người lập là người chuyển (hoặc bằng nhau), nên lập cũng là báo "Tôi đã chuyển".
    const approveNow = with_ != null;
    const names = new Map<string, string>();
    for (const id of draft.memberIds) names.set(id, await this.nameOf(id));
    const name = (id: string) => names.get(id) ?? '?';
    const me = name(actorId);
    const ex = Settlements.explain(draft, name);
    const sref = doc(collection(this.db, 'settlements'));
    const notices: Notice[] = draft.memberIds
      .filter((id) => id !== actorId)
      .map((id) => {
        if (with_ != null) {
          const amount = draft.transfers[0]?.amount ?? 0;
          return {
            to: id,
            settlementId: sref.id,
            message: (amount > 0
              ? `${me} báo đã chuyển ${Money.format(amount)} để tất toán ${ex.billCount} hoá đơn: ${ex.summary}. Mở để xác nhận.`
              : `${me} đề nghị bù trừ hết ${ex.billCount} hoá đơn (hai bên nợ nhau bằng nhau): ${ex.summary}. Mở để xác nhận.`
            ).slice(0, 1000),
          };
        }
        return {
          to: id,
          settlementId: sref.id,
          message: `${me} lập tất toán chung ${draft.memberIds.length} người (${ex.billCount} hoá đơn): ${Settlements.partSentence(draft, id, name)}. Mở để xem bảng và xác nhận.`.slice(0, 1000),
        };
      });
    const inbox = await this.inboxDocs(actorId, notices);
    const at = this.now();
    const batch = writeBatch(this.db);
    batch.set(sref, {
      createdBy: actorId,
      memberIds: [...draft.memberIds],
      transfers: draft.transfers.map((t) => ({ ...t })),
      debtKeys: draft.lines.map((l) => l.key),
      lines: draft.lines.map((l) => ({ ...l })),
      approvedBy: approveNow ? [actorId] : [],
      status: 'OPEN',
      cancelledBy: null,
      cancelReason: null,
      createdAt: at,
      updatedAt: at,
    });
    for (const n of inbox) batch.set(n.ref, n.data);
    await batch.commit();
    return sref.id;
  }

  async approveSettlement(settlementId: string, actorId: string): Promise<boolean> {
    const sref = this.ref('settlements', settlementId);
    const snap = await getDoc(sref);
    const s = snap.exists() ? toSettlement(settlementFrom(snap)) : null;
    if (!s) return fail('Lần tất toán không còn.');
    if (s.status !== 'OPEN') return fail('Lần tất toán này đã xong hoặc đã huỷ.');
    if (s.approvedBy.includes(actorId)) return fail('Bạn đã xác nhận rồi.');
    const { ledger } = await this.ledgerNow(actorId);
    const bad = Settlements.verifyFor(s, actorId, (k) => ledger.debt(k));
    if (bad) fail(bad);
    const locked = await this.lockedKeys(actorId, s.id);
    const busy = s.lines.find((l) => locked.has(l.key));
    if (busy) fail(`Khoản “${busy.title}” cũng đang nằm trong một lần tất toán khác. Huỷ một trong hai lần.`);

    const names = new Map<string, string>();
    for (const id of s.memberIds) names.set(id, await this.nameOf(id));
    const name = (id: string) => names.get(id) ?? '?';
    const me = name(actorId);
    const ex = Settlements.explain(s, name);
    const others = s.memberIds.filter((id) => id !== actorId);
    const two = s.memberIds.length === 2;
    const amountIn = s.transfers.filter((t) => t.to === actorId).reduce((t, x) => t + x.amount, 0);
    const doneNotices = await this.inboxDocs(
      actorId,
      others.map((to) => ({
        to,
        settlementId: s.id,
        message: two
          ? amountIn > 0
            ? `${me} đã xác nhận nhận ${Money.format(amountIn)}. Xong cả ${ex.billCount} hoá đơn giữa hai bạn.`
            : `${me} đã đồng ý bù trừ. Xong cả ${ex.billCount} hoá đơn giữa hai bạn.`
          : `Xong tất toán chung với ${others.filter((x) => x !== to).map(name).concat(me).join(', ')}: ${ex.billCount} hoá đơn đã thanh toán.`,
      })),
    );
    // Người chuyển báo đã chuyển: người nhận cần biết để kiểm tài khoản.
    const paidNotices = await this.inboxDocs(
      actorId,
      s.transfers
        .filter((t) => t.from === actorId)
        .map((t) => ({
          to: t.to,
          settlementId: s.id,
          message: `${me} báo đã chuyển ${Money.format(t.amount)} cho bạn (tất toán ${two ? 'gộp' : 'chung'} ${ex.billCount} hoá đơn). Mở để xác nhận.`,
        })),
    );

    let done = false;
    await runTransaction(this.db, async (tx) => {
      const curSnap = await tx.get(sref);
      const cur = curSnap.exists() ? toSettlement(settlementFrom(curSnap)) : null;
      if (!cur || cur.status !== 'OPEN') fail('Lần tất toán này vừa được xử lý hoặc huỷ. Mở lại màn này.');
      if (cur.approvedBy.includes(actorId)) fail('Bạn đã xác nhận rồi.');
      const approvedBy = [...cur.approvedBy, actorId];
      done = cur.memberIds.every((id) => approvedBy.includes(id));
      tx.update(sref, { approvedBy, status: done ? 'CONFIRMED' : 'OPEN', updatedAt: this.now() });
      if (done) {
        // Đóng mọi khoản. Không đọc lại trạng thái: người xác nhận cuối có thể không thuộc hoá đơn đó;
        // rules chặn nếu khoản đã CONFIRMED theo cách khác (cả lần ghi thất bại).
        for (const l of cur.lines) {
          tx.set(this.ref('debtStatuses', l.key), {
            billId: l.billId,
            debtorId: l.debtorId,
            status: 'CONFIRMED',
            updatedAt: this.now(),
            settlementId: cur.id,
          });
        }
      }
      for (const n of done ? doneNotices : paidNotices) tx.set(n.ref, n.data);
    });
    return done;
  }

  async cancelSettlement(settlementId: string, actorId: string, reason: CancelReason): Promise<void> {
    const sref = this.ref('settlements', settlementId);
    const snap = await getDoc(sref);
    const s = snap.exists() ? toSettlement(settlementFrom(snap)) : null;
    if (!s) return fail('Lần tất toán không còn.');
    if (s.status !== 'OPEN') return fail('Lần tất toán này đã xong hoặc đã huỷ.');
    const me = await this.nameOf(actorId);
    const incoming = s.transfers.filter((t) => t.to === actorId).reduce((t, x) => t + x.amount, 0);
    const message =
      reason === 'NOT_RECEIVED'
        ? `${me} báo chưa nhận được ${Money.format(incoming)} trong lần tất toán. Lần này đã huỷ, các khoản giữ nguyên; kiểm tra lại giao dịch rồi tất toán lại.`
        : `${me} đã huỷ lần tất toán. Các khoản giữ nguyên.`;
    const inbox = await this.inboxDocs(
      actorId,
      s.memberIds.filter((id) => id !== actorId).map((to) => ({ to, message, settlementId: s.id })),
    );
    await runTransaction(this.db, async (tx) => {
      const cur = await tx.get(sref);
      if (!cur.exists() || cur.data()?.status !== 'OPEN') fail('Lần tất toán này vừa được xử lý. Mở lại màn này.');
      tx.update(sref, { status: 'CANCELLED', cancelledBy: actorId, cancelReason: reason, updatedAt: this.now() });
      for (const n of inbox) tx.set(n.ref, n.data);
    });
  }

  async collectFrom(otherId: string, actorId: string): Promise<number> {
    const { ledger } = await this.ledgerNow(actorId, otherId);
    const pair = ledger.pair(actorId, otherId);
    const locked = await this.lockedKeys(actorId);
    if (pair.theyOwe.some((d) => locked.has(d.key))) fail('Đang có lần tất toán chưa xong với người này.');
    const plan = PairSettlement.planCollect(pair);
    if ('error' in plan) return fail(plan.error);
    const total = plan.steps.reduce((t, x) => t + (ledger.debt(x.key)?.amount ?? 0), 0);
    const me = await this.nameOf(actorId);
    const [inbox] = await this.inboxDocs(actorId, [
      { to: otherId, message: `${me} đã xác nhận nhận đủ ${Money.format(total)} (${plan.steps.length} khoản). Xong các khoản giữa hai bạn.` },
    ]);
    await runTransaction(this.db, async (tx) => {
      const refs = plan.steps.map((x) => this.ref('debtStatuses', x.key));
      const cur = await Promise.all(refs.map((r) => tx.get(r)));
      plan.steps.forEach((x, i) => {
        const now = parseDebtStatus(cur[i].exists() ? String(cur[i].data()?.status) : undefined) ?? 'PENDING';
        if (now !== x.from) fail('Có khoản vừa được người kia cập nhật. Mở lại màn này rồi thử lại.');
      });
      plan.steps.forEach((x, i) => tx.set(refs[i], { billId: x.billId, debtorId: x.debtorId, status: x.to, updatedAt: this.now() }));
      if (inbox) tx.set(inbox.ref, inbox.data);
    });
    return plan.steps.length;
  }

  async sendReminder(
    recipientId: string,
    fromId: string,
    message: string,
    billId: string | null,
    debtKey: string | null,
    settlementId: string | null = null,
  ): Promise<void> {
    const docs = await this.inboxDocs(fromId, [{ to: recipientId, message, billId, debtKey, settlementId }]);
    if (docs.length === 0) return;
    const b = writeBatch(this.db);
    for (const d of docs) b.set(d.ref, d.data);
    await b.commit();
  }
}

export function isPermissionDenied(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'permission-denied';
}
