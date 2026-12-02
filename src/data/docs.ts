import type { DocumentData, DocumentSnapshot, QueryDocumentSnapshot } from 'firebase/firestore';
import { colorIndexFor } from './mappers';
import type {
  BillRecord,
  DebtStatusRecord,
  FriendRecord,
  InboxRecord,
  SettlementRecord,
  UserRecord,
} from './records';
import type { SettlementLine, Transfer } from '@/domain';

type Snap = DocumentSnapshot<DocumentData> | QueryDocumentSnapshot<DocumentData>;

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strArray = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Chuyển tài liệu Firestore thành bản ghi có kiểu. Trường thiếu hoặc sai kiểu lấy giá trị mặc định. */
export function friendFrom(s: Snap): FriendRecord {
  return { id: s.id, addedAt: num((s.data() ?? {}).addedAt) };
}

export function userFrom(s: Snap): UserRecord {
  const d = s.data() ?? {};
  return {
    id: s.id,
    name: str(d.name),
    colorIndex: num(d.colorIndex, colorIndexFor(s.id)),
    guest: d.guest === true,
    phone: strOrNull(d.phone),
    bankBin: strOrNull(d.bankBin),
    accountNo: strOrNull(d.accountNo),
    accountName: strOrNull(d.accountName),
    qrUpdatedAt: num(d.qrUpdatedAt),
    createdAt: num(d.createdAt),
    createdBy: strOrNull(d.createdBy),
  };
}

export function billFrom(s: Snap): BillRecord {
  const d = s.data() ?? {};
  return {
    id: s.id,
    title: str(d.title),
    payerId: str(d.payerId),
    subtotal: num(d.subtotal),
    participants: strArray(d.participants),
    memberIds: strArray(d.memberIds),
    category: str(d.category, 'KHAC'),
    createdBy: strOrNull(d.createdBy),
    createdAt: num(d.createdAt),
    updatedAt: num(d.updatedAt),
  };
}

export function statusFrom(s: Snap): DebtStatusRecord {
  const d = s.data() ?? {};
  return {
    key: s.id,
    billId: str(d.billId),
    debtorId: str(d.debtorId),
    status: str(d.status, 'PENDING'),
    updatedAt: num(d.updatedAt),
  };
}

export function inboxFrom(s: Snap): InboxRecord {
  const d = s.data() ?? {};
  return {
    id: s.id,
    recipientId: str(d.recipientId),
    fromId: str(d.fromId),
    message: str(d.message),
    billId: strOrNull(d.billId),
    debtKey: strOrNull(d.debtKey),
    settlementId: strOrNull(d.settlementId),
    createdAt: num(d.createdAt),
  };
}

function lineFrom(v: unknown): SettlementLine | null {
  if (typeof v !== 'object' || v == null) return null;
  const d = v as Record<string, unknown>;
  const key = str(d.key);
  if (key === '') return null;
  return {
    key,
    billId: str(d.billId),
    title: str(d.title, 'Hoá đơn'),
    date: num(d.date),
    debtorId: str(d.debtorId),
    creditorId: str(d.creditorId),
    amount: num(d.amount),
  };
}

function transferFrom(v: unknown): Transfer | null {
  if (typeof v !== 'object' || v == null) return null;
  const d = v as Record<string, unknown>;
  const from = str(d.from);
  const to = str(d.to);
  return from && to ? { from, to, amount: num(d.amount) } : null;
}

export function linesFrom(v: unknown): SettlementLine[] {
  return (Array.isArray(v) ? v : []).map(lineFrom).filter((l): l is SettlementLine => l != null);
}

export function settlementFrom(s: Snap): SettlementRecord {
  const d = s.data() ?? {};
  return {
    id: s.id,
    createdBy: str(d.createdBy),
    memberIds: strArray(d.memberIds),
    transfers: (Array.isArray(d.transfers) ? d.transfers : []).map(transferFrom).filter((t): t is Transfer => t != null),
    debtKeys: strArray(d.debtKeys),
    lines: linesFrom(d.lines),
    approvedBy: strArray(d.approvedBy),
    status: str(d.status, 'OPEN'),
    cancelledBy: strOrNull(d.cancelledBy),
    cancelReason: strOrNull(d.cancelReason),
    createdAt: num(d.createdAt),
    updatedAt: num(d.updatedAt),
  };
}
