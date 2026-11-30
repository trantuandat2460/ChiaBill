import { gcm } from '@noble/ciphers/aes.js';
import { bytesToHex, bytesToUtf8, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * Khoá mật khẩu bằng mã khôi phục, để quên mật khẩu vẫn đăng nhập lại được mà không cần máy chủ.
 *
 * Khoá AES-256-GCM = HKDF-SHA256(mã đã chuẩn hoá, salt = số điện thoại). Mã có 80 bit ngẫu nhiên nên
 * không dò được dù bản mã nằm công khai trên Firestore; GCM báo sai ngay nếu mã sai.
 * Thuần JavaScript (@noble), chạy được trên Hermes, không cần module native.
 */
export interface SealedPassword {
  v: 1;
  /** 12 byte, hex */
  nonce: string;
  /** bản mã + tag GCM, hex */
  ct: string;
}

const INFO = utf8ToBytes('chiabill-recovery-v1');

function keyFor(code: string, phone: string): Uint8Array {
  return hkdf(sha256, utf8ToBytes(code), utf8ToBytes(phone), INFO, 32);
}

/** @param nonce 12 byte ngẫu nhiên, mỗi lần khoá một nonce mới */
export function sealPassword(password: string, code: string, phone: string, nonce: Uint8Array): SealedPassword {
  if (nonce.length !== 12) throw new Error('nonce phải 12 byte');
  const ct = gcm(keyFor(code, phone), nonce).encrypt(utf8ToBytes(password));
  return { v: 1, nonce: bytesToHex(nonce), ct: bytesToHex(ct) };
}

/** Mở bằng mã; sai mã, sai số điện thoại hay dữ liệu hỏng đều trả null. */
export function openPassword(sealed: { nonce?: unknown; ct?: unknown }, code: string, phone: string): string | null {
  if (typeof sealed.nonce !== 'string' || typeof sealed.ct !== 'string') return null;
  try {
    const plain = gcm(keyFor(code, phone), hexToBytes(sealed.nonce)).decrypt(hexToBytes(sealed.ct));
    return bytesToUtf8(plain);
  } catch {
    return null;
  }
}
