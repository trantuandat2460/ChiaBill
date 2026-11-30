import { AppSnapshot } from '../AppSnapshot';
import type { GroupRecord, UserRecord } from '../records';

const user = (id: string, name: string, guest = false): UserRecord => ({
  id, name, guest, colorIndex: 0, phone: guest ? null : '09' + id.padStart(8, '0'),
  bankBin: null, accountNo: null, accountName: null, qrUpdatedAt: 0, createdAt: 0,
});
const group = (id: string, order: string[], active = order): GroupRecord => ({
  id, name: id, inviteCode: null, createdBy: order[0], createdAt: 0, memberOrder: order, activeMemberIds: active,
});

const users = [user('me', 'Đạt'), user('an', 'An'), user('binh', 'Bình'), user('chi', 'Chi'), user('guest-1', 'Dũng', true), user('lan', 'Lan')];

describe('AppSnapshot – bạn bè', () => {
  it('friends(): xếp theo tên, bỏ khách và người không còn tài khoản', () => {
    const s = new AppSnapshot(users, [], [], [], [], [
      { id: 'chi', addedAt: 1 }, { id: 'an', addedAt: 2 }, { id: 'guest-1', addedAt: 3 }, { id: 'gone', addedAt: 4 },
    ]);
    expect(s.friends().map((u) => u.name)).toEqual(['An', 'Chi']);
    expect(s.isFriend('chi')).toBe(true);
    expect(s.isFriend('binh')).toBe(false);
  });

  it('friendSuggestions(): người chung nhóm chưa là bạn, chung nhiều nhóm lên trước, bỏ khách', () => {
    const groups = [
      group('g1', ['me', 'an', 'binh', 'guest-1']),
      group('g2', ['me', 'binh', 'chi']),
      group('g3', ['lan', 'binh']), // mình không ở nhóm này
      group('g4', ['me', 'lan'], ['lan']), // mình đã rời
    ];
    const s = new AppSnapshot(users, groups, [], [], [], [{ id: 'an', addedAt: 1 }]);
    expect(s.friendSuggestions('me').map((x) => [x.user.id, x.sharedGroups])).toEqual([
      ['binh', 2],
      ['chi', 1],
    ]);
    expect(s.sharedGroupCount('me', 'binh')).toBe(2);
  });

  it('mặc định không có bạn (dữ liệu cũ, test cũ)', () => {
    expect(new AppSnapshot(users, [], [], [], []).friends()).toEqual([]);
  });
});
