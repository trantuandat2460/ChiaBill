import AsyncStorage from '@react-native-async-storage/async-storage';
import { type FirebaseApp, deleteApp, getApp, getApps, initializeApp } from 'firebase/app';
import { CustomProvider, initializeAppCheck } from 'firebase/app-check';
import { getRandomBytes } from 'expo-crypto';
import { connectAuthEmulator, getAuth, getReactNativePersistence, inMemoryPersistence, initializeAuth } from 'firebase/auth';
import { connectFirestoreEmulator, initializeFirestore } from 'firebase/firestore';
import { FirebaseAuthRepository, type IsolatedSession } from './FirebaseAuthRepository';
import { FirebaseLedgerRepository } from './FirebaseLedgerRepository';
import { GeminiReceiptReader } from './ReceiptReader';

/**
 * Cấu hình Firebase. Giá trị trong .env (EXPO_PUBLIC_*) được ưu tiên; không có thì dùng mặc định bên dưới,
 * để bản APK build ở máy nào cũng nối vào cùng một Firebase project.
 *
 * Đây là cấu hình "web app" của Firebase, vốn công khai (nằm trong mọi app đã phát hành). Bảo mật nằm ở
 * firestore.rules và Firebase Auth, không phải ở việc giấu các giá trị này.
 * Phải viết process.env.EXPO_PUBLIC_X đầy đủ từng biến: Metro chỉ thay thế được dạng tĩnh này.
 */
const config = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY ?? 'AIzaSyBLWvD267ZTAaeLuleLw39t71YqbVonQso',
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN ?? 'billsplitter-d1364.firebaseapp.com',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ?? 'billsplitter-d1364',
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET ?? 'billsplitter-d1364.firebasestorage.app',
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? '460926837965',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID ?? '1:460926837965:web:fea28d1c569d4ea756b584',
};

export const useEmulator = process.env.EXPO_PUBLIC_USE_EMULATOR === 'true';

/**
 * App Check, bắt buộc với Firebase AI Logic (đọc ảnh hoá đơn) từ 02/11/2026.
 * SDK web của App Check chỉ có reCAPTCHA, không chạy trong React Native, nên app dùng debug token:
 * tạo token ở Firebase console → App Check → Apps → Web app → Manage debug tokens, rồi đặt vào
 * EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN. Chỉ hợp với bản demo / nội bộ (token nằm trong app). Không đặt biến này thì
 * App Check không bật, mọi thứ khác chạy như cũ, chỉ có đọc ảnh hoá đơn báo lỗi.
 * Firestore và Auth không bật enforce App Check nên không bị ảnh hưởng.
 */
function setupAppCheck(app: FirebaseApp): void {
  const token = process.env.EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN;
  if (!token) return;
  (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string }).FIREBASE_APPCHECK_DEBUG_TOKEN = token;
  initializeAppCheck(app, {
    // Ở chế độ debug, SDK đổi debug token lấy token App Check; provider này không bao giờ được gọi.
    provider: new CustomProvider({ getToken: () => Promise.reject(new Error('Chỉ dùng debug token')) }),
    isTokenAutoRefreshEnabled: false,
  });
}

function build() {
  const fresh = getApps().length === 0;
  const app = fresh ? initializeApp(config) : getApp();
  if (fresh) setupAppCheck(app);
  // initializeAuth chỉ gọi được một lần; lần sau (fast refresh) lấy lại thể hiện cũ.
  const auth = fresh ? initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) }) : getAuth(app);
  // React Native không có WebChannel ổn định trên mọi mạng: tự chuyển sang long polling khi cần.
  const db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  if (fresh && useEmulator) {
    const host = process.env.EXPO_PUBLIC_EMULATOR_HOST ?? 'localhost';
    connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
    connectFirestoreEmulator(db, host, 8080);
  }
  return { app, auth, db };
}

const { app, auth, db } = build();

export const ledgerRepository = new FirebaseLedgerRepository(db);
/** App Firebase phụ, phiên chỉ trong bộ nhớ: dùng cho Quên mật khẩu (xem FirebaseAuthRepository.resetPassword). */
let isolatedCount = 0;
function isolatedSession(): IsolatedSession {
  const extra = initializeApp(config, `recovery-${++isolatedCount}`);
  const a = initializeAuth(extra, { persistence: inMemoryPersistence });
  const d = initializeFirestore(extra, { experimentalAutoDetectLongPolling: true });
  if (useEmulator) {
    const host = process.env.EXPO_PUBLIC_EMULATOR_HOST ?? 'localhost';
    connectAuthEmulator(a, `http://${host}:9099`, { disableWarnings: true });
    connectFirestoreEmulator(d, host, 8080);
  }
  return { auth: a, db: d, dispose: () => deleteApp(extra) };
}

export const authRepository = new FirebaseAuthRepository(auth, db, Date.now, {
  random: getRandomBytes,
  isolated: isolatedSession,
});
export { auth, db };
export const receiptReader = new GeminiReceiptReader(app);
