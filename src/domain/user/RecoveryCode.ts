/**
 * Mã khôi phục: 16 ký tự Crockford base32 (80 bit ngẫu nhiên), hiện dạng XXXX-XXXX-XXXX-XXXX.
 * Người dùng giữ mã này; quên mật khẩu thì nhập số điện thoại + mã để đặt mật khẩu mới.
 * Bảng chữ bỏ I, L, O, U để không nhầm với 1, 1, 0, V khi chép tay.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const RECOVERY_CODE_LENGTH = 16;
/** Số byte ngẫu nhiên cần cho một mã (16 ký tự × 5 bit = 80 bit). */
export const RECOVERY_CODE_BYTES = 10;

/** 10 byte ngẫu nhiên → 16 ký tự. Nguồn ngẫu nhiên do lớp ngoài cấp (expo-crypto), để lớp miền thuần TS. */
function fromBytes(bytes: Uint8Array): string {
  if (bytes.length < RECOVERY_CODE_BYTES) throw new Error('Cần ít nhất 10 byte ngẫu nhiên');
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < RECOVERY_CODE_BYTES; i++) {
    buffer = (buffer << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  return out;
}

/**
 * Chuẩn hoá mã người dùng gõ: bỏ dấu cách và gạch, viết hoa, đọc O thành 0, I/L thành 1.
 * Trả null nếu không đủ 16 ký tự hợp lệ.
 */
function normalize(input: string | null | undefined): string | null {
  if (input == null) return null;
  const s = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (s.length !== RECOVERY_CODE_LENGTH) return null;
  for (const c of s) if (!ALPHABET.includes(c)) return null;
  return s;
}

/** "ABCD2345EFGH6789" → "ABCD-2345-EFGH-6789" */
function format(code: string): string {
  return code.match(/.{1,4}/g)?.join('-') ?? code;
}

export const RecoveryCode = { fromBytes, normalize, format };
