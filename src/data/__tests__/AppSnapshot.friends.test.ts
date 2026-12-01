import { AppSnapshot } from '../AppSnapshot';
import type { BillRecord, UserRecord } from '../records';

const user = (id: string, name: string, guest = false): UserRecord => ({
  id, name, guest, colorIndex: 0, phone: guest ? null : '09' + id.padStart(8, '0'),
  bankBin: null, accountNo: null, accountName: null, qrUpdatedAt: 0, createdAt: 0,
});
const bill = (id: string, payerId: string, participants: string[], createdAt = 0, createdBy = payerId): BillRecord => ({
  id, title: id, payerId, subtotal: 300_000, participants,
  memberIds: [...new Set([createdBy, payerId, ...participants])],
  category: 'KHAC', createdBy, createdAt, updatedAt: createdAt,
});

const users = [user('me', 'Đạt'), user('an', 'An'), user('binh', 'Bình'), user('chi', 'Chi'), user('guest-1', 'Dũng', true), user('lan', 'Lan')];

describe('AppSnapshot – bạn bè', () => {
  it('friends(): xếp theo tên, bỏ khách và người không còn tài khoản', () => {
    const s = new AppSnapshot(users, [], [], [], [
      { id: 'chi', addedAt: 1 }, { id: 'an', addedAt: 2 }, { id: 'guest-1', addedAt: 3 }, { id: 'gone', addedAt: 4 },
    ]);
    expect(s.friends().map((u) => u.name)).toEqual(['An', 'Chi']);
    expect(s.isFriend('chi')).toBe(true);
    expect(s.isFriend('binh')).toBe(false);
  });

  it('friendSuggestions(): người chung hoá đơn chưa là bạn, chung nhiều hoá đơn lên trước, bỏ khách', () => {
    const bills = [
      bill('b1', 'me', ['me', 'an', 'binh', 'guest-1']),
      bill('b2', 'binh', ['me', 'chi']),
      bill('b3', 'lan', ['lan', 'binh']), // không có mình
    ];
    const s = new AppSnapshot(users, bills, [], [], [{ id: 'an', addedAt: 1 }]);
    expect(s.friendSuggestions('me').map((x) => [x.user.id, x.sharedBills])).toEqual([
      ['binh', 2],
      ['chi', 1],
    ]);
    expect(s.sharedBillCount('me', 'binh')).toBe(2);
  });

  it('mặc định không có bạn', () => {
    expect(new AppSnapshot(users, [], [], []).friends()).toEqual([]);
  });
});

describe('AppSnapshot – hoá đơn', () => {
  it('bills(): mới nhất trước; peopleOf(): người trả, người tham gia, rồi người tạo', () => {
    const s = new AppSnapshot(users, [bill('cu', 'me', ['me', 'an'], 1), bill('moi', 'an', ['binh', 'chi'], 5, 'me')], [], []);
    expect(s.bills().map((b) => b.id)).toEqual(['moi', 'cu']);
    expect(s.peopleOf('moi')).toEqual(['an', 'binh', 'chi', 'me']);
    expect(s.ledger().owedTo('an', 'moi')).toBe(300_000);
  });

  it('hoá đơn hỏng (số tiền âm) không làm sập snapshot và không sinh khoản nợ', () => {
    const broken = { ...bill('x', 'me', ['me', 'an']), subtotal: -1 };
    const s = new AppSnapshot(users, [broken, bill('ok', 'me', ['me', 'an'])], [], []);
    expect(s.ledger().debtsOfBill('x')).toEqual([]);
    expect(s.ledger().debtsOfBill('ok').map((d) => d.amount)).toEqual([150_000]);
  });
});
