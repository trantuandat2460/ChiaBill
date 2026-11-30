import { GeminiReceiptReader, ReceiptError } from '../ReceiptReader';

const mockGenerateContent = jest.fn();
jest.mock('firebase/ai', () => {
  class AIError extends Error {
    code: string;
    customErrorData?: { status?: number };
    constructor(code: string, message: string, data?: { status?: number }) {
      super(message);
      this.code = code;
      this.customErrorData = data;
    }
  }
  const s = () => ({});
  return {
    AIError,
    GoogleAIBackend: class {},
    Schema: { object: s, boolean: s, string: s, integer: s, enumString: s },
    getAI: () => ({}),
    getGenerativeModel: () => ({ generateContent: mockGenerateContent }),
  };
});

const { AIError } = jest.requireMock('firebase/ai') as { AIError: new (c: string, m: string, d?: object) => Error };
const NOW = new Date(2026, 10, 30, 15).getTime();
const reader = new GeminiReceiptReader({} as never, () => NOW);
const image = { base64: 'abc', mimeType: 'image/jpeg' };
const replies = (text: string) => mockGenerateContent.mockResolvedValueOnce({ response: { text: () => text } });

beforeEach(() => {
  mockGenerateContent.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('GeminiReceiptReader', () => {
  it('gửi ảnh kèm câu lệnh và trả kết quả đã chuẩn hoá', async () => {
    replies('{"isReceipt":true,"merchant":"Phở Thìn","total":240000,"date":"2026-11-28","category":"AN_UONG"}');
    const r = await reader.read(image);
    expect(r.total).toBe(240_000);
    expect(r.title).toBe('Phở Thìn');
    const parts = mockGenerateContent.mock.calls[0][0];
    expect(parts[1]).toEqual({ type: 'inlineData', inlineData: { data: 'abc', mimeType: 'image/jpeg' } });
  });

  it('ảnh không phải hoá đơn → lỗi có câu hướng dẫn', async () => {
    replies('{"isReceipt":false,"category":"KHAC"}');
    await expect(reader.read(image)).rejects.toThrow(/Tổng cộng/);
  });

  it('phản hồi không phải JSON → ReceiptError', async () => {
    replies('xin lỗi');
    await expect(reader.read(image)).rejects.toBeInstanceOf(ReceiptError);
  });

  it('chưa bật AI Logic / App Check (403) → báo nhóm phát triển', async () => {
    mockGenerateContent.mockRejectedValueOnce(new AIError('fetch-error', 'x', { status: 403 }));
    await expect(reader.read(image)).rejects.toThrow(/chưa được bật/);
  });

  it('ảnh quá 7 MB → không gửi', async () => {
    await expect(reader.read({ base64: 'a'.repeat(7 * 1024 * 1024 + 1), mimeType: 'image/jpeg' })).rejects.toThrow(/quá lớn/);
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });
});
