# ChiaBill — chia hoá đơn bằng VietQR

Mobile app for splitting shared expenses with **zero money drift**, settling debts by scanning a **VietQR code pre-filled with the exact amount**.

**v0.4.0 — React Native (Expo, TypeScript) + Firebase (Auth + Firestore).** Ported from the Java/Android + Node/Express version (v0.3.0, branches `feature/backend-design` / `android-java-firebase`). Since the port, splitting has been reduced to a single method, the **equal split**, so the money logic stays small and easy to explain (see [Money rules](#money-rules)).

## Features

- Sign up / log in with **phone number + password**. Find people by exact phone number only.
- **Forgot password**: sign-up shows a one-time **recovery code** (`XXXX-XXXX-XXXX-XXXX`); *Quên mật khẩu?* on the login screen takes phone + code and sets a new password. A new code can be issued from the *Tôi* tab (needs the current password; the old code stops working).
- **No groups.** Each bill is its own event (a hotpot dinner, a trip): *Thêm hoá đơn* → name it, enter the total, add people, pick who paid and who shares. The *Hoá đơn* tab (first tab) lists every bill you are in, newest first, with your share or how many people still owe you.
- **People in a bill**: tap friends, search an exact phone number, or add a guest by name (no account). People found by phone are saved to friends (opt-out chip). The payer may share or just pay on behalf of others. Edits keep the existing people's order; new people are appended.
- **Friends** (tab *Bạn bè*): save people by phone number once, plus one-tap suggestions from people you already share a bill with; *Thêm hoá đơn với …* opens a new bill with that friend already added. One-way: the other person is not asked and does not see it.
- Bills: total amount split **equally** among the chosen participants, payer, category, spend date. Only the creator or the payer edits/deletes; a bill can be deleted before anyone is confirmed as paid, or once everyone is.
- **Bill from a photo**: on *Thêm hoá đơn*, take or pick a photo of the paper receipt; Gemini (Firebase AI Logic) reads the total, date and shop name and fills the form. The user checks and saves; the photo is not stored.
- Debts: one debt per participant towards the payer. The debtor pays by scanning the payer's VietQR (amount and transfer note pre-filled), taps *Tôi đã chuyển*; the payer confirms or disputes.
- Receiving account: scan your bank's QR, pick a screenshot of it, paste the QR string, or type the account in; only the bank BIN, account number and holder name are kept.
- Inbox + local notifications for new bills, edits, payments and reminders.

## Stack

| Layer | Technology |
|-------|-----------|
| Mobile | React Native 0.88 · Expo SDK 58 · Expo Router · TypeScript (strict) |
| Backend / DB | Firebase Authentication (phone number + password) · Cloud Firestore · Security Rules |
| QR | `react-native-qrcode-svg` (generate) · `expo-camera` (scan, decode from image) |
| Tests | Jest (`jest-expo`) · Firebase Emulator Suite for integration tests |

There is **no server to run**. Everything the Express backend did is either the client-side repository (`src/data`) or Firestore Security Rules (`firestore.rules`). No images are stored in Firebase: QR codes are decoded and generated on the device.

## Money rules

- Money is an **integer number of VND**, never a fraction.
- A bill stores only its inputs: `subtotal`, `payerId`, `participants`. Per-person shares are **recomputed** by `SplitEngine` on every device, never stored.
- **Equal split:** everyone gets `floor(total / n)`; the `total mod n` leftover đồng go one each to the first participants in the bill's own order (`bills/{id}.participants`). Shares differ by at most 1đ and always add up to the total. Example: 100.000đ for 3 people → 33.334 / 33.333 / 33.333.
- That order is kept when a bill is edited (new people are appended), so editing never moves the leftover đồng to someone else.
- No VAT, service fee or rounding step. (v0.3.0 also had itemised, custom-amount and percentage splits; they were removed.)

Details: [architecture.md](architecture.md) §6–7.

## Getting started

### Prerequisites

- Node.js 20+ and npm
- Expo Go **or** a dev build (`npm run android` / `npm run ios`) on a device or simulator
- Optional: your own Firebase project (Spark/free plan is enough), or just the emulators (see below)

### 1. Install

```bash
npm install
```

### 2. Firebase

Out of the box the app connects to the Firebase project `billsplitter-d1364` (BillSplitter): its web config is the default in `src/data/firebase.ts`, so any build (including an APK built on another machine) talks to the same database. These values are public by design; security comes from `firestore.rules` and Firebase Auth.

To use **your own project** instead:

1. [Firebase console](https://console.firebase.google.com) → *Add project*.
2. *Build → Authentication → Get started → Sign-in method → Email/Password → Enable.*
   (The app maps the phone number to a synthetic email `<phone>@phone.chiabill.app`, so no SMS is sent and no billing is needed.)
3. *Build → Firestore Database → Create database* (production mode).
4. *Project settings → Your apps → Web app* → copy the config into `.env` (values in `.env` override the defaults):

```bash
cp .env.example .env   # then fill in the EXPO_PUBLIC_FIREBASE_* values
```

5. Deploy rules and the index (the inbox query needs the composite index in `firestore.indexes.json`):

```bash
npx firebase login
npx firebase deploy --only firestore --project <your-project-id>
```

Pass `--project` explicitly when deploying to a project other than the `default` alias in `.firebaserc` (`billsplitter-d1364`).

6. *(Optional, for "bill from a photo")* Firebase AI Logic + App Check:
   1. *Build → AI Logic → Get started* → choose **Gemini Developer API**. The guided setup enforces App Check, which AI Logic requires since 2 Nov 2026.
   2. *Security → App Check → Apps → Web app → ⋮ → Manage debug tokens → Add debug token*, copy it into `.env` as `EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN`.
      The web App Check providers (reCAPTCHA) do not run in React Native, so the app uses this debug token. It ships inside the app, so treat it as demo/internal only; a store release would need native App Check (App Attest / Play Integrity, i.e. `@react-native-firebase/app-check`).
   3. Without the token every other feature works; reading a receipt shows "chưa được bật". Model: `RECEIPT_MODEL` in `src/data/ReceiptReader.ts`.
   4. The token is **not committed** (the repo is public). For `npx expo start` keep it in `.env`; for EAS builds add it once with
      `eas env:create --name EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN --value <token> --environment preview --visibility sensitive`.
      On `billsplitter-d1364` this is already set up: AI Logic (Gemini Developer API) is enabled, App Check is enforced for AI Logic only, and a debug token named *ChiaBill app (React Native)* exists on the web app.

### 3. Run the app

```bash
npx expo start
```

Open it in Expo Go, or build a dev client (`npm run android`) for full camera / media-library / notification behaviour.

### Run against the emulators instead (no cloud project)

Needs Java 11+ (Java 21 recommended; newer `firebase-tools` will require it).

```bash
npm run emulators            # Auth :9099, Firestore :8080
# in .env: EXPO_PUBLIC_USE_EMULATOR=true
#   EXPO_PUBLIC_EMULATOR_HOST=10.0.2.2   (Android emulator)  |  localhost (iOS simulator)  |  your LAN IP (real phone)
npx expo start
```

### First run: create two accounts

Register two accounts (two devices, or sign out/in). Account A: *Thêm hoá đơn* → enter the total → search B by exact phone number → *Thêm* → *Lưu hoá đơn*. B sees it in *Hoá đơn* and in *Khoản nợ* and gets a notification. B pays by scanning the QR (A must first set a receiving account in *Tôi → Khai QR nhận tiền*), taps *Tôi đã chuyển*; A taps *Đã nhận tiền*.

When two people owe each other across several bills, *Khoản nợ* shows one row per person with the netted amount. Open the row to see the settlement table (which bills each way and the subtraction): the person who owes scans one QR for the difference and taps *Tôi đã chuyển*; the other taps *Đã nhận đủ* once, which closes every bill between them in both directions.

Debts are also netted across people who never shared a bill: if An owes Bình, Bình owes Chi and Chi owes An, *Khoản nợ* suggests a *Tất toán chung* where nobody transfers anything; if An owes Bình and Bình owes Chi, An pays Chi directly. Everyone in it gets the table and taps once (paid / received / agree); the last tap closes every bill. To make this possible each phone shares its open debts with the people it has open debts with (`debtSummaries`).

## Build an Android APK

```bash
npm run build:apk          # cloud build with EAS (profile "preview"), needs an Expo account
npm run build:apk:local    # local release build → build/chiabill.apk (needs Android SDK + JDK 17)
npm run install:apk        # install build/chiabill.apk on the USB-connected phone (adb)
npm run release:usb        # build and run the release variant directly on the USB-connected phone
```

Everyone should use the same app version: builds older than the “no groups” change write group-based bills that the current rules reject.

## iOS install file (no TestFlight)

Every push to `main` also builds an **unsigned** `.ipa` on a GitHub macOS runner (`.github/workflows/ios-ipa.yml`) and publishes it as the release `ios-latest`. An iPhone will not install an unsigned file directly: download it on a computer and install it with Sideloadly or AltStore, which sign it with your Apple ID (a paid developer account keeps it working for a year, a free Apple ID for 7 days). On the phone, trust the developer in *Settings › General › VPN & Device Management*, and turn on *Developer Mode* on iOS 16+.

## iOS build (TestFlight)

iOS builds run on Expo's macOS servers (EAS Build) and are uploaded to TestFlight (EAS Submit). Needs an Apple Developer Program membership (Account Holder or Admin) and an expo.dev account. Works from Windows.

One time, on your own machine (Apple asks for your password and 2FA code, so this cannot run in CI the first time):

```bash
npx eas-cli login
npx eas-cli init                       # links the project; commit the projectId it writes into app.json
npx eas-cli env:create --environment production --name EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN --value <token> --visibility sensitive
npx eas-cli build --platform ios --profile production --auto-submit
```

During that first build let EAS generate the distribution certificate and provisioning profile; during submit let it create the app in App Store Connect and choose *Set up your project to use an API Key for EAS Submit*. The bundle ID is `vn.nhom03.chiabill` (change `ios.bundleIdentifier` if it is already taken). Export compliance is pre-answered (`ITSAppUsesNonExemptEncryption = false`: the only cryptography is the password sealing for account recovery).

After Apple finishes processing (10–30 min), add internal testers in App Store Connect › TestFlight; they install with the TestFlight app.

Later builds: add the repo secret `EXPO_TOKEN` (expo.dev › Access tokens) and put the App Store Connect app ID in `eas.json` › `submit.production.ios.ascAppId`, then run *Actions › iOS TestFlight › Run workflow* (or the last command above).

## Tests

```bash
npm test                 # unit tests (73): domain, snapshot, receipt/recovery, UI draft and bill status logic
npm run test:int         # integration tests against the Firebase emulators: repository + Security Rules
npm run typecheck
```

`npm test` covers the split engine (equal split edge cases plus 10 000 random bills: never off by 1đ, shares differ by at most 1đ, deterministic), ledger, payment state machine, VietQR codec (round-trips), phone numbers and recovery codes. Random tests use a re-implementation of `java.util.Random` with fixed seeds, so every run sees the same cases.

`npm run test:int` starts the Auth + Firestore emulators with the real `firestore.rules`, then drives the real repositories as several separate "devices": who can see a bill (`memberIds`), people added/removed on edit, the payment state machine, delete rules, guests, and attempts to bypass the client by writing to Firestore directly.

Before merging, also check that the Android bundle builds: `npx expo export --platform android`.

## Project layout

```
src/
  domain/      Pure TypeScript business rules (split engine, ledger, VietQR, phone, recovery code). NO react-native / firebase imports.
  data/        Firestore repository, auth, snapshot builder (the only code that knows Firebase)
  state/       React context (auth + live snapshot), local notifications
  ui/          Theme, shared components, bill draft logic
  app/         Expo Router screens (file = route)
  util/        Formatting, QR image export
scripts/       APK build / install helpers
firestore.rules, firestore.indexes.json, firebase.json   Firebase config
```

See [architecture.md](architecture.md) for the data model and request flow, [AGENTS.md](AGENTS.md) for the rules to follow when changing code, [business-requirements.md](business-requirements.md) for FR/NFR status.

## Known limits

- **Push when the app is closed** needs FCM + a Cloud Function (Blaze plan). Today every new inbox document is turned into a local notification while the app is open or in the background; otherwise it waits in the inbox (tab *Tôi*).
- **Offline writes**: React Native has no persistent Firestore cache, so the app needs a connection to start and to write. Realtime listeners keep the UI live while online.
- **Money rules are enforced on the client** (and in the rules where they are not about amounts). Firestore Rules cannot run `SplitEngine`, so a hacked client could, for example, delete a half-paid bill or drop a person whose payment was confirmed. Moving those checks into Cloud Functions is the next hardening step.
- **Changing the split algorithm changes old bills**, because shares are recomputed rather than stored.
- A user's bank account fields are readable by any signed-in user who knows their uid.
- Avatars are initials on a fixed colour; photo upload is not planned.
- **Forgot password without the recovery code** cannot be self-served: there is no email or SMS (the account email is synthetic). An admin can set a new password with the Firebase Admin SDK (e.g. from Cloud Shell: `admin.auth().updateUser(uid, { password })`). Accounts created before this feature have no code until the user creates one in *Tôi*.
- **Bill from a photo** needs a connection and uses an App Check *debug* token (see Firebase step 6). Gemini can misread a blurry receipt, so the filled amount is always shown for the user to check before saving.
- Not yet run with a real banking app scanning a generated QR, and no usability sessions yet (NFR3/NFR4).

## Khai báo dùng AI

Phần mã và tài liệu được viết với sự hỗ trợ của Claude (Anthropic). Mọi quy tắc tiền được kiểm bằng test tự động; kết quả test là bằng chứng, không phải lời của công cụ.
