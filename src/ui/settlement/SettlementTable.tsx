import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useRef } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { BankDirectory, type Draft, Money, type PaymentTarget, type SettlementLine, Settlements, type Transfer, VietQrCodec } from '@/domain';
import { Button, Card, Label, Muted, toast } from '@/ui/components';
import { colors } from '@/ui/theme';
import { type QrHandle, saveToGallery } from '@/util/qrExport';

/**
 * Bảng tất toán: các khoản được gộp (ai nợ ai, hoá đơn nào), số dư từng người sau bù trừ, các lần chuyển.
 * Hai người thì viết gọn dạng "A nợ B … − B nợ A … = …". Có nút gửi bảng qua Zalo, Messenger….
 */
export function SettlementTable({
  draft,
  me,
  name,
  canOpen,
}: {
  draft: Draft;
  me: string;
  /** Tên hiển thị (không thay "Bạn"). */
  name: (id: string) => string;
  /** Khoản mình xem được trong sổ (để chạm mở debt/[key]). */
  canOpen: (key: string) => boolean;
}) {
  const who = (id: string) => (id === me ? 'Bạn' : name(id));
  const whom = (id: string) => (id === me ? 'bạn' : name(id));
  const ex = Settlements.explain(draft, name);
  const nets = Settlements.netsOf(draft.lines);
  const two = draft.memberIds.length === 2;

  const lineRow = (l: SettlementLine, showWho: boolean) => (
    <Pressable
      key={l.key}
      disabled={!canOpen(l.key)}
      onPress={() => router.push({ pathname: '/debt/[key]', params: { key: l.key } })}
      style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4, gap: 8 }}
    >
      <Text style={{ flex: 1, color: colors.ink }}>
        {showWho ? `${who(l.debtorId)} → ${whom(l.creditorId)} · ` : ''}
        {`${l.title} · ${dayMonth(l.date)}`}
      </Text>
      <Text style={{ fontVariant: ['tabular-nums'], color: colors.ink }}>{Money.format(l.amount)}</Text>
    </Pressable>
  );

  let body: React.ReactNode;
  if (two) {
    const [a, b] = draft.transfers[0] ? [draft.transfers[0].from, draft.transfers[0].to] : draft.memberIds;
    const aOwes = draft.lines.filter((l) => l.debtorId === a);
    const bOwes = draft.lines.filter((l) => l.debtorId === b);
    const total = (ls: SettlementLine[]) => ls.reduce((t, l) => t + l.amount, 0);
    const group = (debtor: string, creditor: string, ls: SettlementLine[]) =>
      ls.length > 0 && (
        <View style={{ gap: 2 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ fontWeight: '700', color: colors.ink }}>{`${who(debtor)} nợ ${whom(creditor)}`}</Text>
            <Text style={{ fontWeight: '700', color: colors.ink }}>{Money.format(total(ls))}</Text>
          </View>
          {ls.map((l) => lineRow(l, false))}
        </View>
      );
    const amount = total(aOwes) - total(bOwes);
    body = (
      <>
        {group(a, b, aOwes)}
        {group(b, a, bOwes)}
        {aOwes.length > 0 && bOwes.length > 0 && (
          <Text style={{ color: colors.muted }}>
            {`Bù trừ: ${Money.format(total(aOwes))} − ${Money.format(total(bOwes))} = ${Money.format(amount)}`}
          </Text>
        )}
        <Text style={{ fontWeight: '800', color: colors.brand }}>
          {amount > 0
            ? `→ ${who(a)} chuyển ${whom(b)} ${Money.format(amount)}, xong cả ${ex.billCount} hoá đơn`
            : `→ Không ai cần chuyển tiền, xong cả ${ex.billCount} hoá đơn`}
        </Text>
      </>
    );
  } else {
    body = (
      <>
        <Text style={{ fontWeight: '700', color: colors.ink }}>{`Các khoản (${ex.billCount} hoá đơn)`}</Text>
        <View style={{ gap: 2 }}>{draft.lines.map((l) => lineRow(l, true))}</View>
        <Text style={{ fontWeight: '700', color: colors.ink }}>Sau khi bù trừ</Text>
        {draft.memberIds.map((id) => {
          const n = nets.get(id) ?? 0;
          return (
            <View key={id} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ color: colors.ink }}>{who(id)}</Text>
              <Text style={{ color: n < 0 ? colors.owe : n > 0 ? colors.brand : colors.muted }}>
                {n > 0 ? `được nhận ${Money.format(n)}` : n < 0 ? `phải trả ${Money.format(-n)}` : 'không nợ ai'}
              </Text>
            </View>
          );
        })}
        <Text style={{ fontWeight: '700', color: colors.ink }}>Cần chuyển</Text>
        {draft.transfers.length === 0 && <Text style={{ color: colors.brand, fontWeight: '700' }}>Không ai cần chuyển tiền.</Text>}
        {draft.transfers.map((t: Transfer) => (
          <Text key={`${t.from}>${t.to}`} style={{ color: colors.brand, fontWeight: '700' }}>
            {`→ ${who(t.from)} chuyển ${whom(t.to)} ${Money.format(t.amount)}`}
          </Text>
        ))}
        <Muted>{`Thay vì ${Settlements.pairwiseTransferCount(draft.lines)} lần chuyển nếu từng cặp tự trả nhau.`}</Muted>
      </>
    );
  }

  return (
    <>
      <Label>Bảng tất toán</Label>
      <Card style={{ gap: 10 }}>
        {body}
        <Button kind="outline" title="Gửi bảng tất toán (Zalo, Messenger…)" onPress={() => void Share.share({ message: ex.text })} />
      </Card>
    </>
  );
}

