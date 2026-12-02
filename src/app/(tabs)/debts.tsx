import { router } from 'expo-router';
import { Text } from 'react-native';
import { Money, type PairBalance, PairSettlement } from '@/domain';
import { useLedger } from '@/state/AppContext';
import type { AppSnapshot } from '@/data/AppSnapshot';
import { Card, Label, Loading, Muted, type RowData, Rows, Screen } from '@/ui/components';
import { colors, pairStateColors, pairStateLabel } from '@/ui/theme';

/**
 * Tab Khoản nợ: mỗi người một dòng, gộp mọi hoá đơn và bù trừ hai chiều.
 * Vd Bình nợ bạn 100.000đ (Lẩu) và bạn nợ Bình 150.000đ (Xe, Cà phê) → "Trả Bình 50.000đ".
 * Chạm một người để xem bảng tất toán, quét một QR cho số ròng; người nhận xác nhận một lần là xong.
 */
export default function Debts() {
  const app = useLedger();
  if (!app) return <Loading />;
  const { snapshot: s, userId: me } = app;
  const pairs = s.ledger().pairs(me);
  const pay = pairs.filter((p) => p.net < 0);
  const collect = pairs.filter((p) => p.net > 0);
  const even = pairs.filter((p) => p.net === 0);
  const { toPay: totalPay, toCollect: totalCollect } = PairSettlement.pairTotals(pairs);
  const merged = pairs.filter((p) => p.iOwe.length > 0 && p.theyOwe.length > 0).length;

  return (
    <Screen>
      {merged > 0 && (
        <Card style={{ backgroundColor: colors.okBg }}>
          <Text style={{ color: colors.okFg }}>
            {`Đã bù trừ nợ hai chiều với ${merged} người: mỗi người chỉ cần chuyển một lần, đúng số chênh lệch, kèm bảng giải thích.`}
          </Text>
        </Card>
      )}
      <Label>{`Bạn cần trả${totalPay > 0 ? ` · ${Money.format(totalPay)}` : ''}`}</Label>
      <Rows rows={pay.map((p) => row(s, me, p))} empty="Bạn không nợ ai." />
      <Label>{`Người khác nợ bạn${totalCollect > 0 ? ` · ${Money.format(totalCollect)}` : ''}`}</Label>
      <Rows rows={collect.map((p) => row(s, me, p))} empty="Chưa ai nợ bạn." />
      {even.length > 0 && (
        <>
          <Label>Nợ nhau bằng nhau</Label>
          <Rows rows={even.map((p) => row(s, me, p))} />
        </>
      )}
      <Muted>Khoản đã xác nhận xong không hiện ở đây; xem lại trong từng hoá đơn.</Muted>
    </Screen>
  );
}

function row(s: AppSnapshot, me: string, p: PairBalance): RowData {
  const other = s.name(p.otherId) + (s.user(p.otherId)?.guest ? ' (khách)' : '');
  const n = p.iOwe.length + p.theyOwe.length;
  const both = p.iOwe.length > 0 && p.theyOwe.length > 0;
  const st = PairSettlement.pairState(p, me, s.pendingSettlement(me, p.otherId));
  return {
    key: p.otherId,
    avatarName: s.name(p.otherId),
    colorIndex: s.colorIndex(p.otherId),
    title: p.net < 0 ? `Trả ${other}` : p.net > 0 ? `${other} nợ bạn` : other,
    subtitle:
      `${n} khoản` +
      (both
        ? ` · đã trừ ${Money.format(Math.min(p.iOweTotal, p.theyOweTotal))} ${p.net < 0 ? `${s.name(p.otherId)} nợ bạn` : `bạn nợ ${s.name(p.otherId)}`}`
        : ''),
    amount: Money.format(Math.abs(p.net)),
    amountColor: p.net < 0 ? colors.owe : p.net > 0 ? colors.brand : colors.muted,
    pill: pairStateLabel(st),
    pillColors: pairStateColors(st),
    onPress: () => router.push({ pathname: '/person/[id]', params: { id: p.otherId } }),
  };
}
