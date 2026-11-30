import {
  type Auth,
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  deleteUser,
  onAuthStateChanged,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import { type Firestore, doc, getDoc, setDoc, writeBatch } from 'firebase/firestore';
import { PhoneNumber, RECOVERY_CODE_BYTES, RecoveryCode } from '@/domain';
import {
  AuthError,
  type AuthErrorCode,
  type AuthRepository,
  type AuthUser,
  type Unsubscribe,
} from './AuthRepository';
import { colorIndexFor } from './mappers';
import { openPassword, sealPassword } from './recoveryCrypto';

/**
 * Một phiên Firebase tách riêng (app phụ, không lưu phiên) để đặt lại mật khẩu mà app chính
 * không chuyển sang trạng thái đã đăng nhập giữa chừng.
 */
export interface IsolatedSession {
  auth: Auth;
  db: Firestore;
  dispose(): Promise<void>;
}

export interface AuthDeps {
  /** Byte ngẫu nhiên an toàn (expo-crypto trên máy; crypto của Node khi test). */
  random?: (n: number) => Uint8Array;
  isolated?: () => IsolatedSession;
}

const defaultRandom = (n: number): Uint8Array => {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c?.getRandomValues) throw new Error('Không có nguồn ngẫu nhiên an toàn');
  return c.getRandomValues(new Uint8Array(n));
};

export const MIN_PASSWORD_LENGTH = 6;

/** Firebase Auth chỉ có email/mật khẩu cho đăng nhập thường; số điện thoại đã chuẩn hoá làm phần tên. */
export function emailFor(normalizedPhone: string): string {
  return `${normalizedPhone}@phone.chiabill.app`;
}

function mapFirebaseError(e: unknown): AuthError {
  if (e instanceof AuthError) return e;
  const code = (e as { code?: string })?.code ?? '';
  // Giữ lại nguyên nhân thật để đọc trong terminal Expo / logcat.
  if (__DEV__) console.warn('[auth]', code, (e as Error)?.message);
  const table: Record<string, AuthErrorCode> = {
    'auth/email-already-in-use': 'USER_ALREADY_EXISTS',
    'auth/invalid-credential': 'INVALID_CREDENTIALS',
    'auth/wrong-password': 'INVALID_CREDENTIALS',
    'auth/user-not-found': 'INVALID_CREDENTIALS',
    'auth/invalid-email': 'INVALID_CREDENTIALS',
    'auth/weak-password': 'WEAK_PASSWORD',
    'auth/too-many-requests': 'TOO_MANY_REQUESTS',
    'auth/network-request-failed': 'NETWORK_ERROR',
    'auth/operation-not-allowed': 'AUTH_NOT_ENABLED',
    'auth/configuration-not-found': 'AUTH_NOT_ENABLED',
    'auth/invalid-api-key': 'BAD_CONFIG',
    'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'BAD_CONFIG',
    'auth/app-not-authorized': 'BAD_CONFIG',
    'auth/internal-error': 'BAD_CONFIG',
    'unavailable': 'NETWORK_ERROR',
    'permission-denied': 'USER_ALREADY_EXISTS', // phones/{số} đã có chủ
  };
  return new AuthError(table[code] ?? 'UNKNOWN_ERROR');
}

export class FirebaseAuthRepository implements AuthRepository {
  private readonly random: (n: number) => Uint8Array;
  private readonly isolated: (() => IsolatedSession) | undefined;

  constructor(
    private readonly auth: Auth,
    private readonly db: Firestore,
    private readonly now: () => number = Date.now,
    deps: AuthDeps = {},
  ) {
    this.random = deps.random ?? defaultRandom;
    this.isolated = deps.isolated;
  }

  /** recovery/{số}: mật khẩu khoá bằng mã khôi phục (xem recoveryCrypto.ts). Đọc công khai, chỉ chủ số ghi. */
  private recoveryDoc(db: Firestore, phone: string) {
    return doc(db, 'recovery', phone);
  }

  private sealedFor(password: string, code: string, phone: string) {
    return { ...sealPassword(password, code, phone, this.random(12)), createdAt: this.now() };
  }

  private newCode(): string {
    return RecoveryCode.fromBytes(this.random(RECOVERY_CODE_BYTES));
  }

  onAuthStateChanged(cb: (userId: string | null) => void): Unsubscribe {
    return onAuthStateChanged(this.auth, (u) => cb(u ? u.uid : null));
  }

