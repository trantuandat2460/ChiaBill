import { Bill, BillSpec, type DebtStatus, Ledger } from '@/domain';
import { billStatus } from '../bill/billStatus';

const bill = new Bill('b', 'Lẩu', 1, 'dat', new BillSpec({ payerId: 'dat', subtotal: 300_000, participants: ['dat', 'minh', 'lan'] }));
const ledger = (st: Record<string, DebtStatus> = {}) => new Ledger([bill], new Map(Object.entries(st)));

describe('billStatus', () => {
  it('người trả: chờ bao nhiêu người, bao nhiêu tiền; xong hết thì DONE', () => {
    expect(billStatus(ledger(), 'b', 'dat')).toEqual({ kind: 'COLLECT', amount: 200_000, count: 2 });
    expect(billStatus(ledger({ 'b:minh': 'CONFIRMED' }), 'b', 'dat')).toEqual({ kind: 'COLLECT', amount: 100_000, count: 1 });
    expect(billStatus(ledger({ 'b:minh': 'CONFIRMED', 'b:lan': 'CONFIRMED' }), 'b', 'dat')).toEqual({ kind: 'DONE' });
  });

  it('người nợ: chưa trả, chờ xác nhận, bị báo chưa nhận, xong', () => {
    expect(billStatus(ledger(), 'b', 'minh')).toEqual({ kind: 'OWE', amount: 100_000 });
    expect(billStatus(ledger({ 'b:minh': 'MARKED_PAID' }), 'b', 'minh')).toEqual({ kind: 'WAITING', amount: 100_000 });
    expect(billStatus(ledger({ 'b:minh': 'DISPUTED' }), 'b', 'minh')).toEqual({ kind: 'OWE', amount: 100_000 });
    expect(billStatus(ledger({ 'b:minh': 'CONFIRMED' }), 'b', 'minh')).toEqual({ kind: 'DONE' });
  });

  it('không có khoản nào: NONE', () => {
    expect(billStatus(ledger(), 'b', 'nguoi-tao')).toEqual({ kind: 'NONE' });
    const solo = new Bill('s', 'x', 1, 'dat', new BillSpec({ payerId: 'dat', subtotal: 10, participants: ['dat'] }));
    expect(billStatus(new Ledger([solo], new Map()), 's', 'dat')).toEqual({ kind: 'NONE' });
  });
});