/** Một lần mình phải chuyển: QR VietQR của người nhận, số tiền và nội dung đã điền sẵn. */
export function PayCard({
  transfer,
  toName,
  target,
  memo,
  onRemind,
}: {
  transfer: Transfer;
  toName: string;
  target: PaymentTarget | null;
  memo: string;
  onRemind: () => void;
}) {
  const qr = useRef<QrHandle | null>(null);
  if (!target) {
    return (
      <Card style={{ backgroundColor: colors.warnBg, gap: 8 }}>
        <Text style={{ fontWeight: '700', color: colors.warnFg }}>
          {`Chuyển ${toName} ${Money.format(transfer.amount)} · ${toName} chưa khai QR nhận tiền`}
        </Text>
        <Button title={`Nhắc ${toName} khai QR`} onPress={onRemind} />
      </Card>
    );
  }
  const payload = VietQrCodec.encode(target, transfer.amount, memo);
  return (
    <Card style={{ alignItems: 'center', gap: 8 }}>
      <Text style={{ fontWeight: '700', color: colors.ink }}>{`Chuyển ${toName} ${Money.format(transfer.amount)}`}</Text>
      <QRCode value={payload} size={200} getRef={(c: unknown) => (qr.current = c as QrHandle)} />
      <Text style={{ fontWeight: '700', color: colors.ink }}>{BankDirectory.nameOf(target.bankBin)}</Text>
      <Text style={{ color: colors.ink }}>{target.maskedAccount()}</Text>
      <Muted>{target.accountName === '' ? '—' : target.accountName}</Muted>
      <Muted>{`Nội dung: ${memo}`}</Muted>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button
          kind="outline"
          title="Lưu QR"
          onPress={async () => {
            try {
              if (qr.current) await saveToGallery(qr.current, `chiabill-tattoan-${transfer.to}`);
              toast('Đã lưu vào thư viện ảnh. Mở app ngân hàng › Quét QR › chọn ảnh này.');
            } catch (e) {
              toast(e instanceof Error ? e.message : String(e));
            }
          }}
        />
        <Button
          kind="outline"
          title="Sao chép"
          onPress={async () => {
            await Clipboard.setStringAsync(
              `${BankDirectory.nameOf(target.bankBin)} · STK ${target.accountNo} · ${target.accountName}\nSố tiền: ${transfer.amount}\nNội dung: ${memo}`,
            );
            toast('Đã sao chép thông tin chuyển khoản.');
          }}
        />
      </View>
      <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center' }}>
        Trước khi bấm chuyển, đối chiếu tên người nhận mà app ngân hàng hiện ra.
      </Text>
    </Card>
  );
}

function dayMonth(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}`;
}
