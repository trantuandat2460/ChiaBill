import { CATEGORIES, type Category } from './types';

/** Hoá đơn tối đa 999.999.999đ, bằng giới hạn ô "Tổng tiền" ở màn sửa hoá đơn. */
export const RECEIPT_MAX_AMOUNT = 999_999_999;
const TITLE_MAX = 60;

/**
 * Những gì đọc được từ ảnh hoá đơn. Trường nào không đọc được hoặc không hợp lệ thì là null,
 * màn hình chỉ điền những trường khác null.
 */
export interface ReceiptScan {
  /** Tên quán / cửa hàng, dùng làm tiêu đề hoá đơn. */
  title: string | null;
  /** Số tiền phải trả cuối cùng, số nguyên VND, > 0. */
  total: number | null;
  /** Ngày trên hoá đơn, epoch ms (12:00 giờ máy), không sau hôm nay. */
  date: number | null;
  category: Category | null;
}

/**
 * Chuẩn hoá kết quả mô hình trả về (JSON chưa tin cậy) thành ReceiptScan.
 * Trả null khi ảnh không phải hoá đơn hoặc không lấy được trường nào.
 *
 * @param raw  object đã JSON.parse từ phản hồi của mô hình
 * @param now  thời điểm hiện tại (epoch ms), để chặn ngày trong tương lai
 */
export function fromModel(raw: unknown, now: number): ReceiptScan | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.isReceipt === false) return null;
  const scan: ReceiptScan = {
    title: cleanTitle(r.merchant),
    total: parseTotal(r.total),
    date: parseDate(r.date, now),
    category: CATEGORIES.find((c) => c === r.category) ?? null,
  };
  return scan.title == null && scan.total == null && scan.date == null ? null : scan;
}

/** "  Lẩu   Gà  Lá É " → "Lẩu Gà Lá É", cắt còn 60 ký tự. */
function cleanTitle(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  if (s.length === 0) return null;
  return s.length > TITLE_MAX ? s.slice(0, TITLE_MAX).trim() : s;
}

/**
 * Nhận số nguyên (1250000) hoặc chuỗi có dấu chấm/phẩy ngăn nghìn ("1.250.000đ", "1,250,000").
 * Chuỗi có phần lẻ kiểu "1250000.00" bị từ chối vì không phân biệt được với dấu ngăn nghìn.
 */
function parseTotal(v: unknown): number | null {
  let n: number;
  if (typeof v === 'number') {
    n = v;
  } else if (typeof v === 'string') {
    const s = v.trim();
    if (!/^\d{1,3}([.,]\d{3})*\s*(đ|d|vnd|vnđ)?$/i.test(s) && !/^\d+\s*(đ|d|vnd|vnđ)?$/i.test(s)) return null;
    n = Number(s.replace(/\D/g, ''));
  } else {
    return null;
  }
  return Number.isSafeInteger(n) && n > 0 && n <= RECEIPT_MAX_AMOUNT ? n : null;
}

/** "2026-11-28" → 12:00 ngày đó theo giờ máy. Ngày sai, sau hôm nay hoặc trước năm 2000 → null. */
function parseDate(v: unknown, now: number): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(y, mo - 1, d, 12);
  if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return null; // 2026-02-30
  if (y < 2000) return null;
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  if (t.getTime() > endOfToday.getTime()) return null;
  return Math.min(t.getTime(), now);
}

export const ReceiptScan = { fromModel };
