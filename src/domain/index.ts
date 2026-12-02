/** Cổng vào duy nhất của lớp miền. Thuần TypeScript: không import React Native hay Firebase. */
export * from './model/types';
export { Money } from './model/Money';
export { BillSpec, type BillSpecInit } from './model/BillSpec';
export { Bill } from './model/Bill';
export { SplitResult } from './model/SplitResult';
export { ReceiptScan, RECEIPT_MAX_AMOUNT } from './model/ReceiptScan';
export { SplitEngine } from './split/SplitEngine';
export { Ledger } from './ledger/Ledger';
export { PaymentStateMachine, type Action, type Role } from './ledger/PaymentStateMachine';
export {
  PairSettlement,
  MAX_SETTLEMENT_BILLS,
  parseSettlementStatus,
  type Explanation,
  type PairAction,
  type PairBalance,
  type PairState,
  type PairStep,
  type Plan,
  type Settlement,
  type SettlementLine,
  type SettlementStatus,
} from './ledger/PairSettlement';
export { Crc16 } from './qr/Crc16';
export { PaymentTarget } from './qr/PaymentTarget';
export { BankDirectory } from './qr/BankDirectory';
export { TransferContent } from './qr/TransferContent';
export { VietQrCodec, type QrParseResult } from './qr/VietQrCodec';
export { qrErrorMessage, type QrError } from './qr/QrError';
export { Tlv } from './qr/Tlv';
export { PhoneNumber } from './user/PhoneNumber';
export { RecoveryCode, RECOVERY_CODE_BYTES, RECOVERY_CODE_LENGTH } from './user/RecoveryCode';
