import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { Money } from '@/domain';
import { useLedger } from '@/state/AppContext';
import { Button, Card, Loading, Muted, type RowData, Rows, Screen } from '@/ui/components';
import { billStatus } from '@/ui/bill/billStatus';
import { PILL_NEUTRAL, PILL_OK, PILL_OWE, PILL_WARN, colors } from '@/ui/theme';
import { day } from '@/util/format';

/**
 * Tab Hoá đơn (màn hình chính): tổng mình được nợ / đang nợ, nút Thêm hoá đơn, và mọi hoá đơn có mình,
 * mới nhất trước. Mỗi hoá đơn là một sự kiện chi tiêu (một bữa lẩu, một chuyến đi): không cần tạo nhóm trước.
 */
export default function Bills() {
  const app = useLedger();
  if (!app) return <Loading />;
  const { snapshot: s, userId: me } = app;
  const l = s.ledger();

  const rows: RowData[] = s.bills().map((b) => {
    const total = l.splitOf(b.id)?.total ?? b.subtotal;
    const people = s.peopleOf(b.id).length;
    const payer = b.payerId === me ? 'Bạn' : s.name(b.payerId);
    const base: RowData = {
      key: b.id,
      avatarName: s.name(b.payerId),
      colorIndex: s.colorIndex(b.payerId),
      title: b.title,
      subtitle: `${day(b.createdAt)} · ${people} người · ${payer} trả ${Money.format(total)}`,
      onPress: () => router.push({ pathname: '/bill/[id]', params: { id: b.id } }),
    };
    const st = billStatus(l, b.id, me);
    switch (st.kind) {
      case 'COLLECT':
        return { ...base, amount: Money.format(st.amount), amountColor: colors.brand, pill: `Chờ ${st.count} người trả`, pillColors: PILL_OK };
      case 'OWE':
        return { ...base, amount: Money.format(st.amount), amountColor: colors.owe, pill: 'Bạn chưa trả', pillColors: PILL_OWE };
      case 'WAITING':
        return { ...base, amount: Money.format(st.amount), amountColor: colors.muted, pill: 'Chờ xác nhận', pillColors: PILL_WARN };
      case 'DONE':
        return { ...base, pill: 'Xong', pillColors: PILL_NEUTRAL };
      case 'NONE':
        return { ...base, pill: 'Không chia phần', pillColors: PILL_NEUTRAL };
    }
  });

  return (
    <Screen>
      <Muted>Chào {s.name(me)}, chúc bạn một ngày tốt lành!</Muted>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Card style={{ flex: 1 }}>
          <Muted>Bạn được nợ</Muted>
          <Text style={{ fontSize: 20, fontWeight: '800', color: colors.brand }}>{Money.format(l.owedTo(me))}</Text>
        </Card>
        <Card style={{ flex: 1 }}>
          <Muted>Bạn đang nợ</Muted>
          <Text style={{ fontSize: 20, fontWeight: '800', color: colors.owe }}>{Money.format(l.owedBy(me))}</Text>
        </Card>
      </View>
      <Button title="Thêm hoá đơn" onPress={() => router.push('/bill/edit')} />
      <Rows
        rows={rows}
        empty="Chưa có hoá đơn nào. Bấm “Thêm hoá đơn”, nhập tổng tiền rồi thêm người từ bạn bè hoặc bằng số điện thoại."
      />
    </Screen>
  );
}
