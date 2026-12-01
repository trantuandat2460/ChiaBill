import DateTimePicker from '@react-native-community/datetimepicker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { CATEGORIES, Money, PhoneNumber, SplitEngine, categoryLabel } from '@/domain';
import type { UserRecord } from '@/data/records';
import { useAction, useApp, useLedger } from '@/state/AppContext';
import {
  Avatar, Button, Card, Chip, ChipRow, Field, Label, Loading, Muted, Screen, toast,
} from '@/ui/components';
import { colors } from '@/ui/theme';
import {
  type BillDraft, NEW_GUEST_PREFIX, addPerson, applyReceipt, createDraft, draftFrom, isNewGuest, removePerson,
  resolveGuests, toSpec, toggleParticipant,
} from '@/ui/bill/billDraft';
import { ReceiptScanCard, receiptSummary } from '@/ui/bill/ReceiptScanCard';
import { fullDate } from '@/util/format';

const MAX_AMOUNT = 999_999_999;

/** Ô tiền: chỉ nhận số, tự chèn dấu chấm hàng nghìn. */
function MoneyField({ value, onChange, ...rest }: { value: number; onChange: (v: number) => void; placeholder?: string; label?: string }) {
  return (
    <Field
      {...rest}
      keyboardType="number-pad"
      value={value > 0 ? Money.dots(value) : ''}
      onChangeText={(t) => onChange(Money.parseDigits(t, MAX_AMOUNT))}
    />
  );
}

/**
 * Thêm / sửa hoá đơn: đặt tên, nhập tổng tiền, thêm người (chạm chọn từ bạn bè, tìm đúng số điện thoại, hoặc
 * khách chỉ cần tên), chọn ai trả và ai cùng chia. Bảng xem trước tính lại bằng SplitEngine sau mỗi thao tác.
 * Người tìm mới bằng số điện thoại được lưu vào bạn bè (có thể bỏ chọn) để lần sau khỏi tìm lại.
 */
