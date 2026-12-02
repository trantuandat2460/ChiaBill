# System Architecture — ChiaBill (v0.4.0, React Native + Firebase)

## 1. Tech stack

| Concern | Choice |
|---------|--------|
| App | React Native 0.88, Expo SDK 58, Expo Router, TypeScript strict |
| Auth | Firebase Auth, email/password; email = `<normalised phone>@phone.chiabill.app` |
| Database | Cloud Firestore, realtime listeners, Security Rules |
| QR | `react-native-qrcode-svg` (encode), `expo-camera` (scan + decode from image) |
| Notifications | `expo-notifications`, local notifications triggered by new inbox documents |
| Receipt photo | `expo-image-picker` + Firebase AI Logic (`firebase/ai`, Gemini Developer API) + App Check debug token |
| Tests | Jest + `jest-expo`; Firebase Emulator Suite for integration |

## 2. Layers

```
src/app (Expo Router screens)
   │ useLedger() / useAction()
src/state/AppContext ── auth state + live AppSnapshot
   │
src/data ── LedgerRepository (interface) ◄── FirebaseLedgerRepository ──► Firestore
   │            AuthRepository ◄── FirebaseAuthRepository ──► Firebase Auth
   │            watchSnapshot: Firestore listeners → AppSnapshot
src/domain ── pure TypeScript, imported by both data and UI
```

**Request flow.** UI → `repo.xxx()` (a Promise) → validate with domain rules → `writeBatch` / `runTransaction` to Firestore → Firestore listeners fire (immediately for local writes, then on server ack) → `watchSnapshot` rebuilds one immutable `AppSnapshot` including the `Ledger` → React context → screens re-render. Errors are `LedgerError` (user-facing Vietnamese message) or the Firebase error.

## 3. Source layout

```
src/domain/
  model/    types.ts (DebtStatus, Category, Debt, ShareLine), Money, BillSpec, Bill, SplitResult,
            ReceiptScan (validates what the model read from a receipt photo)
  split/    SplitEngine (split, check, equal)
  ledger/   Ledger, PaymentStateMachine, PairSettlement (per-person netting across bills)
  qr/       Tlv, Crc16, VietQrCodec, TransferContent, PaymentTarget, BankDirectory, QrError
  user/     PhoneNumber, RecoveryCode
src/data/
  records.ts        Firestore document shapes
  docs.ts           DocumentSnapshot → record (defaults for missing fields)
  mappers.ts        record → domain Bill / PaymentTarget
  AppSnapshot.ts    users, bills, statuses, inbox, friends + Ledger; the only thing UI reads
  watchSnapshot.ts  composes the listeners
  LedgerRepository.ts / FirebaseLedgerRepository.ts
  AuthRepository.ts / FirebaseAuthRepository.ts
  firebase.ts       app/auth/firestore singletons (+ emulator switch, App Check debug token)
  ReceiptReader.ts  ReceiptReader / GeminiReceiptReader: photo → ReceiptScan (nothing stored)
  recoveryCrypto.ts sealPassword / openPassword (AES-GCM, @noble) for forgot password
src/state/          AppContext, notifications
src/ui/             theme, components, RecoveryCodeModal, bill/billDraft (people, guests, applyReceipt), bill/billStatus, bill/ReceiptScanCard
src/app/            login, forgot-password, (tabs)/{index,debts,friends,profile},
                    bill/[id], bill/edit, debt/[key], person/[id], qr-setup
```

### 3.1 Screens → functional requirements

| Screen | FR |
|--------|----|
| `login`, `forgot-password` | FR1, FR21 |
| `(tabs)/index` (bills, newest first; totals) | FR2, FR8 |
| `(tabs)/friends` | FR22 |
| `bill/edit` (people: friends / phone / guests), `bill/[id]` | FR2, FR4, FR5, FR6, FR7, FR20, FR22 |
| `(tabs)/debts` (one row per person, netted), `person/[id]`, `debt/[key]` | FR10, FR11, FR12, FR16, FR18, FR19 |
| `(tabs)/profile`, `qr-setup` | FR13, FR17, FR21 |

## 4. Firestore data model

| Collection / doc | Fields | Notes |
|------------------|--------|-------|
| `users/{uid}` | name, phone (normalised, null for guests), colorIndex, guest, bankBin, accountNo, accountName, qrUpdatedAt, createdAt, createdBy (guests) | Guests have id `guest-<autoId>`. `get` for signed-in users, **no `list`**. |
| `phones/{phone}` | uid | Exact lookup + uniqueness. Created in the same batch as `users/{uid}`; rules check `getAfter(users/uid).phone == phone`. |
| `bills/{id}` | title, payerId, subtotal, **participants[]** (ordered), **memberIds[]**, category, createdBy, createdAt (= spend date), updatedAt | No groups: a bill is the event. `subtotal` is split equally among `participants` in that order (leftover đồng to the first ones); edits keep the order and append new people. `memberIds` = {createdBy, payerId} ∪ participants, used by the query `array-contains uid` and by the rules. Per-person shares are **not** stored. |
| `debtStatuses/{billId:debtorId}` | billId, debtorId, status, updatedAt | Missing = `PENDING`. Read per bill with `where('billId','==',id)`; the rules look up the bill's `memberIds`. |
| `inbox/{id}` | recipientId, fromId, message, billId, debtKey, createdAt | Index `recipientId ASC, createdAt DESC` (`firestore.indexes.json`). |
| `users/{uid}/friends/{friendUid}` | addedAt | Friends list (FR22), one-way. Only the owner reads/writes; the friend must be an existing non-guest account; exactly `addedAt`. `watchSnapshot` listens to it and loads each friend's `users` doc. |
| `recovery/{phone}` | v, nonce, ct, createdAt | Forgot password (FR21). The password sealed with AES-256-GCM under HKDF-SHA256(recovery code, salt = phone); the 16-character code (80 random bits) stays with the user. Public `get` (needed before sign-in), no `list`; only the owner of `phones/{phone}` writes. |