  async register(name: string, phone: string, password: string): Promise<AuthUser & { recoveryCode: string | null }> {
    const n = (name ?? '').trim();
    if (n === '') throw new AuthError('BAD_REQUEST');
    const p = PhoneNumber.normalize(phone);
    if (p == null) throw new AuthError('INVALID_PHONE');
    if ((password ?? '').length < MIN_PASSWORD_LENGTH) throw new AuthError('WEAK_PASSWORD');

    let cred;
    try {
      cred = await createUserWithEmailAndPassword(this.auth, emailFor(p), password);
    } catch (e) {
      throw mapFirebaseError(e);
    }
    const uid = cred.user.uid;
    try {
      const b = writeBatch(this.db);
      b.set(doc(this.db, 'users', uid), {
        name: n,
        phone: p,
        guest: false,
        colorIndex: colorIndexFor(uid),
        bankBin: null,
        accountNo: null,
        accountName: null,
        qrUpdatedAt: 0,
        createdAt: this.now(),
      });
      b.set(doc(this.db, 'phones', p), { uid });
      await b.commit();
    } catch (e) {
      // Không để lại tài khoản đăng nhập được mà không có hồ sơ.
      await deleteUser(cred.user).catch(() => undefined);
      throw mapFirebaseError(e);
    }
    // Ghi riêng sau hồ sơ: lỗi ở đây không được làm hỏng việc đăng ký, người dùng tạo lại mã ở tab Tôi.
    let recoveryCode: string | null = this.newCode();
    try {
      await setDoc(this.recoveryDoc(this.db, p), this.sealedFor(password, recoveryCode, p));
    } catch (e) {
      if (__DEV__) console.warn('[auth] chưa lưu được mã khôi phục', e);
      recoveryCode = null;
    }
    return { id: uid, name: n, phone: p, recoveryCode };
  }

  async login(phone: string, password: string): Promise<AuthUser> {
    const p = PhoneNumber.normalize(phone);
    if (p == null) throw new AuthError('INVALID_CREDENTIALS');
    let uid: string;
    try {
      uid = (await signInWithEmailAndPassword(this.auth, emailFor(p), password)).user.uid;
    } catch (e) {
      throw mapFirebaseError(e);
    }
    const snap = await getDoc(doc(this.db, 'users', uid));
    return { id: uid, name: snap.exists() ? String(snap.data().name ?? '') : '', phone: p };
  }

  async logout(): Promise<void> {
    await signOut(this.auth);
  }

  async createRecoveryCode(currentPassword: string): Promise<string> {
    const u = this.auth.currentUser;
    const phone = u?.email?.split('@')[0] ?? null;
    if (!u || !u.email || phone == null || PhoneNumber.normalize(phone) !== phone) throw new AuthError('BAD_REQUEST');
    try {
      await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, currentPassword));
    } catch (e) {
      const err = mapFirebaseError(e);
      throw err.code === 'INVALID_CREDENTIALS' ? new AuthError('WRONG_PASSWORD') : err;
    }
    const code = this.newCode();
    try {
      await setDoc(this.recoveryDoc(this.db, phone), this.sealedFor(currentPassword, code, phone));
    } catch (e) {
      throw mapFirebaseError(e);
    }
    return code;
  }

  async recoveryCreatedAt(phone: string): Promise<number | null> {
    const p = PhoneNumber.normalize(phone);
    if (p == null) return null;
    try {
      const snap = await getDoc(this.recoveryDoc(this.db, p));
      return snap.exists() ? Number(snap.data().createdAt ?? 0) : null;
    } catch (e) {
      throw mapFirebaseError(e);
    }
  }

  async resetPassword(phone: string, code: string, newPassword: string): Promise<{ recoverySaved: boolean }> {
    const p = PhoneNumber.normalize(phone);
    const c = RecoveryCode.normalize(code);
    if (p == null || c == null) throw new AuthError('INVALID_RECOVERY');
    if ((newPassword ?? '').length < MIN_PASSWORD_LENGTH) throw new AuthError('WEAK_PASSWORD');
    if (!this.isolated) throw new AuthError('BAD_CONFIG');

    let sealed;
    try {
      sealed = await getDoc(this.recoveryDoc(this.db, p));
    } catch (e) {
      throw mapFirebaseError(e);
    }
    // Không có mã cho số này và mã sai trả cùng một câu, để không dò được số nào đã có mã.
    const old = sealed.exists() ? openPassword(sealed.data(), c, p) : null;
    if (old == null) throw new AuthError('INVALID_RECOVERY');

    const s = this.isolated();
    try {
      let user;
      try {
        user = (await signInWithEmailAndPassword(s.auth, emailFor(p), old)).user;
      } catch (e) {
        const err = mapFirebaseError(e);
        throw err.code === 'INVALID_CREDENTIALS' ? new AuthError('RECOVERY_STALE') : err;
      }
      try {
        await updatePassword(user, newPassword);
      } catch (e) {
        throw mapFirebaseError(e);
      }
      // Khoá lại mật khẩu mới bằng cùng mã, để mã vẫn dùng được lần sau.
      try {
        await setDoc(this.recoveryDoc(s.db, p), this.sealedFor(newPassword, c, p));
        return { recoverySaved: true };
      } catch {
        return { recoverySaved: false };
      }
    } finally {
      await signOut(s.auth).catch(() => undefined);
      await s.dispose().catch(() => undefined);
    }
  }
}
