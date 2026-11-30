import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDoc, getFirestore, setDoc } from 'firebase/firestore';
import { Device, errorOf, randomPhone } from './harness';

const devices: Device[] = [];
const device = () => {
  const d = new Device();
  devices.push(d);
  return d;
};
afterAll(() => Promise.all(devices.map((d) => d.close())));

describe('FirebaseAuthRepository', () => {
  it('đăng ký, đăng xuất, đăng nhập lại bằng nhiều cách gõ số điện thoại', async () => {
    const d = device();
    const phone = randomPhone();
    const u = await d.auth.register('  Đạt ', phone, 'matkhau123');
    expect(u.name).toBe('Đạt');
    expect(u.phone).toBe(phone);

    await d.auth.logout();
    const spaced = `${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`;
    const again = await d.auth.login(spaced, 'matkhau123');
    expect(again.id).toBe(u.id);
    expect(again.name).toBe('Đạt');
    const intl = '+84' + phone.slice(1);
    await d.auth.logout();
    expect((await d.auth.login(intl, 'matkhau123')).id).toBe(u.id);
  });

  it('từ chối số đã đăng ký, số sai định dạng, mật khẩu yếu, sai mật khẩu', async () => {
    const d1 = device();
    const phone = randomPhone();
    await d1.auth.register('Minh', phone, 'matkhau123');

    const d2 = device();
    expect((await errorOf(d2.auth.register('Trùng', phone, 'matkhau123')))?.message).toBe('USER_ALREADY_EXISTS');
    expect((await errorOf(d2.auth.register('Sai', '12345', 'matkhau123')))?.message).toBe('INVALID_PHONE');
    expect((await errorOf(d2.auth.register('Yếu', randomPhone(), '123')))?.message).toBe('WEAK_PASSWORD');
    expect((await errorOf(d2.auth.register('  ', randomPhone(), 'matkhau123')))?.message).toBe('BAD_REQUEST');
    expect((await errorOf(d2.auth.login(phone, 'saimatkhau')))?.message).toBe('INVALID_CREDENTIALS');
    expect((await errorOf(d2.auth.login(randomPhone(), 'matkhau123')))?.message).toBe('INVALID_CREDENTIALS');
  });

  it('phát lại trạng thái đăng nhập', async () => {
    const d = device();
    const seen: (string | null)[] = [];
    const off = d.auth.onAuthStateChanged((id) => seen.push(id));
    const u = await d.auth.register('Lan', randomPhone(), 'matkhau123');
    await d.auth.logout();
    off();
    expect(seen).toContain(u.id);
    expect(seen[seen.length - 1]).toBeNull();
  });

  it('quên mật khẩu: mã khôi phục đặt được mật khẩu mới, mã sai bị từ chối', async () => {
    const d = device();
    const phone = randomPhone();
    const u = await d.auth.register('Hà', phone, 'matkhau123');
    expect(u.recoveryCode).toMatch(/^[0-9A-Z]{16}$/);
    const code = u.recoveryCode as string;
    expect(await d.auth.recoveryCreatedAt(phone)).toBeGreaterThan(0);
    await d.auth.logout();

    const other = device();
    const wrong = code.slice(0, 15) + (code.endsWith('0') ? '1' : '0');
    expect((await errorOf(other.auth.resetPassword(phone, wrong, 'moi12345')))?.message).toBe('INVALID_RECOVERY');
    expect((await errorOf(other.auth.resetPassword(randomPhone(), code, 'moi12345')))?.message).toBe('INVALID_RECOVERY');
    expect((await errorOf(other.auth.resetPassword(phone, code, '123')))?.message).toBe('WEAK_PASSWORD');

    // Gõ có gạch, chữ thường vẫn nhận; app chính chưa đăng nhập sau khi đặt lại.
    const typed = code.toLowerCase().replace(/(.{4})(?!$)/g, '$1-');
    expect(await other.auth.resetPassword(phone, typed, 'moi12345')).toEqual({ recoverySaved: true });
    expect((await errorOf(other.auth.login(phone, 'matkhau123')))?.message).toBe('INVALID_CREDENTIALS');
    expect((await other.auth.login(phone, 'moi12345')).id).toBe(u.id);

    // Mã vẫn dùng được lần sau (đã khoá lại mật khẩu mới).
    await other.auth.logout();
    expect(await other.auth.resetPassword(phone, code, 'lan3nua')).toEqual({ recoverySaved: true });
    expect((await other.auth.login(phone, 'lan3nua')).id).toBe(u.id);
  });

  it('tạo mã mới cần đúng mật khẩu, mã cũ hết hiệu lực', async () => {
    const d = device();
    const phone = randomPhone();
    const first = (await d.auth.register('Khoa', phone, 'matkhau123')).recoveryCode as string;
    expect((await errorOf(d.auth.createRecoveryCode('sai')))?.message).toBe('WRONG_PASSWORD');
    const second = await d.auth.createRecoveryCode('matkhau123');
    expect(second).not.toBe(first);
    await d.auth.logout();
    expect((await errorOf(d.auth.resetPassword(phone, first, 'moi12345')))?.message).toBe('INVALID_RECOVERY');
    expect(await d.auth.resetPassword(phone, second, 'moi12345')).toEqual({ recoverySaved: true });
  });

  it('rules: ai cũng đọc được bản mã, chỉ chủ số ghi được', async () => {
    const owner = device();
    const phone = randomPhone();
    await owner.auth.register('Chủ', phone, 'matkhau123');
    const attacker = device();
    await attacker.auth.register('Kẻ lạ', randomPhone(), 'matkhau123');
    const fake = { v: 1, nonce: '0'.repeat(24), ct: 'ab', createdAt: 1 };
    expect((await errorOf(setDoc(doc(attacker.db, 'recovery', phone), fake)))?.message).toMatch(/permission/i);

    // Chưa đăng nhập vẫn đọc được (cần cho Quên mật khẩu).
    const anon = initializeApp({ projectId: 'demo-chiabill', apiKey: 'fake-key' }, 'anon-' + phone);
    const db = getFirestore(anon);
    connectFirestoreEmulator(db, process.env.EMULATOR_HOST ?? '127.0.0.1', 8080);
    const snap = await getDoc(doc(db, 'recovery', phone));
    expect(snap.exists()).toBe(true);
    expect(Object.keys(snap.data() ?? {}).sort()).toEqual(['createdAt', 'ct', 'nonce', 'v']);
    await deleteApp(anon);
  });
});