Mapping from v0.3.0 (Room): `UserEntity`→`users`, `GroupEntity`+`MemberEntity`→ (removed: a bill carries its own people), `BillEntity`+`BillItemEntity`→`bills`, `DebtStatusEntity`→`debtStatuses`, `InboxEntity`→`inbox`. `participantsCsv`/`sharesCsv`/`consumersCsv` became real arrays and maps.

## 5. Security Rules (summary)

- Only people in `memberIds` read a bill and its statuses.
- Bills: created with `createdBy == uid`; exactly the allowed fields; `memberIds` must equal {createdBy, payerId} ∪ participants (no hidden members, nobody left out); updated or deleted only by creator or payer; `createdBy` never changes.
- `debtStatuses`: the debtor must be a participant and not the payer; a CONFIRMED status is only deleted together with its bill (`!existsAfter(bill)`); the **payment state machine** is in the rules — only the debtor may write `MARKED_PAID` (from PENDING/DISPUTED); only the payer may write `CONFIRMED` (not from CONFIRMED) or `DISPUTED` (only from MARKED_PAID).
- `inbox`: only the recipient reads or deletes; anyone may create with `fromId == uid`.
- `users/{uid}/friends`: owner only; a friend must exist and not be a guest.
- `recovery`: anyone may `get` one document (ciphertext only); only the owner of `phones/{phone}` may write it, with exactly the fields `v, nonce, ct, createdAt`.
- Not enforceable in rules (needs `SplitEngine`): "don't delete a half-paid bill", "don't drop a person already confirmed as paid", and amounts in bills. Those stay in `FirebaseLedgerRepository`.

## 6. Money and splitting (`src/domain`)

Integer VND, one method: **equal split**. `SplitEngine.split(spec, spec.participants)`:

1. take the participants in the bill's stored order;
2. `equal(total, n)`: everyone gets `floor(total / n)`; the `total mod n` leftover đồng go one each to the first participants (so shares differ by at most 1đ and always add up to the total);
3. the payer always gets a line (amount 0 if they did not take part).

There is no VAT, service fee or rounding step (removed to keep the app simple; v0.3.0 had itemised/custom/percent splits too). The order is stored on the bill and kept on edit (new people appended), so editing a bill never moves the leftover đồng. Bills saved by older builds with another mode are read as an equal split of their `subtotal`.

## 7. Ledger

`Ledger(bills, statuses)` derives debts (payer = creditor) and per-bill or overall totals (`owedTo`, `owedBy`, `openDebtCount`). There is no group-wide settlement plan any more: each debt is paid to that bill's payer. `PaymentStateMachine` is unchanged; its transitions are also encoded in the rules and applied inside a Firestore transaction so two taps cannot skip a state.

### 7.1 Per-person netting (`PairSettlement`)

`Ledger.pairs(me)` groups every open debt by the other person across all bills: `iOwe`, `theyOwe`, `net = theyOwe − iOwe`. The *Khoản nợ* tab shows one row per person with the net amount; `person/[id]` shows one VietQR for `|net|` (content `CB GOP <n> KHOAN <name>`).

Settling a pair never confirms a debt on someone else's behalf; every debt still moves through `PaymentStateMachine`, so the rules are unchanged. `LedgerRepository.applyPairAction(otherId, action, actorId)`:

1. `PAY` (net payer, `net ≤ 0`): marks all my `PENDING`/`DISPUTED` debts to them `MARKED_PAID`.
2. `SETTLE` (receiver, `net ≥ 0`): confirms their debts to me and marks my own debts to them `MARKED_PAID` as the offset (no offset for a guest, who cannot confirm).
3. The first payer `SETTLE`s again to confirm the offset. `DISPUTE` sends their `MARKED_PAID` debts to `DISPUTED`.

Example: A owes B 150k + 45k, B owes A 100k → A transfers 95k and taps *Tôi đã chuyển*; B taps *Đã nhận* (confirms 195k, offsets 100k); A taps *Xác nhận, xong*. Writes are chunked at 15 bills per transaction (rules allow 20 `get`s per request); each chunk re-reads the statuses and aborts if the other person changed one meanwhile. One inbox message per action.

## 8. VietQR

`VietQrCodec.encode/parse` (NAPAS GUID `A000000727`, CRC-16/CCITT-FALSE) is a line-for-line port; vectors and 5 000 round-trips are tested. The QR image is drawn by `react-native-qrcode-svg`; saving/sharing writes the PNG to the cache and uses `expo-media-library` / `expo-sharing`.

## 9. Notifications

The inbox collection is the source of truth. `useInboxNotifications` compares each snapshot's inbox to the ids already seen (the first snapshot is the baseline) and posts a local notification for every new item; tapping it routes to `debt/[key]` or `bill/[id]`. Delivery while the app is fully closed needs FCM + Cloud Functions (not implemented).

## 10. Conventions

- Vietnamese UI text and comments; identifiers in English.
- Domain files import only from `src/domain`. Data files import domain and Firebase. Screens import state, ui and domain.
- Every write goes through `LedgerRepository`; screens call it through `useAction()` so errors surface as toasts.

## 11. Out of scope / known gaps

Offline writes, push when closed, server-enforced money rules, photo avatars. Status listeners are one per bill; a user with hundreds of bills would want a paged list. See README → *Known limits*.
