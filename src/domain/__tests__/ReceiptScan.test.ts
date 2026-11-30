import { ReceiptScan } from '../model/ReceiptScan';

// 30/11/2026 15:00 giờ máy
const NOW = new Date(2026, 10, 30, 15).getTime();
const scan = (raw: unknown) => ReceiptScan.fromModel(raw, NOW);

describe('ReceiptScan.fromModel', () => {
  it('đọc đủ các trường của một hoá đơn quán ăn', () => {
    const r = scan({ isReceipt: true, merchant: '  Lẩu   Gà Lá É  Phố Huế ', total: 1_250_000, date: '2026-11-28', category: 'AN_UONG' });
    expect(r).toEqual({
      title: 'Lẩu Gà Lá É Phố Huế',
      total: 1_250_000,
      date: new Date(2026, 10, 28, 12).getTime(),
      category: 'AN_UONG',
    });
  });

  it('ảnh không phải hoá đơn → null', () => {
    expect(scan({ isReceipt: false, merchant: 'Ảnh mèo', total: 5 })).toBeNull();
  });

  it('không đọc được trường nào → null', () => {
    expect(scan({ isReceipt: true, merchant: '', total: null, date: null, category: 'KHAC' })).toBeNull();
    expect(scan(null)).toBeNull();
    expect(scan('1250000')).toBeNull();
  });

  it('tổng tiền dạng chuỗi có dấu ngăn nghìn', () => {
    expect(scan({ total: '1.250.000đ' })?.total).toBe(1_250_000);
    expect(scan({ total: '1,250,000 VND' })?.total).toBe(1_250_000);
    expect(scan({ total: '85000' })?.total).toBe(85_000);
  });

  it('tổng tiền có phần lẻ, âm, bằng 0 hoặc vượt giới hạn → bỏ', () => {
    expect(scan({ total: 1250.5, merchant: 'A' })?.total).toBeNull();
    expect(scan({ total: '1250000.00', merchant: 'A' })?.total).toBeNull();
    expect(scan({ total: -50_000, merchant: 'A' })?.total).toBeNull();
    expect(scan({ total: 0, merchant: 'A' })?.total).toBeNull();
    expect(scan({ total: 1_000_000_000, merchant: 'A' })?.total).toBeNull();
  });

  it('ngày sai, sau hôm nay hoặc quá cũ → bỏ', () => {
    expect(scan({ total: 1, date: '2026-02-30' })?.date).toBeNull();
    expect(scan({ total: 1, date: '28/11/2026' })?.date).toBeNull();
    expect(scan({ total: 1, date: '2026-12-01' })?.date).toBeNull();
    expect(scan({ total: 1, date: '1999-12-31' })?.date).toBeNull();
  });

  it('hoá đơn hôm nay không vượt quá thời điểm hiện tại', () => {
    const early = new Date(2026, 10, 30, 9).getTime();
    expect(ReceiptScan.fromModel({ total: 1, date: '2026-11-30' }, early)?.date).toBe(early);
    expect(scan({ total: 1, date: '2026-11-30' })?.date).toBe(new Date(2026, 10, 30, 12).getTime());
  });

  it('danh mục lạ → null, tiêu đề dài bị cắt còn 60 ký tự', () => {
    const r = scan({ total: 1, category: 'FOOD', merchant: 'x'.repeat(80) });
    expect(r?.category).toBeNull();
    expect(r?.title).toHaveLength(60);
  });
});
