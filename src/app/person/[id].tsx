import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Money, PairSettlement, Settlements, isOpen } from '@/domain';
import { useAction, useLedger } from '@/state/AppContext';
import { Avatar, Button, Card, Label, Loading, Muted, Pill, type RowData, Rows, Screen, confirm, toast } from '@/ui/components';
import { PayCard, SettlementTable } from '@/ui/settlement/SettlementTable';
import { PILL_ERR, PILL_NEUTRAL, PILL_OK, PILL_WARN, colors, pairStateColors, pairStateLabel, settlementStepLabel } from '@/ui/theme';
import { day } from '@/util/format';

/**
 * Tất toán với một người qua mọi hoá đơn, bù trừ hai chiều.
 * Bên nợ ròng xem bảng tất toán (ai nợ ai những hoá đơn nào, trừ ra sao), quét một QR cho số chênh lệch và bấm
 * "Tôi đã chuyển": người kia nhận bảng đó kèm thông báo, kiểm tra tài khoản và xác nhận một lần là xong cả
 * hai chiều. Khi các khoản với người này đang nằm trong một lần tất toán (hai hoặc nhiều người), màn này chỉ
 * dẫn sang lần đó.
 */
export default function PersonDebts() {
  const { id: otherId } = useLocalSearchParams<{ id: string }>();
  const app = useLedger();
  const run = useAction();
  const [busy, setBusy] = useState(false);
  if (!app) return <Loading />;
  const { snapshot: s, userId: me, repo } = app;
  const l = s.ledger();
  const p = l.pair(me, otherId);
  const name = s.name(otherId);
  const myName = s.name(me);
  const guest = !!s.user(otherId)?.guest;
  const pending = s.pendingSettlement(me, otherId);
  const st = PairSettlement.pairState(p, me, pending);
  const open = p.iOwe.length + p.theyOwe.length > 0;
  const amount = Math.abs(p.net);
  const draft = s.pairDraft(me, otherId);
  const iPay = !pending && !guest && open && p.net <= 0;
  const history = s.settlementHistory(me, otherId);
  const last = history[0];
  const lastNotReceived = last?.status === 'CANCELLED' && last.cancelReason === 'NOT_RECEIVED';

  let note: { text: string; c: { bg: string; fg: string } } | null = null;
  if (!pending && lastNotReceived && open) {
    note = {
      text:
        last.cancelledBy === me
          ? `Bạn đã báo chưa nhận được lần chuyển trước. ${name} sẽ kiểm tra lại và tất toán lại.`
          : `${name} báo chưa nhận được lần chuyển trước. Kiểm tra lại giao dịch rồi bấm “Tôi đã chuyển” lần nữa.`,
      c: PILL_ERR,
    };
  } else if (!pending && guest && p.net < 0) {
    note = { text: `${name} là khách nên không xác nhận được trong app. Trả trực tiếp cho ${name}, người tạo hoá đơn sẽ ghi nhận.`, c: PILL_NEUTRAL };
  } else if (!pending && p.net > 0 && p.iOwe.length > 0) {
    note = { text: `${name} là bên cần trả: khi ${name} chuyển ${Money.format(amount)} và bấm “Tôi đã chuyển”, bạn chỉ cần xác nhận một lần.`, c: PILL_NEUTRAL };
  }

  async function start() {
    setBusy(true);
    await run(async () => {
      const id = await repo.startSettlement(me, otherId);
      toast(amount > 0 ? `Đã gửi ${name} bảng tất toán. Chờ xác nhận.` : `Đã gửi ${name} đề nghị bù trừ.`);
      router.push({ pathname: '/settlement/[id]', params: { id } });
    });
    setBusy(false);
  }

  async function collect() {
    setBusy(true);
    await run(async () => {
      await repo.collectFrom(otherId, me);
      toast(`Đã ghi nhận ${name} trả ${Money.format(amount)}.`);
    });
    setBusy(false);
  }

  const remind = (message: string) =>
    void run(async () => {
      await repo.sendReminder(otherId, me, message.slice(0, 1000), null, null);
      toast(`Đã nhắc ${name}.`);
    });

  const historyRows: RowData[] = history.slice(0, 5).map((x) => {
    const moved = x.transfers.reduce((t, y) => t + y.amount, 0);
    return {
      key: x.id,
      title:
        x.memberIds.length === 2
          ? moved > 0
            ? `Tất toán ${Money.format(moved)}`
            : 'Bù trừ hết'
          : `Tất toán chung ${x.memberIds.length} người`,
      subtitle: `${new Set(x.lines.map((y) => y.billId)).size} hoá đơn · ${day(x.createdAt)}`,
      pill: x.status === 'CONFIRMED' ? 'Xong' : x.cancelReason === 'NOT_RECEIVED' ? 'Chưa nhận được' : 'Đã huỷ',
      pillColors: x.status === 'CONFIRMED' ? PILL_OK : PILL_ERR,
      onPress: () => router.push({ pathname: '/settlement/[id]', params: { id: x.id } }),
    };
  });
  const doneCount = l.debtsBetween(me, otherId).filter((d) => !isOpen(d.status)).length;

  return (
    <Screen>
      <Stack.Screen options={{ title: name }} />
      <Card style={{ alignItems: 'center', gap: 6 }}>
        <Avatar name={name} colorIndex={s.colorIndex(otherId)} size={48} />
        <Muted>
          {!open
            ? `Không còn khoản nào với ${name}`
            : p.net < 0
              ? `Bạn cần trả ${name}`
              : p.net > 0
                ? `${name} cần trả bạn`
                : 'Hai bên nợ nhau bằng nhau'}
        </Muted>
        {open && (
          <Text style={{ fontSize: 30, fontWeight: '800', color: p.net < 0 ? colors.owe : p.net > 0 ? colors.brand : colors.muted }}>
            {Money.format(amount)}
          </Text>
        )}
        {open && <Pill text={pairStateLabel(st)} colors={pairStateColors(st)} />}
      </Card>

      {pending && (
        <Card style={{ backgroundColor: PILL_WARN.bg, gap: 8 }}>
          <Text style={{ color: PILL_WARN.fg, fontWeight: '700' }}>
            {pending.memberIds.length === 2
              ? `Đang có lần tất toán với ${name}: ${settlementStepLabel(Settlements.myStep(pending, me)).toLowerCase()}.`
              : `Các khoản với ${name} đang nằm trong lần tất toán chung ${pending.memberIds.length} người: ${Settlements.partSentence(pending, me, (x) => s.name(x))}.`}
          </Text>
          <Button title="Mở lần tất toán" onPress={() => router.push({ pathname: '/settlement/[id]', params: { id: pending.id } })} />
        </Card>
      )}

      {note && (
        <Card style={{ backgroundColor: note.c.bg }}>
          <Text style={{ color: note.c.fg }}>{note.text}</Text>
        </Card>
      )}

      {!pending && draft.lines.length > 0 && <SettlementTable draft={draft} me={me} name={(x) => s.name(x)} canOpen={(k) => l.debt(k) != null} />}

      {/* Bên nợ ròng: một QR cho số chênh lệch, rồi báo đã chuyển */}
      {iPay && draft.transfers[0] && (
        <PayCard
          transfer={draft.transfers[0]}
          toName={name}
          target={s.paymentTarget(otherId)}
          memo={Settlements.transferMemo(draft, draft.transfers[0], myName, null)}
          onRemind={() => remind(`${myName} muốn trả bạn ${Money.format(amount)} nhưng bạn chưa khai QR nhận tiền. Vào tab Tôi để khai.`)}
        />
      )}
      {iPay && (
        <Button
          title={amount > 0 ? `Tôi đã chuyển ${Money.format(amount)}` : 'Đề nghị bù trừ hết'}
          disabled={busy}
          onPress={() =>
            confirm(
              amount > 0 ? `Báo đã chuyển ${Money.format(amount)}?` : 'Bù trừ hết?',
              `${name} nhận bảng tất toán ${new Set(draft.lines.map((x) => x.billId)).size} hoá đơn và xác nhận một lần là xong mọi khoản giữa hai bạn` +
                (p.theyOwe.length > 0 ? `, kể cả ${Money.format(p.theyOweTotal)} ${name} nợ bạn.` : '.'),
              amount > 0 ? 'Đã chuyển' : 'Gửi',
              () => void start(),
            )
          }
        />
      )}

      {/* Bên được trả, chưa có gì đang chờ */}
      {!pending && open && p.net > 0 && (
        <View style={{ gap: 8 }}>
          {!guest && (
            <Button
              kind="outline"
              title={`Nhắc ${name}`}
              onPress={() =>
                remind(`${myName} nhắc bạn tất toán ${Money.format(amount)}: ${Settlements.explain(draft, (x) => s.name(x)).summary}. Mở để xem bảng và QR.`)
              }
            />
          )}
          {p.iOwe.length === 0 && (
            <Button
              title={`${name} đã trả ${Money.format(amount)}`}
              disabled={busy}
              onPress={() =>
                confirm(
                  `Ghi nhận ${name} đã trả ${Money.format(amount)}?`,
                  `Xác nhận ${p.theyOwe.length} khoản ${name} nợ bạn là xong (vd đã nhận tiền mặt).`,
                  'Ghi nhận',
                  () => void collect(),
                )
              }
            />
          )}
        </View>
      )}

      {historyRows.length > 0 && (
        <>
          <Label>Các lần tất toán trước</Label>
          <Rows rows={historyRows} />
        </>
      )}
      {doneCount > 0 && <Muted>{`${doneCount} khoản đã xong với ${name}; chạm một dòng trong bảng để xem từng khoản.`}</Muted>}
    </Screen>
  );
}
