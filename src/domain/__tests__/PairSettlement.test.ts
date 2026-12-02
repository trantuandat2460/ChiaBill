import { Bill, BillSpec, type DebtStatus, Ledger, PairSettlement, type Settlement } from '@/domain';

// Đạt trả Lẩu 400k chia 4 (Đạt, Bình, Chi, Lan) → Bình, Chi, Lan nợ Đạt 100k.
// Bình trả Xe 240k chia 2 (Bình, Đạt) → Đạt nợ Bình 120k.
// Bình trả Cà phê 90k chia 3 (Bình, Đạt, Chi) → Đạt nợ Bình 30k, Chi nợ Bình 30k.
const D1 = new Date(2026, 11, 1).getTime();
const bills = [
  new Bill('lau', 'Lẩu', D1, 'dat', new BillSpec({ payerId: 'dat', subtotal: 400_000, participants: ['dat', 'binh', 'chi', 'lan'] })),
  new Bill('xe', 'Xe', D1 + 1, 'binh', new BillSpec({ payerId: 'binh', subtotal: 240_000, participants: ['binh', 'dat'] })),
  new Bill('cafe', 'Cà phê', D1 + 2, 'binh', new BillSpec({ payerId: 'binh', subtotal: 90_000, participants: ['binh', 'dat', 'chi'] })),
];
const info = (id: string) => {
  const b = bills.find((x) => x.id === id)!;
  return { title: b.title, date: b.createdAt };
};
const ledger = (st: Record<string, DebtStatus> = {}) => new Ledger(bills, new Map(Object.entries(st)));
const names: Record<string, string> = { dat: 'Đạt', binh: 'Bình', chi: 'Chi', lan: 'Lan' };
const name = (id: string) => names[id];
const steps = (plan: ReturnType<typeof PairSettlement.planConfirm>) =>
  'error' in plan ? plan.error : plan.steps.map((x) => [x.key, x.to]);

/** Lần tất toán Đạt lập khi trả Bình. */
function datPaysBinh(st: Record<string, DebtStatus> = {}): Settlement {
  const p = ledger(st).pair('dat', 'binh');
  return {
    id: 's1', fromId: 'dat', toId: 'binh', amount: -p.net, status: 'MARKED_PAID', createdAt: 1, updatedAt: 1,
    lines: PairSettlement.linesOf(p, info),
  };
}

