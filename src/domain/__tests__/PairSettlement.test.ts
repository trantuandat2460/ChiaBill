import { Bill, BillSpec, type DebtStatus, Ledger, PairSettlement, type Settlement, Settlements } from '@/domain';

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

const saved = (d: ReturnType<typeof PairSettlement.pairDraft>, extra: Partial<Settlement> = {}): Settlement => ({
  ...d, id: 's1abcd', createdBy: d.memberIds[0], approvedBy: [], status: 'OPEN', cancelledBy: null, cancelReason: null,
  createdAt: 1, updatedAt: 1, ...extra,
});

describe('tất toán hai người', () => {
  it('bù trừ hai chiều qua nhiều hoá đơn', () => {
    const p = ledger().pair('dat', 'binh');
    expect([p.theyOweTotal, p.iOweTotal, p.net]).toEqual([100_000, 150_000, -50_000]);
    expect(ledger().pair('binh', 'dat').net).toBe(50_000);
  });

  it('pairs(): mỗi người một dòng, số ròng lớn trước, chỉ tính khoản chưa xong', () => {
    const l = ledger({ 'lau:lan': 'CONFIRMED' });
    expect(l.pairs('dat').map((p) => [p.otherId, p.net])).toEqual([['chi', 100_000], ['binh', -50_000]]);
    expect(l.pair('dat', 'lan').net).toBe(0);
  });

  it('một lần chuyển số ròng, bảng tất toán và nội dung chuyển khoản', () => {
    const d = PairSettlement.pairDraft('dat', ledger().pair('dat', 'binh'), info);
    expect(d.memberIds).toEqual(['dat', 'binh']);
    expect(d.transfers).toEqual([{ from: 'dat', to: 'binh', amount: 50_000 }]);
    const ex = Settlements.explain(d, name);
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
    expect(Settlements.transferMemo(d, d.transfers[0], 'Đạt', 's1')).toBe('CB XE CA PHE TRU LAU');
    const long = { ...d, lines: d.lines.map((l) => ({ ...l, title: 'Tiệc sinh nhật ' + l.title })) };
    expect(Settlements.transferMemo(long, d.transfers[0], 'Đạt Trần', 's1')).toBe('CB TT 3 HD DAT TRAN');
  });

  it('mỗi bên một lần bấm: Đạt "Tôi đã chuyển", Bình "Đã nhận đủ"', () => {
    const d = PairSettlement.pairDraft('dat', ledger().pair('dat', 'binh'), info);
    const s = saved(d, { approvedBy: ['dat'] });
    expect(Settlements.myStep(saved(d), 'dat')).toBe('TO_PAY');
    expect(Settlements.myStep(saved(d), 'binh')).toBe('WAITING_PAYMENT');
    expect(Settlements.myStep(s, 'dat')).toBe('WAITING');
    expect(Settlements.myStep(s, 'binh')).toBe('TO_CONFIRM');
    expect(PairSettlement.pairState(ledger().pair('dat', 'binh'), 'dat', s)).toBe('WAITING');
    expect(PairSettlement.pairState(ledger().pair('binh', 'dat'), 'binh', s)).toBe('TO_CONFIRM');
    expect(Settlements.verifyFor(s, 'binh', (k) => ledger().debt(k))).toBeNull();
  });

  it('chỉ một chiều (vd khách): bên được trả ghi nhận đã nhận đủ', () => {
    expect(PairSettlement.planCollect(ledger().pair('dat', 'lan'))).toEqual({
      steps: [{ key: 'lau:lan', billId: 'lau', debtorId: 'lan', from: 'PENDING', to: 'CONFIRMED' }],
    });
    expect('error' in PairSettlement.planCollect(ledger().pair('binh', 'dat'))).toBe(true);
  });

  it('pairTotals', () => {
    expect(PairSettlement.pairTotals(ledger().pairs('dat'))).toEqual({ toPay: 50_000, toCollect: 200_000 });
  });
});

// ---------------------------------------------------------------- nhiều người, không chung hoá đơn

const line = (key: string, debtorId: string, creditorId: string, amount: number, title = key) => ({
  key: `${key}:${debtorId}`, billId: key, title, date: D1, debtorId, creditorId, amount,
});
// A nợ B 100k (Lẩu, chỉ A và B), B nợ C 100k (Xe, chỉ B và C), C nợ A 100k (Cà phê, chỉ C và A).
const ab = line('lau', 'A', 'B', 100_000, 'Lẩu');
const bc = line('xe', 'B', 'C', 100_000, 'Xe');
const ca = line('cafe', 'C', 'A', 100_000, 'Cà phê');
const N = (id: string) => ({ A: 'An', B: 'Bình', C: 'Chi', D: 'Dũng' })[id] ?? id;

