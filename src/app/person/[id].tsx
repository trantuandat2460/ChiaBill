import * as Clipboard from 'expo-clipboard';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import {
  BankDirectory,
  Money,
  type PairAction,
  PairSettlement,
  type SettlementLine,
  VietQrCodec,
  isOpen,
} from '@/domain';
import { useAction, useLedger } from '@/state/AppContext';
import { Avatar, Button, Card, Label, Loading, Muted, Pill, type RowData, Rows, Screen, confirm, toast } from '@/ui/components';
import { PILL_ERR, PILL_NEUTRAL, PILL_OK, PILL_WARN, colors, pairStateColors, pairStateLabel } from '@/ui/theme';
import { ago, day } from '@/util/format';
import { type QrHandle, saveToGallery } from '@/util/qrExport';

/**
 * Tất toán gộp với một người qua mọi hoá đơn, bù trừ hai chiều.
 * Bên nợ ròng xem bảng tất toán (ai nợ ai những hoá đơn nào, trừ ra sao), quét một QR cho số chênh lệch và bấm
 * "Tôi đã chuyển": người kia nhận bảng đó kèm thông báo, kiểm tra tài khoản và xác nhận một lần là xong cả
 * hai chiều.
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
  const myName = s.name(me);
  const guest = !!other?.guest;
  const pending = s.pendingSettlement(me, otherId);
  const st = PairSettlement.pairState(p, me, pending);
  const open = p.iOwe.length + p.theyOwe.length > 0;
  const nameOf = (id: string) => (id === me ? 'Bạn' : s.name(id));

  // Bảng tất toán: lần đang chờ (giữ đúng như lúc lập) hoặc bản xem trước từ các khoản đang mở.
  const preview = { fromId: p.net <= 0 ? me : otherId, toId: p.net <= 0 ? otherId : me, lines: s.settlementLines(me, otherId) };
  const table = pending ?? preview;
  const ex = PairSettlement.explain(table, nameOf);
  const exShare = PairSettlement.explain(table, (id) => s.name(id));
  const newSince = pending
    ? [...p.iOwe, ...p.theyOwe].filter((d) => !pending.lines.some((x) => x.key === d.key)).length
    : 0;

  const iPay = !pending && !guest && open && p.net <= 0;
  const amount = Math.abs(p.net);
  const target = s.paymentTarget(otherId);
  const memo = PairSettlement.transferMemo(preview, myName);
  const payload = iPay && target && amount > 0 ? VietQrCodec.encode(target, amount, memo) : null;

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
      (target ? `${BankDirectory.nameOf(target.bankBin)} · STK ${target.accountNo} · ${target.accountName}\n` : '') +
      `Số tiền: ${amount}\nNội dung: ${memo}\n\n${exShare.text}`;
    await Clipboard.setStringAsync(text);
    toast('Đã sao chép thông tin chuyển khoản kèm bảng tất toán.');
  }

  let note: { text: string; c: { bg: string; fg: string } } | null = null;
  if (pending && pending.fromId === me) {
    note = {
      text: pending.amount > 0
        ? `Bạn đã báo chuyển ${Money.format(pending.amount)} ${ago(pending.createdAt)}. Đang chờ ${name} xác nhận; xác nhận xong là hết nợ cả hai chiều.`
        : `Bạn đã đề nghị bù trừ hết ${ago(pending.createdAt)}. Đang chờ ${name} đồng ý.`,
      c: PILL_WARN,
    };
  } else if (!pending && st === 'DISPUTED' && p.net < 0) {
    note = { text: `${name} báo chưa nhận được lần chuyển trước. Kiểm tra lại giao dịch rồi bấm “Tôi đã chuyển” lần nữa.`, c: PILL_ERR };
  } else if (!pending && st === 'DISPUTED') {
    note = { text: `Bạn đã báo chưa nhận được. ${name} sẽ kiểm tra lại và tất toán lại.`, c: PILL_ERR };
  } else if (guest && p.net < 0) {
    note = { text: `${name} là khách nên không xác nhận được trong app. Trả trực tiếp cho ${name}, người tạo hoá đơn sẽ ghi nhận.`, c: PILL_NEUTRAL };
  } else if (!pending && p.net > 0 && p.iOwe.length > 0) {
    note = { text: `${name} là bên cần trả: khi ${name} chuyển ${Money.format(amount)} và bấm “Tôi đã chuyển”, bạn chỉ cần xác nhận một lần.`, c: PILL_NEUTRAL };
  }

  const lineRow = (x: SettlementLine) => (
    <Pressable
      key={x.key}
      onPress={() => router.push({ pathname: '/debt/[key]', params: { key: x.key } })}
      style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4, gap: 8 }}
    >
      <Text style={{ flex: 1 }}>{`${x.title} · ${day(x.date)}`}</Text>
      <Text style={{ fontVariant: ['tabular-nums'] }}>{Money.format(x.amount)}</Text>
    </Pressable>
  );
  const group = (debtor: string, creditor: string, ls: readonly SettlementLine[], total: number) =>
    ls.length > 0 && (
      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text style={{ fontWeight: '700' }}>{`${nameOf(debtor)} nợ ${creditor === me ? 'bạn' : s.name(creditor)}`}</Text>
          <Text style={{ fontWeight: '700' }}>{Money.format(total)}</Text>
        </View>
        {ls.map(lineRow)}
      </View>
    );

  const history: RowData[] = s.settlementHistory(me, otherId).slice(0, 5).map((x) => ({
    key: x.id,
    title: x.amount > 0 ? `${x.fromId === me ? 'Bạn' : name} chuyển ${Money.format(x.amount)}` : 'Bù trừ hết',
    subtitle: `${new Set(x.lines.map((y) => y.billId)).size} hoá đơn · ${day(x.createdAt)}`,
    pill: x.status === 'CONFIRMED' ? 'Xong' : 'Chưa nhận được',
    pillColors: x.status === 'CONFIRMED' ? PILL_OK : PILL_ERR,
  }));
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

      {note && (
        <Card style={{ backgroundColor: note.c.bg }}>
          <Text style={{ color: note.c.fg }}>{note.text}</Text>
        </Card>
      )}

      {/* Bảng tất toán: hoá đơn hai chiều và phép trừ */}
      {table.lines.length > 0 && (
        <>
          <Label>{pending ? `Bảng tất toán · lập ${day(pending.createdAt)}` : 'Bảng tất toán'}</Label>
          <Card style={{ gap: 10 }}>
            {group(table.fromId, table.toId, ex.fromOwes, ex.fromTotal)}
            {group(table.toId, table.fromId, ex.toOwes, ex.toTotal)}
            {ex.toOwes.length > 0 && ex.fromOwes.length > 0 && (
              <Text style={{ color: colors.muted }}>
                {`Bù trừ: ${Money.format(ex.fromTotal)} − ${Money.format(ex.toTotal)} = ${Money.format(ex.amount)}`}
              </Text>
            )}
            <Text style={{ fontWeight: '800', color: colors.brand }}>
              {ex.amount > 0
                ? `→ ${nameOf(table.fromId)} chuyển ${table.toId === me ? 'bạn' : nameOf(table.toId)} ${Money.format(ex.amount)}, xong cả ${ex.billCount} hoá đơn`
                : `→ Không ai cần chuyển tiền, xong cả ${ex.billCount} hoá đơn`}
            </Text>
            <Button kind="outline" title="Gửi bảng tất toán (Zalo, Messenger…)" onPress={() => void Share.share({ message: exShare.text })} />
          </Card>
          {newSince > 0 && <Muted>{`Có ${newSince} khoản mới sau lần tất toán này; sẽ tính vào lần sau.`}</Muted>}
        </>
      )}

      {/* Bên nợ ròng: một QR cho số chênh lệch */}
      {iPay && payload && target && (
        <Card style={{ alignItems: 'center', gap: 8 }}>
          <QRCode value={payload} size={220} getRef={(c: unknown) => (qr.current = c as QrHandle)} />
          <Muted>Quét bằng app ngân hàng, số tiền đã điền sẵn</Muted>
          <Text style={{ fontWeight: '700' }}>{BankDirectory.nameOf(target.bankBin)}</Text>
          <Text>{target.maskedAccount()}</Text>
          <Muted>{target.accountName === '' ? '—' : target.accountName}</Muted>
          <Muted>{`Nội dung: ${memo}`}</Muted>
          <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center' }}>
            Trước khi bấm chuyển, đối chiếu tên người nhận mà app ngân hàng hiện ra.
          </Text>
        </Card>
      )}
      {iPay && amount > 0 && !target && (
        <Card style={{ backgroundColor: colors.warnBg, gap: 8 }}>
          <Text style={{ fontWeight: '700', color: colors.warnFg }}>{`${name} chưa khai QR nhận tiền`}</Text>
          <Button
            title={`Nhắc ${name} khai QR`}
            onPress={async () => {
              await run(() =>
                repo.sendReminder(otherId, me, `${myName} muốn trả bạn ${Money.format(amount)} nhưng bạn chưa khai QR nhận tiền. Vào tab Tôi để khai.`, null, null),
              );
              toast(`Đã nhắc ${name}.`);
            }}
          />
        </Card>
      )}
      {iPay && (
        <View style={{ gap: 8 }}>
          {payload && (
            <Button kind="outline" title="Lưu QR vào ảnh" onPress={async () => {
              try {
                if (qr.current) await saveToGallery(qr.current, `chiabill-tattoan-${otherId}`);
                toast('Đã lưu vào thư viện ảnh. Mở app ngân hàng › Quét QR › chọn ảnh này.');
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e));
              }
            }} />
          )}
          {amount > 0 && <Button kind="outline" title="Sao chép thông tin chuyển khoản" onPress={copy} />}
          <Button
            title={amount > 0 ? `Tôi đã chuyển ${Money.format(amount)}` : 'Đề nghị bù trừ hết'}
            disabled={busy}
            onPress={() =>
              confirm(
                amount > 0 ? `Báo đã chuyển ${Money.format(amount)}?` : 'Bù trừ hết?',
                `${name} nhận bảng tất toán ${ex.billCount} hoá đơn và xác nhận một lần là xong mọi khoản giữa hai bạn` +
                  (ex.toOwes.length > 0 ? `, kể cả ${Money.format(ex.toTotal)} ${name} nợ bạn.` : '.'),
                amount > 0 ? 'Đã chuyển' : 'Gửi',
                () => void act('PAY', `Đã gửi ${name} bảng tất toán. Chờ xác nhận.`),
              )
            }
          />
        </View>
      )}
      {pending && pending.fromId === me && (
        <Button
          kind="outline"
          title={`Nhắc ${name} xác nhận`}
          onPress={async () => {
            await run(() =>
              repo.sendReminder(otherId, me, `${myName} nhắc bạn xác nhận lần tất toán ${Money.format(pending.amount)} (${ex.billCount} hoá đơn).`, null, null),
            );
            toast(`Đã nhắc ${name}.`);
          }}
        />
      )}

      {/* Người nhận lần tất toán đang chờ */}
      {pending && pending.toId === me && (
        <Card style={{ gap: 8 }}>
          <Text style={{ fontWeight: '700' }}>
            {pending.amount > 0
              ? `${name} báo đã chuyển ${Money.format(pending.amount)} cho bạn. Kiểm tra tài khoản rồi xác nhận.`
              : `${name} đề nghị bù trừ hết, không ai cần chuyển tiền.`}
          </Text>
          <Button
            title={pending.amount > 0 ? `Đã nhận ${Money.format(pending.amount)}, xong cả ${ex.billCount} hoá đơn` : 'Đồng ý bù trừ'}
            disabled={busy}
            onPress={() => void act('CONFIRM', `Xong mọi khoản với ${name}.`)}
          />
          {pending.amount > 0 && (
            <Button kind="outline" title="Chưa nhận được" disabled={busy} onPress={() => void act('DISPUTE', `Đã báo ${name} là bạn chưa nhận được.`)} />
          )}
        </Card>
      )}

      {/* Bên được trả, chưa có gì chờ */}
      {!pending && open && p.net > 0 && (
        <View style={{ gap: 8 }}>
          {!guest && (
            <Button
              kind="outline"
              title={`Nhắc ${name}`}
              onPress={async () => {
                const e = PairSettlement.explain(preview, (id) => s.name(id));
                await run(() =>
                  repo.sendReminder(otherId, me, `${myName} nhắc bạn tất toán ${Money.format(amount)}: ${e.summary}. Mở để xem bảng và QR.`.slice(0, 1000), null, null),
                );
                toast(`Đã nhắc ${name}.`);
              }}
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
                  () => void act('COLLECT', `Đã ghi nhận ${name} trả ${Money.format(amount)}.`),
                )
              }
            />
          )}
        </View>
      )}

      {history.length > 0 && (
        <>
          <Label>Các lần tất toán trước</Label>
          <Rows rows={history} />
        </>
      )}
      {doneCount > 0 && <Muted>{`${doneCount} khoản đã xong với ${name}; chạm một dòng trong bảng để xem từng khoản.`}</Muted>}
    </Screen>
  );
}
