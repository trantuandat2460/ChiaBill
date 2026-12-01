import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { UserRecord } from '@/data/records';
import { PhoneNumber } from '@/domain';
import { useAction, useLedger } from '@/state/AppContext';
import {
  Avatar,
  Button,
  Card,
  Field,
  Label,
  Loading,
  Muted,
  type RowData,
  Rows,
  Screen,
  choose,
  confirm,
  toast,
} from '@/ui/components';

/**
 * Tab Bạn bè: danh bạ riêng để lần sau thêm hoá đơn chỉ cần chạm chọn, không phải tìm lại số điện thoại.
 * Thêm bạn bằng đúng số điện thoại (không liệt kê người dùng), hoặc từ gợi ý là người đã từng chung hoá đơn.
 * Một chiều: người được thêm không cần đồng ý và không thấy mình trong danh sách của họ.
 */
export default function Friends() {
  const app = useLedger();
  const run = useAction();
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [found, setFound] = useState<UserRecord | null>(null);
  const [searching, setSearching] = useState(false);
  if (!app) return <Loading />;
  const { snapshot: s, userId: me, repo } = app;
  const friends = s.friends();
  const suggestions = s.friendSuggestions(me).slice(0, 8);

  async function find() {
    setPhoneError(null);
    setFound(null);
    setSearching(true);
    try {
      const u = await repo.findUserByPhone(phone);
      if (!u) setPhoneError('Chưa có tài khoản nào dùng số này. Rủ bạn cài ChiaBill rồi tìm lại nhé.');
      else if (u.id === me) setPhoneError('Đây là số của bạn.');
      else setFound(u);
    } catch (e) {
      setPhoneError(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false);
    }
  }

  async function add(ids: string[], label: string) {
    const ok = await run(async () => {
      const n = await repo.addFriends(me, ids);
      toast(n > 0 ? `Đã thêm ${label} vào bạn bè.` : `${label} đã có trong bạn bè.`);
    });
    if (ok) {
      setFound(null);
      setPhone('');
    }
  }

  function openFriend(u: UserRecord) {
    choose(u.name, [`Thêm hoá đơn với ${u.name}`, 'Bỏ khỏi bạn bè'], (i) => {
      if (i === 0) {
        router.push({ pathname: '/bill/edit', params: { with: u.id } });
        return;
      }
      confirm(
        `Bỏ ${u.name} khỏi bạn bè?`,
        'Hoá đơn và các khoản nợ chung không đổi. Có thể thêm lại bằng số điện thoại.',
        'Bỏ bạn',
        () => void run(() => repo.removeFriend(me, u.id)),
      );
    });
  }

  const rows: RowData[] = friends.map((u) => {
    const shared = s.sharedBillCount(me, u.id);
    return {
      key: u.id,
      avatarName: u.name,
      colorIndex: u.colorIndex,
      title: u.name,
      subtitle: PhoneNumber.format(u.phone) + (shared > 0 ? ` · chung ${shared} hoá đơn` : ''),
      onPress: () => openFriend(u),
    };
  });

  return (
    <Screen>
      <Muted>Lưu những người hay đi cùng. Lần sau thêm hoá đơn chỉ cần chạm chọn, không phải tìm lại số.</Muted>

      <Field
        label="Thêm bạn bằng số điện thoại"
        placeholder="vd 0904 444 444"
        value={phone}
        onChangeText={(t) => {
          setPhone(t);
          setPhoneError(null);
        }}
        keyboardType="phone-pad"
        error={phoneError}
        onSubmitEditing={find}
        returnKeyType="search"
      />
      <Button kind="outline" title={searching ? 'Đang tìm…' : 'Tìm'} onPress={find} disabled={searching || phone.trim() === ''} />
      {found && (
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar name={found.name} colorIndex={found.colorIndex} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '600' }}>{found.name}</Text>
            <Muted>{PhoneNumber.masked(found.phone)}</Muted>
          </View>
          <Button
            title={s.isFriend(found.id) ? 'Đã là bạn' : 'Thêm bạn'}
            disabled={s.isFriend(found.id)}
            onPress={() => add([found.id], found.name)}
          />
        </Card>
      )}

      {suggestions.length > 0 && (
        <>
          <Label>Gợi ý từ các hoá đơn của bạn</Label>
          {suggestions.map(({ user: u, sharedBills }) => (
            <Card key={u.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Avatar name={u.name} colorIndex={u.colorIndex} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '600' }}>{u.name}</Text>
                <Muted>{`Từng chung ${sharedBills} hoá đơn`}</Muted>
              </View>
              <Button kind="outline" title="Thêm" onPress={() => add([u.id], u.name)} />
            </Card>
          ))}
          {suggestions.length > 1 && (
            <Button
              kind="text"
              title={`Thêm cả ${suggestions.length} người`}
              onPress={() => add(suggestions.map((x) => x.user.id), `${suggestions.length} người`)}
              style={{ alignSelf: 'flex-start', paddingHorizontal: 0 }}
            />
          )}
        </>
      )}

      <Label>{`Bạn bè (${friends.length})`}</Label>
      <Rows
        rows={rows}
        empty="Chưa có bạn nào. Thêm bằng số điện thoại ở trên, hoặc chạm “Thêm” ở phần gợi ý."
      />
      <Button title="Thêm hoá đơn" onPress={() => router.push('/bill/edit')} style={{ marginTop: 8 }} />
    </Screen>
  );
}