describe('tất toán chung nhiều người', () => {
  it('vòng A→B→C→A: bù trừ hết, không ai chuyển tiền; ai lập cũng ra cùng một kế hoạch', () => {
    const shared = new Map([['A', [ab, ca]], ['B', [ab, bc]], ['C', [bc, ca]]]);
    for (const me of ['A', 'B', 'C']) {
      const lines = Settlements.circleLines(me, shared.get(me)!, shared);
      expect(lines.map((l) => l.key).sort()).toEqual([ab.key, bc.key, ca.key].sort());
      const d = Settlements.draftOf(lines, me);
      expect(d.transfers).toEqual([]);
      expect(Settlements.worthIt(d)).toBe(true); // 0 lần chuyển thay vì 3
    }
    const d = Settlements.draftOf([ab, bc, ca], 'A');
    expect(Settlements.partSentence(d, 'B', N)).toBe('bạn không cần chuyển gì, chỉ cần bấm Đồng ý');
    expect(Settlements.explain(d, N).text).toBe([
      'Tất toán chung giữa An, Bình, Chi (3 hoá đơn)',
      'Các khoản:',
      '- Chi nợ An 100.000đ · Cà phê (01/12)',
      '- An nợ Bình 100.000đ · Lẩu (01/12)',
      '- Bình nợ Chi 100.000đ · Xe (01/12)',
      'Sau khi bù trừ:',
      '- An: không nợ ai',
      '- Bình: không nợ ai',
      '- Chi: không nợ ai',
      'Cần chuyển:',
      '- Không ai cần chuyển tiền.',
      '→ Xong cả 3 hoá đơn khi mọi người bấm xác nhận.',
    ].join('\n'));
  });

  it('chuỗi A→B→C: A chuyển thẳng cho C, B không chuyển gì (A và C không chung hoá đơn)', () => {
    const shared = new Map([['A', [ab]], ['B', [ab, bc]], ['C', [bc]]]);
    for (const me of ['A', 'B', 'C']) {
      const d = Settlements.draftOf(Settlements.circleLines(me, shared.get(me)!, shared), me);
      expect(d.transfers).toEqual([{ from: 'A', to: 'C', amount: 100_000 }]);
      expect(Settlements.worthIt(d)).toBe(true);
    }
  });

  it('số lệch: A nợ B 150k, B nợ C 100k → A chuyển C 100k và B 50k', () => {
    const ab150 = { ...ab, amount: 150_000 };
    const d = Settlements.draftOf([ab150, bc], 'A');
    expect(d.transfers).toEqual([{ from: 'A', to: 'C', amount: 100_000 }, { from: 'A', to: 'B', amount: 50_000 }]);
    expect(Settlements.worthIt(d)).toBe(false); // vẫn 2 lần chuyển như từng cặp tự trả
    expect(Settlements.partSentence(d, 'A', N)).toBe('bạn cần chuyển Chi 100.000đ, Bình 50.000đ');
    expect(Settlements.partSentence(d, 'C', N)).toBe('bạn sẽ nhận từ An 100.000đ');
  });

  it('bỏ qua khoản với khách và khoản không có chủ summary', () => {
    const g = line('bia', 'guest-x', 'A', 50_000);
    const fake = line('fake', 'C', 'D', 1); // B khai khoản không có B: bỏ
    const lines = Settlements.circleLines('A', [ab, g], new Map([['B', [ab, bc, fake]]]));
    expect(lines.map((l) => l.key)).toEqual([ab.key, bc.key]);
  });

  it('mỗi người kiểm phần của mình trước khi xác nhận', () => {
    const d = Settlements.draftOf([ab, bc], 'A');
    const mine = (st: Record<string, Partial<{ amount: number; status: DebtStatus }>>) => (k: string) => {
      const l = [ab, bc].find((x) => x.key === k);
      if (!l || st[k] === null) return undefined;
      return { key: l.key, billId: l.billId, debtorId: l.debtorId, creditorId: l.creditorId, amount: st[k]?.amount ?? l.amount, status: st[k]?.status ?? 'PENDING' };
    };
    expect(Settlements.verifyFor(d, 'B', mine({}))).toBeNull();
    expect(Settlements.verifyFor(d, 'C', mine({ [bc.key]: { amount: 1 } }))).toMatch(/Khoản “Xe” không còn khớp/);
    expect(Settlements.verifyFor(d, 'A', mine({ [ab.key]: { status: 'CONFIRMED' } }))).toMatch(/Khoản “Lẩu” đã xong/);
    // Người lập sửa số chuyển cho có lợi: người bị thiệt thấy ngay
    const cheat = { ...d, transfers: [{ from: 'A', to: 'C', amount: 50_000 }, { from: 'B', to: 'C', amount: 50_000 }] };
    expect(Settlements.verifyFor(cheat, 'B', mine({}))).toMatch(/không khớp với các khoản của bạn/);
    expect(Settlements.verifyFor(d, 'D', mine({}))).toBe('Bạn không ở trong lần tất toán này.');
  });

  it('việc của từng người theo thứ tự bấm', () => {
    const s: Settlement = { ...Settlements.draftOf([ab, bc], 'B'), id: 'x9Qz', createdBy: 'B', approvedBy: [], status: 'OPEN',
      cancelledBy: null, cancelReason: null, createdAt: 1, updatedAt: 1 };
    expect(['A', 'B', 'C'].map((id) => Settlements.myStep(s, id))).toEqual(['TO_PAY', 'TO_APPROVE', 'WAITING_PAYMENT']);
    const paid = { ...s, approvedBy: ['A'] };
    expect(['A', 'B', 'C'].map((id) => Settlements.myStep(paid, id))).toEqual(['WAITING', 'TO_APPROVE', 'TO_CONFIRM']);
    expect(Settlements.myStep({ ...s, status: 'CONFIRMED' }, 'A')).toBe('DONE');
    expect(Settlements.transferMemo(s, s.transfers[0], 'An', s.id)).toBe('CB TT X9QZ AN');
    expect(Settlements.openBetween([s], 'C', 'A')).toBeNull(); // A và C không có khoản chung
    expect(Settlements.openBetween([s], 'C', 'B')?.id).toBe('x9Qz');
  });

  it('minTransfers: tối đa n − 1 lần, tổng đúng', () => {
    const nets = new Map([['a', -70], ['b', -30], ['c', 40], ['d', 60]]);
    const t = Settlements.minTransfers(nets);
    expect(t.length).toBeLessThanOrEqual(3);
    const flow = new Map<string, number>();
    for (const x of t) {
      flow.set(x.from, (flow.get(x.from) ?? 0) - x.amount);
      flow.set(x.to, (flow.get(x.to) ?? 0) + x.amount);
    }
    expect(flow).toEqual(nets);
  });
});
