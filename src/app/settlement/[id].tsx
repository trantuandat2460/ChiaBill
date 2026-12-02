import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Money, Settlements } from '@/domain';
import { useAction, useLedger } from '@/state/AppContext';
import { Button, Card, Label, Loading, Muted, Pill, type RowData, Rows, Screen, confirm, toast } from '@/ui/components';
import { PayCard, SettlementTable } from '@/ui/settlement/SettlementTable';
import { PILL_ERR, PILL_NEUTRAL, PILL_OK, colors, settlementStepColors, settlementStepLabel } from '@/ui/theme';
import { ago, day } from '@/util/format';

/**
 * Một lần tất toán (hai hoặc nhiều người). Mỗi người bấm đúng một lần theo phần của mình:
 * người phải chuyển "Tôi đã chuyển", người được nhận "Đã nhận đủ", người không chuyển không nhận "Đồng ý".
 * Người bấm cuối đóng mọi khoản trong bảng. Ai cũng huỷ được khi chưa xong.
 */
export default function SettlementScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const app = useLedger();
  const run = useAction();
  const [busy, setBusy] = useState(false);
  if (!app) return <Loading />;
  const { snapshot: s, userId: me, repo } = app;
  const st = s.settlement(id);
  if (!st) {
    return (
      <Screen>
        <Muted>Không tìm thấy lần tất toán này (có thể bạn không ở trong đó).</Muted>
      </Screen>
    );
  }
  const name = (x: string) => s.name(x);
  const who = (x: string) => (x === me ? 'Bạn' : name(x));
  const step = Settlements.myStep(st, me);
  const part = Settlements.partOf(st, me);
  const two = st.memberIds.length === 2;
  const myName = name(me);
  const code = Settlements.settlementCode(st.id);
  const waitingFor = st.memberIds.filter((x) => !st.approvedBy.includes(x));
  const outTotal = part.out.reduce((t, x) => t + x.amount, 0);
  const inTotal = part.in.reduce((t, x) => t + x.amount, 0);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    await run(async () => {
      await fn();
      toast(done);
    });
    setBusy(false);
  }
  async function approve() {
    setBusy(true);
    await run(async () => {
      const finished = await repo.approveSettlement(st!.id, me);
      toast(finished ? 'Xong! Mọi khoản trong bảng đã thanh toán.' : 'Đã xác nhận. Chờ những người còn lại.');
    });
    setBusy(false);
  }
  const remind = (to: string, message: string) =>
    run(async () => {
      await repo.sendReminder(to, me, message, null, null, st.id);
      toast(`Đã nhắc ${name(to)}.`);
    });

  const members: RowData[] = st.memberIds.map((x) => {
    const p = Settlements.partOf(st, x);
    const role = p.out.length > 0
      ? `chuyển ${p.out.map((t) => `${t.to === me ? 'bạn' : name(t.to)} ${Money.format(t.amount)}`).join(', ')}`
      : p.in.length > 0
        ? `nhận ${Money.format(p.in.reduce((t, y) => t + y.amount, 0))}`
        : 'không chuyển, không nhận';
    const ok = st.approvedBy.includes(x);
    return {
      key: x,
      avatarName: name(x),
      colorIndex: s.colorIndex(x),
      title: who(x),
      subtitle: role,
      pill: ok ? 'Đã xác nhận' : st.status === 'OPEN' ? 'Chưa xác nhận' : '—',
      pillColors: ok ? PILL_OK : PILL_NEUTRAL,
    };
  });

  const status =
    st.status === 'CONFIRMED'
      ? { text: `Xong ${day(st.updatedAt)}: mọi khoản trong bảng đã thanh toán.`, c: PILL_OK }
      : st.status === 'CANCELLED'
        ? {
            text: `${who(st.cancelledBy ?? '')} ${st.cancelReason === 'NOT_RECEIVED' ? 'báo chưa nhận được tiền' : 'đã huỷ'} ${ago(st.updatedAt)}. Các khoản giữ nguyên, có thể tất toán lại.`,
            c: PILL_ERR,
          }
        : null;

  return (
    <Screen>
      <Stack.Screen options={{ title: two ? 'Tất toán' : 'Tất toán chung' }} />
      <Card style={{ gap: 6 }}>
        <Text style={{ fontSize: 17, fontWeight: '800', color: colors.ink }}>
          {two
            ? `Tất toán với ${name(st.memberIds.find((x) => x !== me) ?? '')}`
            : `Tất toán chung · ${st.memberIds.length} người`}
        </Text>
        <Muted>{`Lập bởi ${who(st.createdBy)} ${ago(st.createdAt)} · mã ${code}`}</Muted>
        <View style={{ flexDirection: 'row' }}>
          <Pill text={settlementStepLabel(step)} colors={settlementStepColors(step)} />
        </View>
        {st.status === 'OPEN' && (
          <Text style={{ fontSize: 16, color: colors.ink }}>
            {Settlements.partSentence(st, me, name).replace(/^bạn/, 'Bạn')}
          </Text>
        )}
      </Card>

      {status && (
        <Card style={{ backgroundColor: status.c.bg }}>
          <Text style={{ color: status.c.fg }}>{status.text}</Text>
        </Card>
      )}

      {/* Người phải chuyển: một QR cho mỗi lần chuyển */}
      {step === 'TO_PAY' && (
        <>
          {part.out.map((t) => (
            <PayCard
              key={t.to}
              transfer={t}
              toName={name(t.to)}
              target={s.paymentTarget(t.to)}
              memo={Settlements.transferMemo(st, t, myName, st.id)}
              onRemind={() => remind(t.to, `${myName} cần chuyển bạn ${Money.format(t.amount)} để tất toán nhưng bạn chưa khai QR nhận tiền. Vào tab Tôi để khai.`)}
            />
          ))}
          <Button
            title={`Tôi đã chuyển ${Money.format(outTotal)}`}
            disabled={busy}
            onPress={() =>
              confirm(
                `Báo đã chuyển ${Money.format(outTotal)}?`,
                `Người nhận sẽ kiểm tài khoản rồi xác nhận. Khi mọi người xác nhận xong, ${Settlements.explain(st, name).billCount} hoá đơn trong bảng được thanh toán hết.`,
                'Đã chuyển',
                () => void approve(),
              )
            }
          />
        </>
      )}

      {step === 'TO_CONFIRM' && (
        <Card style={{ gap: 8 }}>
          <Text style={{ fontWeight: '700', color: colors.ink }}>
            {`${part.in.map((t) => `${name(t.from)} báo đã chuyển ${Money.format(t.amount)}`).join(', ')} cho bạn. Kiểm tra tài khoản rồi xác nhận.`}
          </Text>
          <Button title={`Đã nhận đủ ${Money.format(inTotal)}`} disabled={busy} onPress={() => void approve()} />
          <Button
            kind="outline"
            title="Chưa nhận được"
            disabled={busy}
            onPress={() =>
              confirm('Báo chưa nhận được?', 'Lần tất toán này sẽ bị huỷ, các khoản giữ nguyên. Người chuyển kiểm tra lại rồi tất toán lại.', 'Báo', () =>
                void act(() => repo.cancelSettlement(st.id, me, 'NOT_RECEIVED'), 'Đã báo chưa nhận được.'),
              )
            }
          />
        </Card>
      )}

      {step === 'WAITING_PAYMENT' && (
        <Card style={{ gap: 8 }}>
          <Text style={{ color: colors.ink }}>
            {`Chờ ${part.in.filter((t) => !st.approvedBy.includes(t.from)).map((t) => `${name(t.from)} chuyển ${Money.format(t.amount)}`).join(', ')}.`}
          </Text>
          {part.in
            .filter((t) => !st.approvedBy.includes(t.from))
            .map((t) => (
              <Button
                key={t.from}
                kind="outline"
                title={`Nhắc ${name(t.from)}`}
                onPress={() => remind(t.from, `${myName} nhắc bạn chuyển ${Money.format(t.amount)} để tất toán (mã ${code}). Mở để xem bảng và QR.`)}
              />
            ))}
        </Card>
      )}

      {step === 'TO_APPROVE' && (
        <Card style={{ gap: 8 }}>
          <Text style={{ color: colors.ink }}>
            Bạn nợ và được nợ bằng nhau trong bảng này nên không phải chuyển hay nhận tiền. Đồng ý để những người còn lại trả thẳng cho nhau.
          </Text>
          <Button title="Đồng ý" disabled={busy} onPress={() => void approve()} />
        </Card>
      )}

      {step === 'WAITING' && waitingFor.length > 0 && (
        <Card style={{ gap: 8 }}>
          <Text style={{ color: colors.ink }}>{`Bạn đã xác nhận. Còn chờ ${waitingFor.map(name).join(', ')}.`}</Text>
          {waitingFor.map((x) => (
            <Button
              key={x}
              kind="outline"
              title={`Nhắc ${name(x)}`}
              onPress={() => remind(x, `${myName} nhắc bạn xác nhận lần tất toán (mã ${code}): ${Settlements.partSentence(st, x, name)}.`)}
            />
          ))}
        </Card>
      )}

      {!two && (
        <>
          <Label>Mọi người</Label>
          <Rows rows={members} />
        </>
      )}

      <SettlementTable draft={st} me={me} name={name} canOpen={(k) => s.ledger().debt(k) != null} />
      {!two && <Muted>Mọi người trong lần tất toán đều thấy bảng này, kể cả khoản giữa hai người khác.</Muted>}

      {st.status === 'OPEN' && (
        <Button
          kind="text"
          title="Huỷ lần tất toán"
          onPress={() =>
            confirm(
              'Huỷ lần tất toán?',
              (st.approvedBy.length > 0 ? 'Đã có người xác nhận (có thể đã chuyển tiền). ' : '') +
                'Huỷ thì các khoản giữ nguyên như trước; ai đã chuyển tiền cần tự trao đổi lại.',
              'Huỷ',
              () => void act(() => repo.cancelSettlement(st.id, me, 'CANCELLED'), 'Đã huỷ lần tất toán.'),
            )
          }
        />
      )}
      {st.status !== 'OPEN' && <Button kind="text" title="Về tab Khoản nợ" onPress={() => router.navigate('/(tabs)/debts')} />}
    </Screen>
  );
}
