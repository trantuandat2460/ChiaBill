import type { FirebaseApp } from 'firebase/app';
import { AIError, GoogleAIBackend, Schema, getAI, getGenerativeModel, type GenerativeModel } from 'firebase/ai';
import { CATEGORIES, ReceiptScan } from '@/domain';

/** Lỗi đọc ảnh hoá đơn, message là câu tiếng Việt hiện thẳng cho người dùng. */
export class ReceiptError extends Error {}

export interface ReceiptImage {
  /** Ảnh mã hoá base64, không có tiền tố "data:". */
  base64: string;
  mimeType: string;
}

/** Đọc ảnh hoá đơn thành các trường của form hoá đơn. Ảnh không được lưu lại ở đâu. */
export interface ReceiptReader {
  read(image: ReceiptImage): Promise<ReceiptScan>;
}

/**
 * Gemini qua Firebase AI Logic (Gemini Developer API). Cần bật AI Logic trên Firebase console và App Check
 * (bắt buộc với AI Logic từ 02/11/2026); xem README, mục "Nhập hoá đơn bằng ảnh".
 * Flash-Lite đủ cho việc đọc vài trường in sẵn trên hoá đơn và rẻ nhất.
 */
export const RECEIPT_MODEL = 'gemini-3.5-flash-lite';

/** Gemini nhận ảnh base64 tối đa 7 MB. */
const MAX_BASE64_BYTES = 7 * 1024 * 1024;

const PROMPT = `Bạn đọc ảnh hoá đơn / phiếu thanh toán ở Việt Nam (nhà hàng, quán, siêu thị, taxi, khách sạn...).
Trả về JSON theo schema:
- isReceipt: false nếu ảnh không phải hoá đơn hay phiếu thanh toán.
- merchant: tên quán / cửa hàng in trên hoá đơn, giữ dấu tiếng Việt. Không có thì null.
- total: số tiền khách phải trả CUỐI CÙNG (dòng "Tổng cộng", "Thanh toán", "Tổng tiền", "Total"), đã trừ giảm giá và gồm VAT, phí phục vụ.
  Số nguyên đồng, không có dấu chấm hay ký hiệu tiền ("1.250.000đ" → 1250000). Không phải tiền khách đưa hay tiền thối lại. Không đọc rõ thì null.
- date: ngày trên hoá đơn dạng YYYY-MM-DD. Hoá đơn Việt Nam ghi ngày trước tháng (28/11/2026 → 2026-11-28). Không có thì null.
- category: một trong ${CATEGORIES.join(', ')} (ăn uống, đi lại, lưu trú, mua sắm, giải trí, khác).
Không đoán: trường nào không thấy trên ảnh thì để null.`;

const RESPONSE_SCHEMA = Schema.object({
  properties: {
    isReceipt: Schema.boolean(),
    merchant: Schema.string({ nullable: true }),
    total: Schema.integer({ nullable: true }),
    date: Schema.string({ nullable: true }),
    category: Schema.enumString({ enum: [...CATEGORIES] }),
  },
  optionalProperties: ['merchant', 'total', 'date'],
});

export class GeminiReceiptReader implements ReceiptReader {
  private model: GenerativeModel | null = null;

  constructor(
    private readonly app: FirebaseApp,
    private readonly now: () => number = Date.now,
  ) {}

  private getModel(): GenerativeModel {
    if (!this.model) {
      // Token dùng một lần: AI Logic chặn token phiên thường khi bật chống phát lại (replay protection).
      const ai = getAI(this.app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true });
      this.model = getGenerativeModel(ai, {
        model: RECEIPT_MODEL,
        generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA },
      });
    }
    return this.model;
  }

  async read(image: ReceiptImage): Promise<ReceiptScan> {
    if (image.base64.length > MAX_BASE64_BYTES) {
      throw new ReceiptError('Ảnh quá lớn. Chụp lại gần hơn, chỉ lấy phần hoá đơn.');
    }
    let text: string;
    try {
      const res = await this.getModel().generateContent([
        PROMPT,
        { type: 'inlineData', inlineData: { data: image.base64, mimeType: image.mimeType } },
      ]);
      text = res.response.text();
    } catch (e) {
      throw new ReceiptError(messageOf(e));
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ReceiptError('Không đọc được hoá đơn. Thử chụp lại rõ hơn.');
    }
    const scan = ReceiptScan.fromModel(raw, this.now());
    if (!scan) {
      throw new ReceiptError('Không tìm thấy tổng tiền trên ảnh. Chụp thẳng, đủ sáng, thấy rõ dòng "Tổng cộng".');
    }
    return scan;
  }
}

function messageOf(e: unknown): string {
  // Chi tiết kỹ thuật chỉ ra console (Metro), người dùng thấy câu ngắn.
  console.warn('[ChiaBill] đọc ảnh hoá đơn lỗi:', e);
  if (e instanceof AIError) {
    const status = e.customErrorData?.status;
    if (e.code === 'api-not-enabled' || status === 401 || status === 403) {
      return 'Tính năng đọc ảnh chưa được bật cho app này (Firebase AI Logic / App Check). Báo nhóm phát triển.';
    }
    if (status === 429) return 'Đọc ảnh đang quá tải. Thử lại sau ít phút.';
    if (status == null) return 'Không gửi được ảnh. Kiểm tra mạng rồi thử lại.';
  }
  return 'Không đọc được hoá đơn. Thử lại hoặc nhập tay.';
}
