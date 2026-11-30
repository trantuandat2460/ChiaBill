import { openPassword, sealPassword } from '../recoveryCrypto';

const NONCE = new Uint8Array(12).fill(7);
const CODE = 'ABCD2345EFGH6789';
const PHONE = '0912345678';

describe('recoveryCrypto', () => {
  it('khoá rồi mở bằng đúng mã và số điện thoại', () => {
    const s = sealPassword('mật khẩu cũ 123', CODE, PHONE, NONCE);
    expect(s.v).toBe(1);
    expect(s.ct).not.toContain('123');
    expect(openPassword(s, CODE, PHONE)).toBe('mật khẩu cũ 123');
  });

  it('sai mã, sai số điện thoại hoặc bản mã bị sửa → null', () => {
    const s = sealPassword('secret1', CODE, PHONE, NONCE);
    expect(openPassword(s, 'ABCD2345EFGH6788', PHONE)).toBeNull();
    expect(openPassword(s, CODE, '0912345679')).toBeNull();
    const flipped = s.ct.slice(0, -2) + (s.ct.endsWith('00') ? '01' : '00');
    expect(openPassword({ ...s, ct: flipped }, CODE, PHONE)).toBeNull();
    expect(openPassword({ nonce: 5, ct: s.ct }, CODE, PHONE)).toBeNull();
  });

  it('nonce phải 12 byte', () => {
    expect(() => sealPassword('x', CODE, PHONE, new Uint8Array(8))).toThrow();
  });
});
