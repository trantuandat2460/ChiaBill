import { Bill, BillSpec, type DebtStatus, Ledger, PairSettlement, TransferContent } from '@/domain';

// Đạt trả Lẩu 400k chia 4 (Đạt, Bình, Chi, Lan) → Bình, Chi, Lan nợ Đạt 100k.
// Bình trả Xe 240k chia 2 (Bình, Đạt) → Đạt nợ Bình 120k.
// Bình trả Cà phê 90k chia 3 (Bình, Đạt, Chi) → Đạt nợ Bình 30k, Chi nợ Bình 30k.
const bills = [
  new Bill('lau', 'Lẩu', 1, 'dat', new BillSpec({ payerId: 'dat', subtotal: 400_000, participants: ['dat', 'binh', 'chi', 'lan'] })),
  new Bill('xe', 'Xe', 2, 'binh', new BillSpec({ payerId: 'binh', subtotal: 240_000, participants: ['binh', 'dat'] })),
  new Bill('cafe', 'Cà phê', 3, 'binh', new BillSpec({ payerId: 'binh', subtotal: 90_000, participants: ['binh', 'dat', 'chi'] })),
];
const ledger = (st: Record<string, DebtStatus> = {}) => new Ledger(bills, new Map(Object.entries(st)));

describe('gộp nợ theo người', () => {
  it('bù trừ hai chiều qua nhiều hoá đơn', () => {
    const p = ledger().pair('dat', 'binh');
    expect(p.theyOweTotal).toBe(100_000);
    expect(p.iOweTotal).toBe(150_000);
    expect(p.net).toBe(-50_000); // Đạt cần trả Bình 50k thay vì chuyển qua lại 150k và 100k
    expect(p.iOwe.map((d) => d.billId).sort()).toEqual(['cafe', 'xe']);
    expect(ledger().pair('binh', 'dat').net).toBe(50_000);
  });

  it('pairs(): mỗi người một dòng, số ròng lớn trước, chỉ tính khoản chưa xong', () => {
    const l = ledger({ 'lau:lan': 'CONFIRMED' });
    expect(l.pairs('dat').map((p) => [p.otherId, p.net])).toEqual([['chi', 100_000], ['binh', -50_000]]);
    expect(l.pairs('chi').map((p) => [p.otherId, p.net])).toEqual([['dat', -100_000], ['binh', -30_000]]);
    expect(l.pair('dat', 'lan').net).toBe(0);
    expect(l.pair('dat', 'lan').theyOwe).toEqual([]);
  });

  it('luồng đầy đủ: trả số ròng → người nhận xác nhận và bù trừ → người trả xác nhận bù trừ', () => {
    // 1. Đạt (phải trả 50k) báo đã chuyển: hai khoản của Đạt → MARKED_PAID, khoản Bình nợ chưa đụng tới
    const pay = PairSettlement.planPairAction(ledger().pair('dat', 'binh'), 'PAY');
    expect(pay.map((s) => [s.debt.key, s.to])).toEqual([['xe:dat', 'MARKED_PAID'], ['cafe:dat', 'MARKED_PAID']]);
    let st: Record<string, DebtStatus> = { 'xe:dat': 'MARKED_PAID', 'cafe:dat': 'MARKED_PAID' };
    expect(PairSettlement.pairState(ledger(st).pair('dat', 'binh'))).toBe('WAITING');
    expect(PairSettlement.pairState(ledger(st).pair('binh', 'dat'))).toBe('TO_CONFIRM');
    // Đạt không được "Đã nhận" khi mình là bên phải trả
    expect(PairSettlement.planPairAction(ledger(st).pair('dat', 'binh'), 'SETTLE')).toEqual([]);

    // 2. Bình xác nhận: khoản của Đạt → CONFIRMED, khoản Bình nợ Đạt → MARKED_PAID (trả bằng bù trừ)
    const settle = PairSettlement.planPairAction(ledger(st).pair('binh', 'dat'), 'SETTLE');
    expect(settle.map((s) => [s.debt.key, s.to])).toEqual([
      ['xe:dat', 'CONFIRMED'], ['cafe:dat', 'CONFIRMED'], ['lau:binh', 'MARKED_PAID'],
    ]);
    st = { 'xe:dat': 'CONFIRMED', 'cafe:dat': 'CONFIRMED', 'lau:binh': 'MARKED_PAID' };
    expect(PairSettlement.pairState(ledger(st).pair('dat', 'binh'))).toBe('TO_CONFIRM');

    // 3. Đạt xác nhận phần bù trừ → hết khoản giữa hai người
    const last = PairSettlement.planPairAction(ledger(st).pair('dat', 'binh'), 'SETTLE');
    expect(last.map((s) => [s.debt.key, s.to])).toEqual([['lau:binh', 'CONFIRMED']]);
    st['lau:binh'] = 'CONFIRMED';
    expect(ledger(st).pairs('dat').some((p) => p.otherId === 'binh')).toBe(false);
  });

  it('báo chưa nhận được: chỉ khoản đã báo chuyển, rồi người trả báo chuyển lại được', () => {
    const st: Record<string, DebtStatus> = { 'xe:dat': 'MARKED_PAID' };
    const d = PairSettlement.planPairAction(ledger(st).pair('binh', 'dat'), 'DISPUTE');
    expect(d.map((s) => [s.debt.key, s.to])).toEqual([['xe:dat', 'DISPUTED']]);
    const after = ledger({ 'xe:dat': 'DISPUTED' }).pair('dat', 'binh');
    expect(PairSettlement.pairState(after)).toBe('DISPUTED');
    expect(PairSettlement.planPairAction(after, 'PAY').map((s) => s.debt.key)).toEqual(['xe:dat', 'cafe:dat']);
  });

  it('khách: không bù trừ, chỉ xác nhận phần nhận', () => {
    const p = ledger().pair('dat', 'lan');
    expect(PairSettlement.planPairAction(p, 'SETTLE', { offset: false }).map((s) => s.debt.key)).toEqual(['lau:lan']);
  });

  it('nợ nhau bằng nhau: trạng thái EVEN, bù trừ hết bằng SETTLE', () => {
    const eq = [
      new Bill('a', 'A', 1, 'x', new BillSpec({ payerId: 'x', subtotal: 100, participants: ['x', 'y'] })),
      new Bill('b', 'B', 2, 'y', new BillSpec({ payerId: 'y', subtotal: 100, participants: ['x', 'y'] })),
    ];
    const p = new Ledger(eq, new Map()).pair('x', 'y');
    expect(p.net).toBe(0);
    expect(PairSettlement.pairState(p)).toBe('EVEN');
    expect(PairSettlement.planPairAction(p, 'SETTLE').map((s) => [s.debt.key, s.to])).toEqual([
      ['a:y', 'CONFIRMED'], ['b:x', 'MARKED_PAID'],
    ]);
  });

  it('pairTotals: tổng phải trả / phải thu sau bù trừ', () => {
    expect(PairSettlement.pairTotals(ledger().pairs('dat'))).toEqual({ toPay: 50_000, toCollect: 200_000 });
  });

  it('nội dung chuyển khoản gộp', () => {
    expect(TransferContent.forPair(3, 'Đạt Trần')).toBe('CB GOP 3 KHOAN DAT TRAN');
  });
});
