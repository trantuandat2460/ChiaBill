import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Modal, Platform, Share, Text, View } from 'react-native';
import { RecoveryCode } from '@/domain';
import { Button, Card, Muted } from './components';
import { colors } from './theme';

/**
 * Hiện mã khôi phục vừa cấp (sau khi đăng ký hoặc tạo mã mới ở tab Tôi). App không lưu mã ở đâu
 * khác để xem lại được, nên đây là lần duy nhất người dùng thấy mã: nút đóng ghi rõ "Tôi đã lưu mã".
 */
export function RecoveryCodeModal({ code, onClose }: { code: string | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  if (code == null) return null;
  const shown = RecoveryCode.format(code);

  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => undefined}>
      <View style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 20 }}>
        <Card style={{ gap: 12 }}>
          <Text style={{ fontSize: 18, fontWeight: '700' }} accessibilityRole="header">
            Mã khôi phục của bạn
          </Text>
          <Muted>Dùng mã này cùng số điện thoại khi quên mật khẩu.</Muted>
          <View
            style={{ backgroundColor: colors.sand, borderRadius: 10, paddingVertical: 14, alignItems: 'center' }}
            accessible
            accessibilityLabel={`Mã khôi phục: ${shown.split('').join(' ')}`}
          >
            <Text
              selectable
              style={{
                fontSize: 22,
                fontWeight: '800',
                letterSpacing: 1.5,
                color: colors.ink,
                fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
              }}
            >
              {shown}
            </Text>
          </View>
          <Card style={{ backgroundColor: colors.warnBg, borderColor: colors.warnBg }}>
            <Text style={{ color: colors.warnFg }}>
              App chỉ hiện mã này một lần. Chụp màn hình hoặc chép vào nơi an toàn. Ai có mã và số điện thoại của bạn
              đều đặt lại được mật khẩu, nên đừng gửi mã cho người khác.
            </Text>
          </Card>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button
              kind="outline"
              style={{ flex: 1 }}
              title={copied ? 'Đã sao chép' : 'Sao chép'}
              onPress={async () => {
                await Clipboard.setStringAsync(shown);
                setCopied(true);
              }}
            />
            <Button
              kind="outline"
              style={{ flex: 1 }}
              title="Lưu vào…"
              onPress={() => {
                void Share.share({ message: `Mã khôi phục ChiaBill: ${shown}` });
              }}
            />
          </View>
          <Button
            title="Tôi đã lưu mã"
            onPress={() => {
              setCopied(false);
              onClose();
            }}
          />
        </Card>
      </View>
    </Modal>
  );
}