describe('tất toán gộp theo người', () => {
  it('bù trừ hai chiều qua nhiều hoá đơn', () => {
    const p = ledger().pair('dat', 'binh');
    expect(p.theyOweTotal).toBe(100_000);
    expect(p.iOweTotal).toBe(150_000);
    expect(p.net).toBe(-50_000); // Đạt chuyển Bình 50k thay vì chuyển qua lại 150k và 100k
    expect(ledger().pair('binh', 'dat').net).toBe(50_000);
  });

  it('pairs(): mỗi người một dòng, số ròng lớn trước, chỉ tính khoản chưa xong', () => {
    const l = ledger({ 'lau:lan': 'CONFIRMED' });
    expect(l.pairs('dat').map((p) => [p.otherId, p.net])).toEqual([['chi', 100_000], ['binh', -50_000]]);
    expect(l.pairs('chi').map((p) => [p.otherId, p.net])).toEqual([['dat', -100_000], ['binh', -30_000]]);
    expect(l.pair('dat', 'lan').net).toBe(0);
  });

  it('bảng tất toán: hoá đơn hai chiều và phép trừ', () => {
    const s = datPaysBinh();
    expect(s.lines.map((l) => [l.title, l.debtorId, l.amount])).toEqual([
      ['Xe', 'dat', 120_000], ['Cà phê', 'dat', 30_000], ['Lẩu', 'binh', 100_000],
    ]);
    const ex = PairSettlement.explain(s, name);
    expect([ex.fromTotal, ex.toTotal, ex.amount, ex.billCount]).toEqual([150_000, 100_000, 50_000, 3]);
    expect(ex.text).toBe([
      'Tất toán giữa Đạt và Bình',
      'Đạt nợ Bình 150.000đ:',
      '- Xe (01/12): 120.000đ',
      '- Cà phê (01/12): 30.000đ',
      'Bình nợ Đạt 100.000đ:',
      '- Lẩu (01/12): 100.000đ',
      'Bù trừ: 150.000đ − 100.000đ = 50.000đ',
      '→ Đạt chuyển Bình 50.000đ là xong cả 3 hoá đơn.',
    ].join('\n'));
    expect(ex.summary).toBe('Đạt nợ Bình 150.000đ (Xe, Cà phê) − Bình nợ Đạt 100.000đ (Lẩu) = 50.000đ');
    expect(PairSettlement.transferMemo(s, 'Đạt')).toBe('CB XE CA PHE TRU LAU');
  });

  it('nội dung chuyển khoản quá 25 ký tự thì rút gọn', () => {
    const s = { ...datPaysBinh(), lines: datPaysBinh().lines.map((l) => ({ ...l, title: 'Tiệc sinh nhật ' + l.title })) };
    expect(PairSettlement.transferMemo(s, 'Đạt Trần')).toBe('CB TT 3 HD DAT TRAN');
  });

  it('một lần chuyển, người nhận xác nhận một lần là xong cả hai chiều', () => {
    // 1. Đạt báo đã chuyển 50k: chỉ khoản của Đạt → MARKED_PAID; khoản Bình nợ nằm trong bảng, chưa đổi
    const pay = PairSettlement.planPay(ledger().pair('dat', 'binh'), 'dat');
    expect(steps(pay)).toEqual([['xe:dat', 'MARKED_PAID'], ['cafe:dat', 'MARKED_PAID']]);
    expect('amount' in pay && pay.amount).toBe(50_000);
    const st: Record<string, DebtStatus> = { 'xe:dat': 'MARKED_PAID', 'cafe:dat': 'MARKED_PAID' };
    const s = datPaysBinh();
    expect(PairSettlement.pairState(ledger(st).pair('dat', 'binh'), 'dat', s)).toBe('WAITING');
    expect(PairSettlement.pairState(ledger(st).pair('binh', 'dat'), 'binh', s)).toBe('TO_CONFIRM');

    // 2. Bình xác nhận: mọi khoản của cả hai chiều → CONFIRMED, không còn bước nào cho Đạt
    const l = ledger(st);
    const ok = PairSettlement.planConfirm(s, 'binh', (k) => l.debt(k));
    expect(steps(ok)).toEqual([['xe:dat', 'CONFIRMED'], ['cafe:dat', 'CONFIRMED'], ['lau:binh', 'CONFIRMED']]);
    const done = ledger({ 'xe:dat': 'CONFIRMED', 'cafe:dat': 'CONFIRMED', 'lau:binh': 'CONFIRMED' });
    expect(done.pairs('dat').some((p) => p.otherId === 'binh')).toBe(false);

    // Đạt không tự xác nhận được lần mình lập
    expect(steps(PairSettlement.planConfirm(s, 'dat', (k) => l.debt(k)))).toBe('Chỉ người nhận tiền xác nhận được.');
  });

  it('chưa nhận được: chỉ khoản người trả đã báo chuyển → DISPUTED, phần bù trừ giữ nguyên; trả lại được', () => {
    const st: Record<string, DebtStatus> = { 'xe:dat': 'MARKED_PAID', 'cafe:dat': 'MARKED_PAID' };
    const l = ledger(st);
    expect(steps(PairSettlement.planDispute(datPaysBinh(), 'binh', (k) => l.debt(k)))).toEqual([
      ['xe:dat', 'DISPUTED'], ['cafe:dat', 'DISPUTED'],
    ]);
    const after = ledger({ 'xe:dat': 'DISPUTED', 'cafe:dat': 'DISPUTED' }).pair('dat', 'binh');
    expect(after.net).toBe(-50_000); // số ròng không đổi vì phần bù trừ chưa bị đụng
    expect(PairSettlement.pairState(after, 'dat')).toBe('DISPUTED');
    expect(steps(PairSettlement.planPay(after, 'dat'))).toEqual([['xe:dat', 'MARKED_PAID'], ['cafe:dat', 'MARKED_PAID']]);
  });

  it('khoản đổi sau khi lập (sửa hoá đơn, trả riêng) thì không xác nhận gộp được', () => {
    const s = datPaysBinh();
    const st: Record<string, DebtStatus> = { 'xe:dat': 'MARKED_PAID', 'cafe:dat': 'MARKED_PAID', 'lau:binh': 'MARKED_PAID' };
    const l = ledger(st);
    expect(steps(PairSettlement.planConfirm(s, 'binh', (k) => l.debt(k)))).toMatch(/Khoản “Lẩu” đã thay đổi/);
    const edited = { ...s, lines: s.lines.map((x) => (x.key === 'xe:dat' ? { ...x, amount: 1 } : x)) };
    const l2 = ledger({ 'xe:dat': 'MARKED_PAID', 'cafe:dat': 'MARKED_PAID' });
    expect(steps(PairSettlement.planConfirm(edited, 'binh', (k) => l2.debt(k)))).toMatch(/Khoản “Xe” đã thay đổi/);
  });

  it('không lập được khi mình là bên được trả, hoặc người kia đã báo trả riêng', () => {
    expect(steps(PairSettlement.planPay(ledger().pair('binh', 'dat'), 'binh'))).toMatch(/Người kia mới là bên cần trả/);
    expect(steps(PairSettlement.planPay(ledger({ 'lau:binh': 'MARKED_PAID' }).pair('dat', 'binh'), 'dat'))).toMatch(/báo trả riêng/);
  });

  it('chỉ một chiều (vd khách): bên được trả ghi nhận đã nhận đủ', () => {
    expect(steps(PairSettlement.planCollect(ledger().pair('dat', 'lan')))).toEqual([['lau:lan', 'CONFIRMED']]);
    expect(steps(PairSettlement.planCollect(ledger().pair('binh', 'dat')))).toMatch(/nợ qua lại/);
  });

  it('nợ nhau bằng nhau: EVEN, bù trừ hết với số tiền 0', () => {
    const eq = [
      new Bill('a', 'A', 1, 'x', new BillSpec({ payerId: 'x', subtotal: 100, participants: ['x', 'y'] })),
      new Bill('b', 'B', 2, 'y', new BillSpec({ payerId: 'y', subtotal: 100, participants: ['x', 'y'] })),
    ];
    const l = new Ledger(eq, new Map());
    const p = l.pair('x', 'y');
    expect(PairSettlement.pairState(p, 'x')).toBe('EVEN');
    const pay = PairSettlement.planPay(p, 'x');
    expect('amount' in pay && pay.amount).toBe(0);
    const s: Settlement = {
      id: 'e', fromId: 'x', toId: 'y', amount: 0, status: 'MARKED_PAID', createdAt: 1, updatedAt: 1,
      lines: PairSettlement.linesOf(p, (id) => ({ title: id, date: 0 })),
    };
    const l2 = new Ledger(eq, new Map([['b:x', 'MARKED_PAID' as DebtStatus]]));
    expect(steps(PairSettlement.planConfirm(s, 'y', (k) => l2.debt(k)))).toEqual([['b:x', 'CONFIRMED'], ['a:y', 'CONFIRMED']]);
    expect(PairSettlement.explain(s, (id) => id.toUpperCase()).text.endsWith('không cần chuyển tiền; xong cả 2 hoá đơn.')).toBe(true);
  });

  it('pairTotals và pendingBetween', () => {
    expect(PairSettlement.pairTotals(ledger().pairs('dat'))).toEqual({ toPay: 50_000, toCollect: 200_000 });
    const s = datPaysBinh();
    expect(PairSettlement.pendingBetween([s], 'binh', 'dat')?.id).toBe('s1');
    expect(PairSettlement.pendingBetween([{ ...s, status: 'CONFIRMED' }], 'binh', 'dat')).toBeNull();
  });
});
