import { RecoveryCode } from '../user/RecoveryCode';

describe('RecoveryCode', () => {
  it('10 byte → 16 ký tự base32, đọc lại được', () => {
    const code = RecoveryCode.fromBytes(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    expect(code).toBe('0000000000000000');
    const all = RecoveryCode.fromBytes(new Uint8Array(10).fill(255));
    expect(all).toBe('ZZZZZZZZZZZZZZZZ');
    const mixed = RecoveryCode.fromBytes(new Uint8Array([1, 35, 69, 103, 137, 171, 205, 239, 1, 35]));
    expect(mixed).toHaveLength(16);
    expect(RecoveryCode.normalize(mixed)).toBe(mixed);
  });

  it('thiếu byte → lỗi', () => {
    expect(() => RecoveryCode.fromBytes(new Uint8Array(9))).toThrow();
  });

  it('hiện thành 4 nhóm', () => {
    expect(RecoveryCode.format('ABCD2345EFGH6789')).toBe('ABCD-2345-EFGH-6789');
  });

  it('chuẩn hoá mã gõ tay: chữ thường, dấu cách, gạch, O/I/L', () => {
    expect(RecoveryCode.normalize(' abcd-2345 efgh-6789 ')).toBe('ABCD2345EFGH6789');
    expect(RecoveryCode.normalize('O1IL-0000-0000-0000')).toBe('0111000000000000');
  });

  it('sai độ dài hoặc có chữ U → null', () => {
    expect(RecoveryCode.normalize('ABCD-2345')).toBeNull();
    expect(RecoveryCode.normalize('UBCD-2345-EFGH-6789')).toBeNull();
    expect(RecoveryCode.normalize('')).toBeNull();
    expect(RecoveryCode.normalize(null)).toBeNull();
  });
});
