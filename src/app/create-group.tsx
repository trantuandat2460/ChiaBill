import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { PhoneNumber } from '@/domain';
import type { UserRecord } from '@/data/records';
import { useAction, useLedger } from '@/state/AppContext';
import { Avatar, Button, Card, Chip, ChipRow, Field, Label, Loading, Muted, Screen, toast } from '@/ui/components';

/**
 * Tạo nhóm (một sự kiện chi tiêu chung, vd "Đà Lạt cuối tuần").
 * Thành viên có tài khoản: chạm chọn từ danh sách bạn bè, hoặc tìm đúng số điện thoại (không liệt kê mọi người
 * dùng); người tìm mới được lưu vào bạn bè để lần sau khỏi tìm lại. Thành viên khách chỉ cần tên.
 */
export default function CreateGroup() {
  const app = useLedger();
  const run = useAction();
  const params = useLocalSearchParams<{ with?: string }>();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [found, setFound] = useState<UserRecord | null>(null);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [saveNew, setSaveNew] = useState(true);
  const [guestName, setGuestName] = useState('');
  const [guests, setGuests] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Mở từ tab Bạn bè ("Tạo nhóm với …"): chọn sẵn người đó.
  const preselected = useRef(false);
  useEffect(() => {
    if (preselected.current || !app || !params.with) return;
    const u = app.snapshot.user(params.with);
    if (u && !u.guest && u.id !== app.userId) setMembers([{ id: u.id, name: u.name }]);
    preselected.current = true;
  }, [app, params.with]);

  if (!app) return <Loading />;
  const { snapshot: s, userId: me, repo } = app;
  const friends = s.friends();
  const isMember = (id: string) => members.some((m) => m.id === id);
  const toggle = (u: { id: string; name: string }) =>
    setMembers(isMember(u.id) ? members.filter((m) => m.id !== u.id) : [...members, { id: u.id, name: u.name }]);
  const newPeople = members.filter((m) => !s.isFriend(m.id));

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
    if (!found || isMember(found.id)) return;
    setMembers([...members, { id: found.id, name: found.name }]);
    setFound(null);
    setPhone('');
  }

  function addGuest() {
    const n = guestName.trim();
    if (!n) return;
    setGuests([...guests, n]);
    setGuestName('');
  }

  async function save() {
    const n = name.trim();
    if (!n) return setNameError('Cần đặt tên nhóm');
    setNameError(null);
    if (members.length === 0 && guests.length === 0) return toast('Nhóm cần ít nhất một người nữa ngoài bạn.');
    setBusy(true);
    let id: string | null = null;
    const ok = await run(async () => {
      id = await repo.createGroup(n, me, members.map((m) => m.id), guests);
    });
    if (ok && saveNew && newPeople.length > 0) {
      // Nhóm đã tạo xong; lưu bạn bè hỏng thì chỉ bỏ qua, không làm hỏng việc tạo nhóm.
      const added = await repo.addFriends(me, newPeople.map((m) => m.id)).catch(() => 0);
      if (added > 0) toast(`Đã lưu ${added} người vào bạn bè.`);
    }
    setBusy(false);
    if (ok && id) router.replace({ pathname: '/group/[id]', params: { id } });
  }

  return (
    <Screen>
      <Field
        label="Tên nhóm (sự kiện)"
        placeholder="vd Đà Lạt cuối tuần"
        value={name}
        onChangeText={setName}
        error={nameError}
      />

      <Label>{`Thành viên (${1 + members.length + guests.length})`}</Label>
      <ChipRow>
        <Chip text={`${s.name(me)} (bạn)`} />
        {members.map((m) => (
          <Chip key={m.id} text={m.name} onClose={() => setMembers(members.filter((x) => x.id !== m.id))} />
        ))}
        {guests.map((g, i) => (
          <Chip key={'g' + i} text={`${g} (khách)`} onClose={() => setGuests(guests.filter((_, j) => j !== i))} />
        ))}
      </ChipRow>

      <Label>Chọn từ bạn bè</Label>
      {friends.length > 0 ? (
        <ChipRow>
          {friends.map((f) => (
            <Chip key={f.id} text={f.name} selected={isMember(f.id)} onPress={() => toggle(f)} />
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
          <Button title={isMember(found.id) ? 'Đã thêm' : 'Thêm'} disabled={isMember(found.id)} onPress={addFound} />
        </Card>
      )}
      {newPeople.length > 0 && (
        <ChipRow>
          <Chip
            text={`${saveNew ? '✓ ' : ''}Lưu ${newPeople.length} người mới vào bạn bè`}
            selected={saveNew}
            onPress={() => setSaveNew(!saveNew)}
          />
        </ChipRow>
      )}

      <Label>Thành viên khách (chưa có tài khoản)</Label>
      <Field placeholder="Tên khách" value={guestName} onChangeText={setGuestName} onSubmitEditing={addGuest} />
      <Button kind="outline" title="Thêm khách" onPress={addGuest} disabled={guestName.trim() === ''} />

      <Button title={busy ? 'Đang tạo…' : 'Tạo nhóm'} onPress={save} disabled={busy} style={{ marginTop: 12 }} />
    </Screen>
  );
}
