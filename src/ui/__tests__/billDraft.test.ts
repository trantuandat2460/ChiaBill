import { Bill, BillSpec, SplitEngine } from '@/domain';
import {
  addPerson, applyReceipt, createDraft, draftFrom, referencedIds, removePerson, resolveGuests, toSpec, toggleParticipant,
} from '../bill/billDraft';

describe('billDraft', () => {
  it('hoá đơn mới: chỉ có mình, mình trả; chọn sẵn người thì cùng chia', () => {
    const d = createDraft('dat');
    expect(d.people).toEqual(['dat']);
    expect(d.payerId).toBe('dat');
    expect(d.id).toBeNull();
    expect(createDraft('dat', ['minh', 'dat']).participants).toEqual(['dat', 'minh']);
  });

  it('đi vòng Bill → nháp → spec không mất dữ liệu, giữ thứ tự người tham gia', () => {
    const spec = new BillSpec({ payerId: 'dat', subtotal: 400_000, participants: ['minh', 'dat'] });
    const bill = new Bill('b1', 'Lẩu', 123, 'dat', spec, 'AN_UONG');
    const d = draftFrom(bill);
    expect(d.id).toBe('b1');
    expect(d.date).toBe(123);
    expect(d.people).toEqual(['minh', 'dat']);
    const back = toSpec(d);
    expect(back.subtotal).toBe(400_000);
    expect(back.participants).toEqual(['minh', 'dat']);
    expect(referencedIds(d)).toEqual(['dat', 'minh']);
  });

  it('người trả không chia phần vẫn ở trong hoá đơn', () => {
    const spec = new BillSpec({ payerId: 'dat', subtotal: 100_000, participants: ['minh', 'lan'] });
    const d = draftFrom(new Bill('b', 'x', 1, 'dat', spec));
    expect(d.people).toEqual(['minh', 'lan', 'dat']);
  });

  it('thêm, bỏ người; bỏ người trả thì mình trả thay', () => {
    let d = createDraft('dat');
    d = addPerson(addPerson(d, 'minh'), 'lan');
    expect(addPerson(d, 'minh')).toBe(d);
    expect(d.participants).toEqual(['dat', 'minh', 'lan']);
    d = { ...d, payerId: 'minh' };
    d = removePerson(d, 'minh', 'dat');
    expect(d.people).toEqual(['dat', 'lan']);
    expect(d.participants).toEqual(['dat', 'lan']);
    expect(d.payerId).toBe('dat');
    expect(removePerson(d, 'dat', 'dat')).toBe(d); // không bỏ được chính mình
  });

  it('bật/tắt người chia giữ thứ tự hiển thị (đồng dư không đổi chủ khi bật lại)', () => {
    let d = createDraft('dat', ['minh', 'lan']);
    d = toggleParticipant(d, 'dat');
    expect(d.participants).toEqual(['minh', 'lan']);
    d = toggleParticipant(d, 'dat');
    expect(d.participants).toEqual(['dat', 'minh', 'lan']);
    expect(toggleParticipant(d, 'nguoi-la')).toBe(d);
    const r = SplitEngine.split(toSpec({ ...d, subtotal: 100_000 }), d.participants);
    expect(r.lineOf('dat')!.amount).toBe(33_334);
  });

  it('khách mới: id tạm được thay bằng id thật ở mọi chỗ', () => {
    let d = addPerson(createDraft('dat'), 'new-guest:1');
    d = { ...d, payerId: 'new-guest:1' };
    const r = resolveGuests(d, new Map([['new-guest:1', 'guest-abc']]));
    expect(r.payerId).toBe('guest-abc');
    expect(r.people).toEqual(['dat', 'guest-abc']);
    expect(r.participants).toEqual(['dat', 'guest-abc']);
  });
});

describe('applyReceipt', () => {
  const base = createDraft('dat', ['minh'], 1_000);

  it('điền tổng tiền, ngày, tiêu đề, danh mục; giữ người trả và người tham gia', () => {
    const { draft, filled } = applyReceipt(base, { title: 'Phở Thìn', total: 240_000, date: 500, category: 'AN_UONG' });
    expect(draft).toEqual({ ...base, title: 'Phở Thìn', subtotal: 240_000, date: 500, category: 'AN_UONG' });
    expect(filled).toEqual(['total', 'date', 'title', 'category']);
  });

  it('không ghi đè tiêu đề người dùng đã gõ, không đụng ô không đọc được', () => {
    const typed = { ...base, title: 'Ăn tối lớp', subtotal: 99 };
    const { draft, filled } = applyReceipt(typed, { title: 'Phở Thìn', total: null, date: null, category: null });
    expect(draft).toEqual(typed);
    expect(filled).toEqual([]);
  });
});
