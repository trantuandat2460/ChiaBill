import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from './theme';

type Listener = (message: string) => void;
const listeners = new Set<Listener>();

/** Gửi một câu báo tới ToastHost (iOS không có ToastAndroid). */
export function showToast(message: string): void {
  listeners.forEach((l) => l(message));
}

const SHOW_MS = 2800;

/**
 * Thông báo ngắn kiểu Android cho iOS: nổi ở đáy màn, tự ẩn, không chặn thao tác như Alert.
 * Đặt một lần ở layout gốc. Trình đọc màn hình (VoiceOver) được đọc câu báo.
 */
export function ToastHost() {
  const insets = useSafeAreaInsets();
  const [message, setMessage] = useState<string | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const listener: Listener = (m) => {
      if (timer.current) clearTimeout(timer.current);
      setMessage(m);
      AccessibilityInfo.announceForAccessibility(m);
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }).start();
      timer.current = setTimeout(() => {
        Animated.timing(opacity, { toValue: 0, duration: 220, useNativeDriver: true }).start(() => setMessage(null));
      }, SHOW_MS + Math.min(m.length * 25, 2500));
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [opacity]);

  if (message == null) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.wrap, { bottom: insets.bottom + 72, opacity }]}
      accessibilityLiveRegion="polite"
    >
      <Text style={styles.text}>{message}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 24,
    right: 24,
    alignItems: 'center',
    backgroundColor: colors.ink,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  text: { color: '#fff', fontSize: 14, textAlign: 'center' },
});
