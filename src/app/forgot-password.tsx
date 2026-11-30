import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text } from 'react-native';
import { messageForAuthError } from '@/data/AuthRepository';
import { MIN_PASSWORD_LENGTH } from '@/data/FirebaseAuthRepository';
import { PhoneNumber, RecoveryCode } from '@/domain';
import { useApp } from '@/state/AppContext';
import { Button, Card, Field, Muted, Screen, toast } from '@/ui/components';
import { colors } from '@/ui/theme';

/**
 * Quên mật khẩu: số điện thoại + mã khôi phục (cấp lúc đăng ký hoặc ở tab Tôi) → mật khẩu mới.
 * Đặt xong thì đăng nhập luôn; layout gốc tự chuyển sang các tab.
 */
export default function ForgotPassword() {
  const { auth, showRecoveryCode } = useApp();
  const params = useLocalSearchParams<{ phone?: string }>();
  const [phone, setPhone] = useState(params.phone ?? '');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ phone?: string; code?: string; pw?: string; pw2?: string; form?: string }>({});

  async function submit() {
    const e: typeof errors = {};
    if (PhoneNumber.normalize(phone) == null) e.phone = 'Số điện thoại không hợp lệ';
    if (RecoveryCode.normalize(code) == null) e.code = 'Mã gồm 16 ký tự, dạng XXXX-XXXX-XXXX-XXXX';
    if (pw.length < MIN_PASSWORD_LENGTH) e.pw = `Mật khẩu mới tối thiểu ${MIN_PASSWORD_LENGTH} ký tự`;
    else if (pw2 !== pw) e.pw2 = 'Hai mật khẩu chưa giống nhau';
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    setBusy(true);
    try {
      const { recoverySaved } = await auth.resetPassword(phone, code, pw);
      toast(
        recoverySaved
          ? 'Đã đặt mật khẩu mới. Mã khôi phục cũ vẫn dùng được.'
          : 'Đã đặt mật khẩu mới, nhưng chưa cập nhật được mã khôi phục. Vào tab Tôi để tạo mã mới.',
      );
      showRecoveryCode(null);
      await auth.login(phone, pw);
    } catch (err) {
      setErrors({ form: messageForAuthError(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Quên mật khẩu', headerBackTitle: 'Đăng nhập' }} />
      <Muted>
        Nhập số điện thoại và mã khôi phục 16 ký tự app đã cấp khi bạn tạo tài khoản (hoặc tạo lại ở tab Tôi), rồi
        đặt mật khẩu mới.
      </Muted>
      <Field
        label="Số điện thoại"
        placeholder="vd 0905 555 555"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
        error={errors.phone}
      />
      <Field
        label="Mã khôi phục"
        placeholder="XXXX-XXXX-XXXX-XXXX"
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        error={errors.code}
      />
      <Field
        label="Mật khẩu mới"
        value={pw}
        onChangeText={setPw}
        secureTextEntry
        autoComplete="new-password"
        error={errors.pw}
      />
      <Field
        label="Nhập lại mật khẩu mới"
        value={pw2}
        onChangeText={setPw2}
        secureTextEntry
        autoComplete="new-password"
        error={errors.pw2}
      />
      {errors.form ? (
        <Card style={{ backgroundColor: colors.errBg, borderColor: colors.errBg }}>
          <Text style={{ color: colors.errFg }} accessibilityLiveRegion="polite">
            {errors.form}
          </Text>
        </Card>
      ) : null}
      <Button title={busy ? 'Đang đặt lại…' : 'Đặt mật khẩu mới'} onPress={submit} disabled={busy} />

      <Card style={{ gap: 4, marginTop: 8 }}>
        <Text style={{ fontWeight: '700' }}>Không còn mã khôi phục?</Text>
        <Muted>
          ChiaBill không tự lấy lại được tài khoản khi mất cả mật khẩu lẫn mã, vì app không giữ mật khẩu của bạn ở dạng
          đọc được. Liên hệ nhóm phát triển: họ có thể đặt lại mật khẩu cho bạn sau khi xác minh đúng chủ số điện thoại.
        </Muted>
      </Card>
    </Screen>
  );
}
