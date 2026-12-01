import { Bill } from '../model/Bill';
import { BillSpec } from '../model/BillSpec';
import { type DebtStatus, debtKeyOf } from '../model/types';
import { Ledger } from '../ledger/Ledger';
import { PaymentStateMachine as PSM } from '../ledger/PaymentStateMachine';

const G = ['dat', 'minh', 'lan', 'hung'];

function demo(st: Map<string, DebtStatus>): Ledger {
  const bills = [
    new Bill('b1', 'Lẩu', 1, 'minh', new BillSpec({ payerId: 'minh', subtotal: 1_140_000, participants: G })),
    new Bill('b3', 'Xăng', 2, 'lan', new BillSpec({ payerId: 'lan', subtotal: 420_000, participants: G })),
  ];
  return new Ledger(bills, st);
}

describe('Ledger', () => {
  it('sinh khoản nợ từ hoá đơn', () => {
    const l = demo(new Map());
    expect(l.debts()).toHaveLength(6);
    const d = l.debt(debtKeyOf('b1', 'dat'));
    expect(d?.creditorId).toBe('minh');
    expect(d?.amount).toBe(285_000);
    expect(d?.status).toBe('PENDING');
    expect(l.owedBy('dat')).toBe(285_000 + 105_000);
    expect(l.owedBy('dat', 'b3')).toBe(105_000);
    expect(l.owedTo('minh')).toBe(3 * 285_000);
    expect(l.openDebtCount('b1')).toBe(3);
  });

  it('khoản đã xác nhận không tính vào số dư', () => {
    const l = demo(new Map<string, DebtStatus>([[debtKeyOf('b3', 'dat'), 'CONFIRMED']]));
    expect(l.owedBy('dat')).toBe(285_000);
    expect(l.openDebtCount('b3')).toBe(2);
  });

  it('đồng dư về người đứng đầu danh sách tham gia của chính hoá đơn', () => {
    const order = ['lan', 'dat', 'minh'];
    const b = new Bill('b9', 'Taxi', 3, 'dat', new BillSpec({ payerId: 'dat', subtotal: 100, participants: order }));
    const l = new Ledger([b], new Map());
    expect(l.splitOf('b9')?.lines.map((x) => [x.memberId, x.amount])).toEqual([['lan', 34], ['dat', 33], ['minh', 33]]);
    expect(l.debt(debtKeyOf('b9', 'lan'))?.amount).toBe(34);
  });

  it('người trả không chia phần thì không nợ chính mình, phần 0đ không thành khoản nợ', () => {
    const b = new Bill('b7', 'Quà', 4, 'dat', new BillSpec({ payerId: 'dat', subtotal: 2, participants: ['minh', 'lan', 'hung'] }));
    const l = new Ledger([b], new Map());
    expect(l.debtsOfBill('b7').map((d) => [d.debtorId, d.amount])).toEqual([['minh', 1], ['lan', 1]]);
  });

  it('máy trạng thái', () => {
    expect(PSM.canApply('PENDING', 'MARK_PAID', 'DEBTOR')).toBe(true);
    expect(PSM.canApply('PENDING', 'MARK_PAID', 'CREDITOR')).toBe(false);
    expect(PSM.canApply('MARKED_PAID', 'CONFIRM', 'DEBTOR')).toBe(false);
    expect(PSM.canApply('MARKED_PAID', 'CONFIRM', 'CREDITOR')).toBe(true);
    expect(PSM.canApply('MARKED_PAID', 'DISPUTE', 'CREDITOR')).toBe(true);
    expect(PSM.canApply('PENDING', 'DISPUTE', 'CREDITOR')).toBe(false);
    expect(PSM.canApply('PENDING', 'CONFIRM', 'CREDITOR')).toBe(true);
    expect(PSM.canApply('DISPUTED', 'MARK_PAID', 'DEBTOR')).toBe(true);
    expect(PSM.canApply('CONFIRMED', 'CONFIRM', 'CREDITOR')).toBe(false);
    expect(PSM.canApply('PENDING', 'MARK_PAID', 'OTHER')).toBe(false);
    expect(() => PSM.apply('CONFIRMED', 'MARK_PAID', 'DEBTOR')).toThrow();
    expect(PSM.roleOf('dat', 'dat', 'minh')).toBe('DEBTOR');
  });
});
