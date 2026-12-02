import * as Clipboard from 'expo-clipboard';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import {
  BankDirectory,
  type Debt,
  Money,
  type PairAction,
  PairSettlement,
  TransferContent,
  VietQrCodec,
  isOpen,
} from '@/domain';
import { useAction, useLedger } from '@/state/AppContext';
import { Avatar, Button, Card, Label, Loading, Muted, Pill, type RowData, Rows, Screen, confirm, toast } from '@/ui/components';
import { PILL_ERR, PILL_NEUTRAL, PILL_WARN, colors, pairStateColors, pairStateLabel, statusColors, statusLabel } from '@/ui/theme';
import { day } from '@/util/format';
import { type QrHandle, saveToGallery } from '@/util/qrExport';

/**
 * Gộp mọi khoản giữa mình và một người qua mọi hoá đơn, bù trừ hai chiều.
 * Bên phải trả quét một QR cho số chênh lệch và bấm "Tôi đã chuyển"; bên được trả xác nhận một lần
 * (đồng thời ghi phần mình nợ là đã trả bằng bù trừ); bên kia xác nhận phần bù trừ là xong.
 */
export default function PersonDebts() {
  const { id: otherId } = useLocalSearchParams<{ id: string }>();
  const app = useLedger();
  const run = useAction();
  const qr = useRef<QrHandle | null>(null);
  const [busy, setBusy] = useState(false);
  if (!app) return <Loading />;
  const { snapshot: s, userId: me, repo } = app;
  const l = s.ledger();
  const p = l.pair(me, otherId);
  const other = s.user(otherId);
  const name = s.name(otherId);
  const guest = !!other?.guest;
  const st = PairSettlement.pairState(p);
  const open = p.iOwe.length + p.theyOwe.length > 0;
  const both = p.iOwe.length > 0 && p.theyOwe.length > 0;
  const amount = Math.abs(p.net);

  const target = p.net < 0 ? s.paymentTarget(otherId) : s.paymentTarget(me);
  const content = TransferContent.forPair(p.net < 0 ? p.iOwe.length : p.theyOwe.length, p.net < 0 ? s.name(me) : name);
  const payload = target && amount > 0 ? VietQrCodec.encode(target, amount, content) : null;

  const plan = (a: PairAction) => PairSettlement.planPairAction(p, a, { offset: !guest });
  const canPay = !guest && plan('PAY').length > 0 && p.net < 0;
  const canSettle = plan('SETTLE').length > 0;
  const canDispute = !guest && plan('DISPUTE').length > 0;

  async function act(a: PairAction, done: string) {
    setBusy(true);
    await run(async () => {
      await repo.applyPairAction(otherId, a, me);
      toast(done);
    });
    setBusy(false);
  }

  async function copy() {
    const text =
      (target ? `${BankDirectory.nameOf(target.bankBin)} · STK ${target.accountNo}\n` : '') +
      `Số tiền: ${amount}\nNội dung: ${content}`;
    await Clipboard.setStringAsync(text);
    toast('Đã sao chép thông tin chuyển khoản.');
  }

  const equation = both
    ? p.net < 0
      ? `${Money.format(p.iOweTotal)} bạn nợ − ${Money.format(p.theyOweTotal)} ${name} nợ bạn`
      : `${Money.format(p.theyOweTotal)} ${name} nợ bạn − ${Money.format(p.iOweTotal)} bạn nợ`
    : null;

  let note: { text: string; c: { bg: string; fg: string } } | null = null;
  if (st === 'WAITING') note = { text: `Bạn đã báo chuyển ${Money.format(amount)}. Đang chờ ${name} xác nhận.`, c: PILL_WARN };
  else if (st === 'DISPUTED' && p.net < 0) {
    note = { text: `${name} báo chưa nhận được tiền. Kiểm tra lại giao dịch rồi bấm “Tôi đã chuyển”.`, c: PILL_ERR };
  } else if (st === 'DISPUTED') note = { text: `Bạn đã báo chưa nhận được. ${name} sẽ kiểm tra lại.`, c: PILL_ERR };
  else if (guest && p.net < 0) {
    note = { text: `${name} là khách nên không xác nhận được trong app. Trả trực tiếp cho ${name}.`, c: PILL_NEUTRAL };
  }

  const rows = (ds: readonly Debt[], iOwe: boolean): RowData[] =>
    ds.map((d) => {
      const b = l.bill(d.billId);
      return {
        key: d.key,
        title: b?.title ?? 'Hoá đơn',
        subtitle: `${iOwe ? `Bạn nợ ${name}` : `${name} nợ bạn`}${b ? ` · ${day(b.createdAt)}` : ''}`,
        amount: (iOwe ? '−' : '+') + Money.format(d.amount),
        amountColor: iOwe ? colors.owe : colors.brand,
        pill: statusLabel(d.status),
        pillColors: statusColors(d.status),
        onPress: () => router.push({ pathname: '/debt/[key]', params: { key: d.key } }),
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
        {equation && <Muted>{equation}</Muted>}
        {open && <Pill text={pairStateLabel(st)} colors={pairStateColors(st)} />}
      </Card>

      {note && (
        <Card style={{ backgroundColor: note.c.bg }}>
          <Text style={{ color: note.c.fg }}>{note.text}</Text>
        </Card>
      )}

      {/* Bên phải trả: một QR cho số chênh lệch */}
      {canPay && payload && target && (
        <Card style={{ alignItems: 'center', gap: 8 }}>
          <QRCode value={payload} size={220} getRef={(c: unknown) => (qr.current = c as QrHandle)} />
          <Muted>Quét bằng app ngân hàng, số tiền đã điền sẵn</Muted>
          <Text style={{ fontWeight: '700' }}>{BankDirectory.nameOf(target.bankBin)}</Text>
          <Text>{target.maskedAccount()}</Text>
          <Muted>{target.accountName === '' ? '—' : target.accountName}</Muted>
          <Muted>{`Nội dung: ${content}`}</Muted>
          <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center' }}>
            Trước khi bấm chuyển, đối chiếu tên người nhận mà app ngân hàng hiện ra.
          </Text>
        </Card>
      )}
      {canPay && !target && (
        <Card style={{ backgroundColor: colors.warnBg, gap: 8 }}>
          <Text style={{ fontWeight: '700', color: colors.warnFg }}>{`${name} chưa khai QR nhận tiền`}</Text>
          <Button
            title={`Nhắc ${name} khai QR`}
            onPress={async () => {
              await run(() =>
                repo.sendReminder(otherId, me, `${s.name(me)} muốn trả bạn ${Money.format(amount)} nhưng bạn chưa khai QR nhận tiền. Vào tab Tôi để khai.`, null, null),
              );
              toast(`Đã nhắc ${name}.`);
            }}
          />
        </Card>
      )}
      {canPay && (
        <View style={{ gap: 8 }}>
          {payload && (
            <Button kind="outline" title="Lưu QR vào ảnh" onPress={async () => {
              try {
                if (qr.current) await saveToGallery(qr.current, `chiabill-gop-${otherId}`);
                toast('Đã lưu vào thư viện ảnh. Mở app ngân hàng › Quét QR › chọn ảnh này.');
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e));
              }
            }} />
          )}
          <Button kind="outline" title="Sao chép thông tin chuyển khoản" onPress={copy} />
          <Button
            title={`Tôi đã chuyển ${Money.format(amount)}`}
            disabled={busy}
            onPress={() =>
              confirm(
                `Báo đã chuyển ${Money.format(amount)}?`,
                `${name} sẽ xác nhận một lần cho ${p.iOwe.length} khoản bạn nợ` +
                  (both ? ` (đã trừ ${Money.format(p.theyOweTotal)} ${name} nợ bạn; phần này ${name} sẽ ghi là đã trả bằng bù trừ).` : '.'),
                'Đã chuyển',
                () => void act('PAY', `Đã báo ${name}. Chờ xác nhận.`),
              )
            }
          />
        </View>
      )}

      {/* Bên được trả */}
      {st === 'TO_CONFIRM' && canSettle && (
        <Card style={{ gap: 8 }}>
          <Text style={{ fontWeight: '700' }}>
            {p.iOwe.length > 0
              ? `${name} báo đã chuyển. Bạn đã nhận được ${Money.format(amount)} chưa?`
              : `${name} báo đã trả ${Money.format(p.theyOweTotal)} (gồm cả phần bù trừ). Xác nhận để đóng các khoản.`}
          </Text>
          <Button
            title={p.iOwe.length > 0 ? `Đã nhận ${Money.format(amount)}` : 'Xác nhận, xong'}
            disabled={busy}
            onPress={() => void act('SETTLE', p.iOwe.length > 0 ? `Đã xác nhận. ${name} sẽ xác nhận phần bù trừ.` : 'Đã xong các khoản với ' + name + '.')}
          />
          {canDispute && (
            <Button kind="outline" title="Chưa nhận được" disabled={busy} onPress={() => void act('DISPUTE', `Đã báo ${name} là bạn chưa nhận được.`)} />
          )}
        </Card>
      )}
      {(st === 'TO_COLLECT' || (st === 'DISPUTED' && p.net > 0)) && canSettle && (
        <View style={{ gap: 8 }}>
          {!guest && (
            <Button
              kind="outline"
              title={`Nhắc ${name}`}
              onPress={async () => {
                await run(() =>
                  repo.sendReminder(
                    otherId, me,
                    `${s.name(me)} nhắc bạn trả ${Money.format(amount)} (gộp ${p.theyOwe.length} khoản` +
                      (both ? `, đã trừ ${Money.format(p.iOweTotal)} ${s.name(me)} nợ bạn` : '') + '). Mở để xem QR.',
                    null, null,
                  ),
                );
                toast(`Đã nhắc ${name}.`);
              }}
            />
          )}
          <Button
            title={`${name} đã trả ${Money.format(amount)}`}
            disabled={busy}
            onPress={() =>
              confirm(
                `Ghi nhận ${name} đã trả ${Money.format(amount)}?`,
                `Xác nhận ${p.theyOwe.length} khoản ${name} nợ bạn` +
                  (both && !guest ? `; ${p.iOwe.length} khoản bạn nợ ${name} được ghi là đã trả bằng bù trừ, chờ ${name} xác nhận.` : '.'),
                'Ghi nhận',
                () => void act('SETTLE', `Đã ghi nhận ${name} trả ${Money.format(amount)}.`),
              )
            }
          />
        </View>
      )}
      {st === 'EVEN' && canSettle && (
        <Button
          title="Bù trừ hết"
          disabled={busy}
          onPress={() =>
            confirm(
              'Bù trừ hết?',
              `Hai bên nợ nhau ${Money.format(p.theyOweTotal)}, không ai cần chuyển tiền. ${name} sẽ xác nhận để đóng các khoản.`,
              'Bù trừ',
              () => void act('SETTLE', `Đã bù trừ. Chờ ${name} xác nhận.`),
            )
          }
        />
      )}

      {p.theyOwe.length > 0 && (
        <>
          <Label>{`${name} nợ bạn · ${Money.format(p.theyOweTotal)}`}</Label>
          <Rows rows={rows(p.theyOwe, false)} />
        </>
      )}
      {p.iOwe.length > 0 && (
        <>
          <Label>{`Bạn nợ ${name} · ${Money.format(p.iOweTotal)}`}</Label>
          <Rows rows={rows(p.iOwe, true)} />
        </>
      )}
      {doneCount > 0 && <Muted>{`${doneCount} khoản đã xong với ${name}; xem trong từng hoá đơn.`}</Muted>}
    </Screen>
  );
}
