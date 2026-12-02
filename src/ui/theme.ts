import type { DebtStatus, MyStep, PairState } from '@/domain';

/** Bảng màu giữ nguyên từ colors.xml của bản Android. */
export const colors = {
  ink: '#1C1B19',
  muted: '#5E5A52',
  paper: '#F4F1EA',
  surface: '#FFFFFF',
  line: '#E3DDD0',
  lineStrong: '#D6CFBF',
  sand: '#EFEADF',
  brand: '#0B6B4A',
  brandDark: '#08553A',
  brandOnDark: '#8FD9B5',
  owe: '#B4461A',
  oweOnDark: '#F5B08E',
  onDarkMuted: '#CFC8B8',
  okBg: '#E3F0E8',
  okFg: '#0B5A3F',
  warnBg: '#FBEFD2',
  warnFg: '#6E4700',
  errBg: '#FBE3E3',
  errFg: '#7A1616',
  oweBg: '#F8E6DC',
  oweFg: '#8E3510',
};

export const AVATAR = ['#2F5D8A', '#9A4E1D', '#6B4C9A', '#5E6B2F', '#8A2E4F', '#2E6F6A'];

export function avatarColor(index: number): string {
  return AVATAR[((index % AVATAR.length) + AVATAR.length) % AVATAR.length];
}

export interface PillColors {
  bg: string;
  fg: string;
}

export const PILL_OK: PillColors = { bg: colors.okBg, fg: colors.okFg };
export const PILL_OWE: PillColors = { bg: colors.oweBg, fg: colors.oweFg };
export const PILL_WARN: PillColors = { bg: colors.warnBg, fg: colors.warnFg };
export const PILL_ERR: PillColors = { bg: colors.errBg, fg: colors.errFg };
export const PILL_NEUTRAL: PillColors = { bg: colors.sand, fg: colors.muted };

export function statusLabel(s: DebtStatus): string {
  switch (s) {
    case 'MARKED_PAID':
      return 'Chờ xác nhận';
    case 'CONFIRMED':
      return 'Đã thanh toán';
    case 'DISPUTED':
      return 'Chưa nhận được';
    default:
      return 'Chưa trả';
  }
}

/** {nền, chữ} của nhãn trạng thái. */
export function statusColors(s: DebtStatus): PillColors {
  switch (s) {
    case 'MARKED_PAID':
      return PILL_WARN;
    case 'CONFIRMED':
      return PILL_OK;
    case 'DISPUTED':
      return PILL_ERR;
    default:
      return PILL_OWE;
  }
}

/** Nhãn và màu cho tình trạng gộp nợ với một người (PairSettlement.pairState). */
export function pairStateLabel(s: PairState): string {
  switch (s) {
    case 'TO_PAY':
      return 'Chưa trả';
    case 'WAITING':
      return 'Chờ xác nhận';
    case 'TO_CONFIRM':
      return 'Cần bạn xác nhận';
    case 'TO_COLLECT':
      return 'Chưa trả';
    case 'DISPUTED':
      return 'Chưa nhận được';
    case 'EVEN':
      return 'Bù trừ hết';
  }
}

export function pairStateColors(s: PairState): PillColors {
  switch (s) {
    case 'TO_PAY':
    case 'TO_COLLECT':
      return PILL_OWE;
    case 'WAITING':
    case 'TO_CONFIRM':
      return PILL_WARN;
    case 'DISPUTED':
      return PILL_ERR;
    case 'EVEN':
      return PILL_NEUTRAL;
  }
}

/** Việc của mình trong một lần tất toán (Settlements.myStep). */
export function settlementStepLabel(s: MyStep): string {
  switch (s) {
    case 'TO_PAY':
      return 'Bạn cần chuyển';
    case 'TO_CONFIRM':
      return 'Cần bạn xác nhận';
    case 'WAITING_PAYMENT':
      return 'Chờ người chuyển';
    case 'TO_APPROVE':
      return 'Cần bạn đồng ý';
    case 'WAITING':
      return 'Chờ người khác';
    case 'DONE':
      return 'Xong';
    case 'CANCELLED':
      return 'Đã huỷ';
  }
}

export function settlementStepColors(s: MyStep): PillColors {
  switch (s) {
    case 'TO_PAY':
      return PILL_OWE;
    case 'TO_CONFIRM':
    case 'TO_APPROVE':
      return PILL_WARN;
    case 'DONE':
      return PILL_OK;
    case 'CANCELLED':
      return PILL_ERR;
    default:
      return PILL_NEUTRAL;
  }
}