export default function BillEdit() {
  const { billId, with: withId } = useLocalSearchParams<{ billId?: string; with?: string }>();
  const app = useLedger();
  const { receipts } = useApp();
  const run = useAction();
  const [draft, setDraft] = useState<BillDraft | null>(null);
  const [pickDate, setPickDate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  // Tên của người chưa có trong snapshot: người vừa tìm bằng số, khách chưa lưu.
  const [names, setNames] = useState<Record<string, string>>({});
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [found, setFound] = useState<UserRecord | null>(null);
  const [guestName, setGuestName] = useState('');
  const [saveNew, setSaveNew] = useState(true);
  const guestSeq = useRef(0);
  // Bản nháp mới nhất cho lúc đọc ảnh xong: người dùng có thể đã gõ thêm trong lúc chờ.
  const latest = useRef(draft);
  latest.current = draft;

  useEffect(() => {
    if (!app || draft || blocked) return;
    const { snapshot: s, userId: me } = app;
    if (billId) {
      const bill = s.ledger().bill(billId);
      const rec = s.billRecord(billId);
      if (!bill || !rec) return void router.back();
      if (me !== rec.createdBy && me !== rec.payerId) {
        setBlocked('Chỉ người tạo hoặc người trả được sửa hoá đơn này.');
        return;
      }
      setDraft(draftFrom(bill));
    } else {
      // Mở từ tab Bạn bè ("Thêm hoá đơn với …"): chọn sẵn người đó.
      const u = withId ? s.user(withId) : undefined;
      setDraft(createDraft(me, u && !u.guest && u.id !== me ? [u.id] : []));
    }
  }, [app, draft, billId, withId, blocked]);

  useEffect(() => {
    if (blocked) {
      toast(blocked);
      router.back();
    }
  }, [blocked]);

  if (!app || !draft) return <Loading />;
  const { snapshot: s, userId: me, repo } = app;
  const set = (next: BillDraft) => setDraft(next);
  const patch = (p: Partial<BillDraft>) => setDraft({ ...draft, ...p });
  const nameOf = (id: string) => names[id] ?? s.name(id);
  const label = (id: string) =>
    nameOf(id) + (id === me ? ' (bạn)' : isNewGuest(id) || s.user(id)?.guest ? ' (khách)' : '');
  const inBill = (id: string) => draft.people.includes(id);

  const friends = s.friends();
  const newAccounts = draft.people.filter((id) => id !== me && !isNewGuest(id) && !s.user(id)?.guest && !s.isFriend(id));

  const spec = toSpec(draft);
  const result = SplitEngine.split(spec, draft.participants);
  const invalid = SplitEngine.check(spec, draft.participants);
  const canSave = invalid == null && result.isSavable();

  let previewCheck: { text: string; ok: boolean };
  if (invalid != null) previewCheck = { text: invalid, ok: false };
  else if (result.total <= 0) previewCheck = { text: 'Nhập số tiền để xem phần từng người', ok: false };
  else previewCheck = { text: `✓ Tổng các phần ${Money.format(result.sumOfShares())} khớp tổng hoá đơn`, ok: true };

  async function find() {
    setPhoneError(null);
    setFound(null);
    try {
      const u = await repo.findUserByPhone(phone);
      if (!u) return setPhoneError('Chưa có tài khoản nào dùng số này. Có thể thêm người đó làm khách ở dưới.');
      if (u.id === me) return setPhoneError('Đây là số của bạn.');
      setFound(u);
    } catch (e) {
      setPhoneError(e instanceof Error ? e.message : String(e));
    }
  }

  function addFound() {
    if (!found) return;
    setNames({ ...names, [found.id]: found.name });
    set(addPerson(draft as BillDraft, found.id));
    setFound(null);
    setPhone('');
  }

  function addGuest() {
    const n = guestName.trim();
    if (!n) return;
    const id = NEW_GUEST_PREFIX + ++guestSeq.current;
    setNames({ ...names, [id]: n });
    set(addPerson(draft as BillDraft, id));
    setGuestName('');
  }

  function toggleFriend(id: string) {
    const d = draft as BillDraft;
    set(inBill(id) ? removePerson(d, id, me) : addPerson(d, id));
  }

  async function save() {
    let d = draft as BillDraft;
    setBusy(true);
    let id: string | null = null;
    const ok = await run(async () => {
      // Khách mới chỉ được tạo lúc lưu, để huỷ form không để lại khách mồ côi.
      const created = new Map<string, string>();
      for (const g of d.people.filter(isNewGuest)) created.set(g, await repo.createGuest(names[g] ?? 'Khách', me));
      if (created.size > 0) {
        d = resolveGuests(d, created);
        setDraft(d); // lưu hỏng thì bấm lại không tạo khách lần hai
        const renamed = { ...names };
        for (const [tmp, real] of created) renamed[real] = names[tmp] ?? 'Khách';
        setNames(renamed);
      }
      id = await repo.saveBill({ id: d.id, title: d.title, spec: toSpec(d), category: d.category, date: d.date }, me);
    });
    if (ok && saveNew && newAccounts.length > 0) {
      // Hoá đơn đã lưu xong; lưu bạn bè hỏng thì chỉ bỏ qua, không làm hỏng việc lưu hoá đơn.
      const added = await repo.addFriends(me, newAccounts).catch(() => 0);
      if (added > 0) toast(`Đã lưu ${added} người vào bạn bè.`);
    }
    setBusy(false);
    if (!ok || !id) return;
    toast(d.id == null ? 'Đã lưu và báo cho những người cần trả.' : 'Đã cập nhật hoá đơn.');
    if (d.id == null) router.replace({ pathname: '/bill/[id]', params: { id } });
    else router.back();
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: draft.id == null ? 'Thêm hoá đơn' : 'Sửa hoá đơn' }} />
      {draft.id == null && (
        <ReceiptScanCard
          reader={receipts}
          onScanned={(scan) => {
            const cur = latest.current ?? draft;
            const { draft: next, filled } = applyReceipt(cur, scan);
            setDraft(next);
            return receiptSummary(scan, filled);
          }}
        />
      )}
      <Field label="Tên hoá đơn (sự kiện)" placeholder="vd Lẩu gà lá é" value={draft.title} onChangeText={(title) => patch({ title })} />

      <MoneyField label="Tổng tiền (VND)" placeholder="0" value={draft.subtotal} onChange={(subtotal) => patch({ subtotal })} />

      <Label>{`Người trong hoá đơn (${draft.people.length})`}</Label>
      <ChipRow>
        {draft.people.map((id) =>
          id === me ? (
            <Chip key={id} text={label(id)} />
          ) : (
            <Chip key={id} text={label(id)} onClose={() => set(removePerson(draft, id, me))} />
          ),
        )}
      </ChipRow>

      <Label>Chọn từ bạn bè</Label>
      {friends.length > 0 ? (
        <ChipRow>
          {friends.map((f) => (
            <Chip key={f.id} text={f.name} selected={inBill(f.id)} onPress={() => toggleFriend(f.id)} />
          ))}
        </ChipRow>
      ) : (
        <Muted>Chưa có bạn bè. Người bạn tìm bằng số điện thoại dưới đây sẽ được lưu vào bạn bè cho lần sau.</Muted>
      )}

      <Label>Hoặc tìm số mới</Label>
      <Field
        placeholder="vd 0904 444 444"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        error={phoneError}
        onSubmitEditing={find}
        returnKeyType="search"
        accessibilityLabel="Tìm bằng số điện thoại"
      />
      <Button kind="outline" title="Tìm" onPress={find} disabled={phone.trim() === ''} />
      {found && (
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar name={found.name} colorIndex={found.colorIndex} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '600' }}>{found.name}</Text>
            <Muted>{PhoneNumber.masked(found.phone) + (s.isFriend(found.id) ? ' · đã là bạn' : '')}</Muted>
          </View>
          <Button title={inBill(found.id) ? 'Đã thêm' : 'Thêm'} disabled={inBill(found.id)} onPress={addFound} />
        </Card>
      )}
      {newAccounts.length > 0 && (
        <ChipRow>
          <Chip
            text={`${saveNew ? '✓ ' : ''}Lưu ${newAccounts.length} người mới vào bạn bè`}
            selected={saveNew}
            onPress={() => setSaveNew(!saveNew)}
          />
        </ChipRow>
      )}

      <Label>Người chưa có tài khoản (khách)</Label>
      <Field placeholder="Tên khách" value={guestName} onChangeText={setGuestName} onSubmitEditing={addGuest} />
      <Button kind="outline" title="Thêm khách" onPress={addGuest} disabled={guestName.trim() === ''} />

      <Label>Ai trả</Label>
      <ChipRow>
        {draft.people.map((id) => (
          <Chip key={id} text={label(id)} selected={draft.payerId === id} onPress={() => patch({ payerId: id })} />
        ))}
      </ChipRow>

      <Label>Chia đều cho</Label>
      <ChipRow>
        {draft.people.map((id) => (
          <Chip key={id} text={label(id)} selected={draft.participants.includes(id)} onPress={() => set(toggleParticipant(draft, id))} />
        ))}
      </ChipRow>
      {!draft.participants.includes(draft.payerId) && (
        <Muted>{`${nameOf(draft.payerId)} trả hộ, không chia phần.`}</Muted>
      )}

      <Label>Danh mục</Label>
      <ChipRow>
        {CATEGORIES.map((c) => (
          <Chip key={c} text={categoryLabel(c)} selected={draft.category === c} onPress={() => patch({ category: c })} />
        ))}
      </ChipRow>

      <Label>Ngày chi</Label>
      <Pressable onPress={() => setPickDate(true)}>
        <Card><Text>Ngày {fullDate(draft.date)}</Text></Card>
      </Pressable>
      {pickDate && Platform.OS !== 'ios' && (
        <DateTimePicker
          value={new Date(draft.date)}
          mode="date"
          maximumDate={new Date()}
          onChange={(e, picked) => {
            setPickDate(false);
            if (e.type === 'set' && picked) patch({ date: Math.min(picked.getTime(), Date.now()) });
          }}
        />
      )}
      {pickDate && Platform.OS === 'ios' && (
        // iOS: lịch hiện ngay trong form (kiểu inline), chọn xong bấm "Xong" để gập lại.
        <Card style={{ gap: 4 }}>
          <DateTimePicker
            value={new Date(draft.date)}
            mode="date"
            display="inline"
            locale="vi-VN"
            accentColor={colors.brand}
            maximumDate={new Date()}
            onChange={(_e, picked) => {
              if (picked) patch({ date: Math.min(picked.getTime(), Date.now()) });
            }}
          />
          <Button kind="text" title="Xong" onPress={() => setPickDate(false)} style={{ alignSelf: 'flex-end' }} />
        </Card>
      )}

      <Card style={{ backgroundColor: colors.ink, gap: 6 }}>
        <Text style={{ color: colors.onDarkMuted, fontSize: 12 }}>Xem trước</Text>
        <Text style={{ color: '#fff', fontSize: 24, fontWeight: '800' }}>{Money.format(result.total)}</Text>
        {result.lines.map((l) => (
          <View key={l.memberId} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: '#fff' }}>{label(l.memberId)}{l.memberId === draft.payerId ? ' · người trả' : ''}</Text>
            <Text style={{ color: '#fff' }}>{Money.format(l.amount)}</Text>
          </View>
        ))}
        <Text style={{ color: previewCheck.ok ? colors.brandOnDark : colors.oweOnDark }}>{previewCheck.text}</Text>
      </Card>

      <Button title={busy ? 'Đang lưu…' : 'Lưu hoá đơn'} onPress={save} disabled={!canSave || busy} />
    </Screen>
  );
}
