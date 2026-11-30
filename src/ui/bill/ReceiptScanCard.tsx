import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { ActivityIndicator, Image, Linking, Text, View } from 'react-native';
import type { ReceiptScan } from '@/domain';
import { Money } from '@/domain';
import type { ReceiptReader } from '@/data/ReceiptReader';
import { Button, Card, Muted, confirm } from '@/ui/components';
import { colors } from '@/ui/theme';
import { fullDate } from '@/util/format';

type State =
  | { kind: 'idle' }
  | { kind: 'reading'; uri: string }
  | { kind: 'done'; uri: string; summary: string }
  | { kind: 'error'; uri: string | null; message: string };

/** Ảnh chỉ cần đủ nét để đọc chữ; nén vừa phải để gửi nhanh và dưới giới hạn 7 MB của Gemini. */
const PICK_OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.5, base64: true, exif: false };

/**
 * Thẻ "Nhập từ ảnh hoá đơn" ở đầu màn hoá đơn mới: chụp hoặc chọn ảnh → đọc bằng Gemini → gọi onScanned để
 * màn hình điền form. Ảnh không được lưu; người dùng vẫn phải xem lại và bấm "Lưu hoá đơn".
 */
export function ReceiptScanCard({
  reader,
  onScanned,
}: {
  reader: ReceiptReader;
  /** Trả về câu tóm tắt các ô vừa điền, vd "Tổng tiền 240.000đ · Ngày 28/11/2026". */
  onScanned: (scan: ReceiptScan) => string;
}) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const busy = state.kind === 'reading';

  async function pick(fromCamera: boolean) {
    if (fromCamera) {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        if (!perm.canAskAgain) {
          confirm('Cần quyền camera', 'Mở Cài đặt để cho ChiaBill dùng camera chụp hoá đơn.', 'Mở Cài đặt', () => {
            void Linking.openSettings();
          });
        }
        return;
      }
    }
    const res = fromCamera
      ? await ImagePicker.launchCameraAsync(PICK_OPTIONS)
      : await ImagePicker.launchImageLibraryAsync(PICK_OPTIONS);
    if (res.canceled || res.assets.length === 0) return;
    const asset = res.assets[0];
    if (!asset.base64) {
      setState({ kind: 'error', uri: asset.uri, message: 'Không mở được ảnh này. Thử ảnh khác.' });
      return;
    }
    setState({ kind: 'reading', uri: asset.uri });
    try {
      const scan = await reader.read({ base64: asset.base64, mimeType: asset.mimeType ?? 'image/jpeg' });
      setState({ kind: 'done', uri: asset.uri, summary: onScanned(scan) });
    } catch (e) {
      setState({ kind: 'error', uri: asset.uri, message: e instanceof Error ? e.message : String(e) });
    }
  }

  const uri = state.kind === 'idle' ? null : state.uri;

  return (
    <Card style={{ gap: 10, ...(state.kind === 'idle' && { borderStyle: 'dashed', borderColor: colors.lineStrong }) }}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        {uri ? (
          <Image source={{ uri }} style={{ width: 56, height: 72, borderRadius: 6, backgroundColor: colors.sand }} />
        ) : (
          <Text style={{ fontSize: 30 }} accessibilityElementsHidden importantForAccessibility="no">🧾</Text>
        )}
        <View style={{ flex: 1, gap: 2 }}>
          {state.kind === 'idle' && (
            <>
              <Text style={{ fontWeight: '700' }}>Nhập từ ảnh hoá đơn</Text>
              <Muted>Chụp hoá đơn để tự điền tổng tiền, ngày và tên quán.</Muted>
            </>
          )}
          {state.kind === 'reading' && (
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }} accessibilityLiveRegion="polite">
              <ActivityIndicator color={colors.brand} />
              <Text>Đang đọc hoá đơn…</Text>
            </View>
          )}
          {state.kind === 'done' && (
            <View accessibilityLiveRegion="polite">
              <Text style={{ fontWeight: '700', color: colors.okFg }}>✓ Đã điền từ ảnh</Text>
              <Muted>{state.summary}</Muted>
              <Muted>Kiểm tra lại số tiền trước khi lưu.</Muted>
            </View>
          )}
          {state.kind === 'error' && (
            <Text style={{ color: colors.errFg }} accessibilityLiveRegion="polite">{state.message}</Text>
          )}
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button
          style={{ flex: 1 }}
          kind={state.kind === 'idle' ? 'primary' : 'outline'}
          title={state.kind === 'idle' ? 'Chụp hoá đơn' : 'Chụp lại'}
          onPress={() => void pick(true)}
          disabled={busy}
        />
        <Button style={{ flex: 1 }} kind="outline" title="Chọn ảnh" onPress={() => void pick(false)} disabled={busy} />
      </View>
    </Card>
  );
}

/** "Tổng tiền 240.000đ · Ngày 28/11/2026 · Tên Phở Thìn" — chỉ các ô thật sự được điền. */
export function receiptSummary(scan: ReceiptScan, filled: readonly string[]): string {
  const parts: string[] = [];
  if (filled.includes('total') && scan.total != null) parts.push(`Tổng tiền ${Money.format(scan.total)}`);
  if (filled.includes('date') && scan.date != null) parts.push(`Ngày ${fullDate(scan.date)}`);
  if (filled.includes('title') && scan.title != null) parts.push(`Tiêu đề "${scan.title}"`);
  if (parts.length === 0) return 'Không có ô nào cần đổi.';
  if (!filled.includes('total')) parts.push('chưa thấy tổng tiền, nhập tay giúp');
  return parts.join(' · ');
}
