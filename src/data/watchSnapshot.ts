import {
  type Firestore,
  type Unsubscribe,
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { AppSnapshot } from './AppSnapshot';
import { billFrom, friendFrom, inboxFrom, settlementFrom, statusFrom, userFrom } from './docs';
import type { BillRecord, DebtStatusRecord, FriendRecord, InboxRecord, SettlementRecord, UserRecord } from './records';

const INBOX_LIMIT = 200;
const MAX_RETRY = 5;

interface StatusWatch {
  statuses?: DebtStatusRecord[];
  unsub: Unsubscribe;
}

/**
 * Nghe Firestore và gộp mọi nguồn thành một AppSnapshot:
 *   - hoá đơn có mình trong memberIds (người tạo, người trả hoặc người tham gia)
 *   - trạng thái khoản nợ của từng hoá đơn đó
 *   - tài khoản của mình, của mọi người trong các hoá đơn đó và của bạn bè (từng tài liệu: users không cho liệt kê)
 *   - hộp thư, danh sách bạn bè và các lần tất toán gộp của mình
 * Chỉ phát snapshot khi mọi nguồn đã trả kết quả đầu tiên, để sổ nợ không bao giờ tính trên dữ liệu thiếu.
 */
export function watchSnapshot(
  db: Firestore,
  uid: string,
  emit: (s: AppSnapshot) => void,
  onError?: (e: Error) => void,
): Unsubscribe {
  let closed = false;
  let scheduled = false;

  const users = new Map<string, UserRecord | null>(); // null = đã hỏi nhưng không có / không đọc được
  const userUnsubs = new Map<string, Unsubscribe>();
  let bills: BillRecord[] | undefined;
  let confirmedBills = new Set<string>();
  const statusWatches = new Map<string, StatusWatch>();
  let inbox: InboxRecord[] | undefined;
  let friends: FriendRecord[] | undefined;
  let settlements: SettlementRecord[] | undefined;

  const report = (e: unknown) => {
    if (!closed && onError) onError(e instanceof Error ? e : new Error(String(e)));
  };
  const isDenied = (e: unknown) => (e as { code?: string })?.code === 'permission-denied';

  const neededUserIds = (): Set<string> => {
    const ids = new Set<string>([uid]);
    for (const b of bills ?? []) for (const id of b.memberIds) ids.add(id);
    for (const f of friends ?? []) ids.add(f.id);
    for (const s of settlements ?? []) for (const id of s.memberIds) ids.add(id);
    return ids;
  };

  const ready = (): boolean => {
    if (!bills || !inbox || !friends || !settlements) return false;
    for (const b of bills) {
      // Hoá đơn vừa tạo, chưa lên server thì chưa có khoản nào được trả: chưa cần chờ trạng thái.
      const w = statusWatches.get(b.id);
      if (w ? !w.statuses : confirmedBills.has(b.id)) return false;
    }
    for (const id of neededUserIds()) if (!users.has(id)) return false;
    return true;
  };

  const flush = () => {
    scheduled = false;
    if (closed || !ready()) return;
    const statuses: DebtStatusRecord[] = [];
    for (const b of bills as BillRecord[]) statuses.push(...(statusWatches.get(b.id)?.statuses ?? []));
    const known = [...users.values()].filter((u): u is UserRecord => u != null);
    try {
      emit(new AppSnapshot(known, bills as BillRecord[], statuses, inbox as InboxRecord[], friends, settlements));
    } catch (e) {
      report(e);
    }
  };

  // Gom nhiều cập nhật liên tiếp thành một lần phát.
  const schedule = () => {
    if (scheduled || closed) return;
    scheduled = true;
    Promise.resolve().then(flush);
  };

  const syncUsers = () => {
    const need = neededUserIds();
    for (const id of need) {
      if (userUnsubs.has(id)) continue;
      userUnsubs.set(
        id,
        onSnapshot(
          doc(db, 'users', id),
          (s) => {
            users.set(id, s.exists() ? userFrom(s) : null);
            schedule();
          },
          (e) => {
            users.set(id, null);
            if (!isDenied(e)) report(e);
            schedule();
          },
        ),
      );
    }
    for (const [id, unsub] of userUnsubs) {
      if (need.has(id)) continue;
      unsub();
      userUnsubs.delete(id);
      users.delete(id);
    }
  };

  /**
   * debtStatuses của một hoá đơn được rules cho đọc khi mình nằm trong memberIds của hoá đơn theo server.
   * Nên chỉ gắn khi hoá đơn đã được server xác nhận (không còn ghi chờ), và thử lại nếu bị từ chối trong lúc
   * hoá đơn vẫn còn trong danh sách (trễ nhịp giữa hai truy vấn). Hết lượt thử thì coi như chưa có khoản nào trả.
   */
  const attachStatuses = (billId: string, attempt: number) => {
    const w: StatusWatch = { unsub: () => {} };
    statusWatches.set(billId, w);
    w.unsub = onSnapshot(
      query(collection(db, 'debtStatuses'), where('billId', '==', billId)),
      (s) => {
        w.statuses = s.docs.map(statusFrom);
        schedule();
      },
      (e) => {
        if (!isDenied(e)) {
          w.statuses = w.statuses ?? [];
          schedule();
          return report(e);
        }
        if (statusWatches.get(billId) !== w) return;
        const stillThere = () => !closed && (bills ?? []).some((b) => b.id === billId);
        if (attempt >= MAX_RETRY) {
          w.statuses = [];
          schedule();
          return;
        }
        statusWatches.delete(billId);
        setTimeout(() => {
          if (stillThere() && !statusWatches.has(billId)) attachStatuses(billId, attempt + 1);
          else schedule();
        }, 300 * (attempt + 1));
      },
    );
  };

  const syncStatuses = () => {
    const ids = new Set((bills ?? []).map((b) => b.id));
    for (const id of ids) {
      if (!statusWatches.has(id) && confirmedBills.has(id)) attachStatuses(id, 0);
    }
    for (const [id, w] of statusWatches) {
      if (ids.has(id)) continue;
      w.unsub();
      statusWatches.delete(id);
    }
  };

  const unsubBills = onSnapshot(
    query(collection(db, 'bills'), where('memberIds', 'array-contains', uid)),
    // includeMetadataChanges: cần biết lúc ghi chờ (hasPendingWrites) chuyển thành đã được server xác nhận.
    { includeMetadataChanges: true },
    (s) => {
      bills = s.docs.map(billFrom);
      confirmedBills = new Set(s.docs.filter((d) => !d.metadata.hasPendingWrites).map((d) => d.id));
      syncStatuses();
      syncUsers();
      schedule();
    },
    report,
  );

  const unsubInbox = onSnapshot(
    query(
      collection(db, 'inbox'),
      where('recipientId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(INBOX_LIMIT),
    ),
    (s) => {
      inbox = s.docs.map(inboxFrom);
      schedule();
    },
    report,
  );

  const unsubFriends = onSnapshot(
    collection(db, 'users', uid, 'friends'),
    (s) => {
      friends = s.docs.map(friendFrom);
      syncUsers();
      schedule();
    },
    (e) => {
      friends = [];
      if (!isDenied(e)) report(e);
      schedule();
    },
  );

  // Tất toán gộp: truy vấn phải có array-contains uid để rules chứng minh được quyền đọc.
  const unsubSettlements = onSnapshot(
    query(collection(db, 'settlements'), where('memberIds', 'array-contains', uid)),
    (s) => {
      settlements = s.docs.map(settlementFrom);
      syncUsers();
      schedule();
    },
    (e) => {
      settlements = [];
      if (!isDenied(e)) report(e);
      schedule();
    },
  );

  syncUsers(); // tài khoản của chính mình, trước cả khi biết hoá đơn

  return () => {
    closed = true;
    unsubBills();
    unsubInbox();
    unsubFriends();
    unsubSettlements();
    userUnsubs.forEach((u) => u());
    statusWatches.forEach((w) => w.unsub());
    userUnsubs.clear();
    statusWatches.clear();
  };
}
