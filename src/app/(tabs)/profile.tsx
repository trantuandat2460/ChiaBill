import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, Modal, Platform, Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { BankDirectory, PhoneNumber, VietQrCodec } from "@/domain";
import { messageForAuthError } from "@/data/AuthRepository";
import { useAction, useApp, useLedger } from "@/state/AppContext";
import { canPost, ensurePermission } from "@/state/notifications";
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
} from "@/ui/components";
import { ago, fullDate } from "@/util/format";
import { colors } from "@/ui/theme";

export default function Profile() {
  const app = useLedger();
  const { auth, showRecoveryCode } = useApp();
  const run = useAction();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const [notifOk, setNotifOk] = useState(true);
  // Mã khôi phục: undefined = đang kiểm tra, null = chưa có, "error" = không kiểm tra được, số = ngày tạo.
  const [recovery, setRecovery] = useState<number | null | undefined | "error">(
    undefined,
  );
  const [askPw, setAskPw] = useState(false);
  const [curPw, setCurPw] = useState("");
  const [pwError, setPwError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const myPhone = app ? (app.snapshot.user(app.userId)?.phone ?? null) : null;

  useEffect(() => {
    if (!myPhone) return;
    let live = true;
    auth
      .recoveryCreatedAt(myPhone)
      .then((t) => live && setRecovery(t))
      .catch(() => live && setRecovery("error"));
    return () => {
      live = false;
    };
  }, [auth, myPhone]);

  async function createCode() {
    setCreating(true);
    setPwError(null);
    try {
      const code = await auth.createRecoveryCode(curPw);
      setAskPw(false);
      setCurPw("");
      setRecovery(Date.now());
      // iOS không mở được Modal mới khi Modal này còn đang đóng: chờ hiệu ứng đóng xong.
      setTimeout(() => showRecoveryCode(code), Platform.OS === "ios" ? 450 : 0);
    } catch (e) {
      setPwError(messageForAuthError(e));
    } finally {
      setCreating(false);
    }
  }

  useEffect(() => {
    ensurePermission()
      .then(setNotifOk)
      .catch(() => setNotifOk(false));
  }, []);

  if (!app) return <Loading />;
  const { snapshot: s, userId: me, repo } = app;
  const u = s.user(me);
  if (!u) return <Loading />;
  const t = s.paymentTarget(me);

  const inbox: RowData[] = s
    .inboxOf(me)
    .slice(0, 20)
    .map((e) => ({
      key: e.id,
      title: ago(e.createdAt),
      subtitle: e.message,
      multiline: true,
      onPress:
        e.settlementId && s.settlement(e.settlementId)
          ? () => router.push({ pathname: "/settlement/[id]", params: { id: e.settlementId as string } })
          : e.debtKey && s.ledger().debt(e.debtKey)
          ? () =>
              router.push({
                pathname: "/debt/[key]",
                params: { key: e.debtKey as string },
              })
          : !e.billId && !e.debtKey && e.fromId !== me && s.user(e.fromId)
            ? () =>
                // Tin gộp nợ hoặc nhắc chung: mở màn gộp nợ với người gửi.
                router.push({ pathname: "/person/[id]", params: { id: e.fromId } })
            : undefined,
    }));

  return (
    <Screen>
      <Card style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Avatar name={u.name} colorIndex={u.colorIndex} size={52} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 18, fontWeight: "700" }}>{u.name}</Text>
          <Muted>
            {u.phone ? PhoneNumber.format(u.phone) : "Chưa có số điện thoại"}
          </Muted>
        </View>
        <Button
          kind="outline"
          title="Sửa tên"
          onPress={() => {
            setName(u.name);
            setRenaming(true);
          }}
        />
      </Card>

      {!notifOk && (
        <Card style={{ backgroundColor: colors.warnBg }}>
          <Text style={{ color: colors.warnFg }}>
            Thông báo đang tắt. Tin vẫn vào hộp thư bên dưới.
          </Text>
          <Button
            kind="text"
            title="Mở cài đặt"
            onPress={() => Linking.openSettings()}
          />
        </Card>
      )}

      <Label>QR nhận tiền</Label>
      {t ? (
        <Card style={{ alignItems: "center", gap: 8 }}>
          <QRCode value={VietQrCodec.encode(t, 0, "")} size={200} />
          <Text style={{ fontWeight: "700" }}>
            {BankDirectory.nameOf(t.bankBin)}
          </Text>
          <Text>{t.maskedAccount()}</Text>
          <Muted>
            {t.accountName === ""
              ? "QR tĩnh, không kèm số tiền"
              : t.accountName}
          </Muted>
        </Card>
      ) : (
        <Card>
          <Muted>
            Bạn chưa khai QR nhận tiền. Người nợ cần QR này để chuyển khoản cho
            bạn.
          </Muted>
        </Card>
      )}
      <Button
        title={t ? "Đổi QR nhận tiền" : "Khai QR nhận tiền"}
        onPress={() => router.push("/qr-setup")}
      />

      <Label>Mã khôi phục</Label>
      {recovery === undefined ? (
        <Muted>Đang kiểm tra mã khôi phục…</Muted>
      ) : recovery === "error" ? (
        <Muted>Không kiểm tra được mã khôi phục. Kiểm tra mạng rồi mở lại tab.</Muted>
      ) : recovery === null ? (
        <Card style={{ backgroundColor: colors.warnBg, gap: 8 }}>
          <Text style={{ color: colors.warnFg }}>
            Bạn chưa có mã khôi phục. Nếu quên mật khẩu, bạn sẽ không tự lấy lại
            được tài khoản.
          </Text>
          <Button title="Tạo mã khôi phục" onPress={() => setAskPw(true)} />
        </Card>
      ) : (
        <Card style={{ gap: 4 }}>
          <Text>
            Đã tạo ngày {fullDate(recovery)}. Dùng cùng số điện thoại khi quên
            mật khẩu.
          </Text>
          <Button
            kind="text"
            title="Tạo mã mới (mã cũ hết hiệu lực)"
            onPress={() => setAskPw(true)}
            style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
          />
        </Card>
      )}

      <Label>Hộp thư</Label>
      <Rows rows={inbox} empty="Chưa có thông báo." />

      <Button
        kind="outline"
        title="Đăng xuất"
        onPress={() => auth.logout()}
        style={{ marginTop: 16 }}
      />

      <Modal
        transparent
        animationType="fade"
        visible={renaming}
        onRequestClose={() => setRenaming(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "#0008",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <Card style={{ gap: 12 }}>
            <Text style={{ fontSize: 17, fontWeight: "700" }}>Sửa tên</Text>
            <Field value={name} onChangeText={setName} autoCapitalize="words" />
            <View
              style={{
                flexDirection: "row",
                gap: 12,
                justifyContent: "flex-end",
              }}
            >
              <Button
                kind="text"
                title="Huỷ"
                onPress={() => setRenaming(false)}
              />
              <Button
                title="Lưu"
                onPress={async () => {
                  const ok = await run(() => repo.renameUser(me, name));
                  if (ok) setRenaming(false);
                }}
              />
            </View>
          </Card>
        </View>
      </Modal>
      <Modal
        transparent
        animationType="fade"
        visible={askPw}
        onRequestClose={() => setAskPw(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "#0008",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <Card style={{ gap: 12 }}>
            <Text style={{ fontSize: 17, fontWeight: "700" }}>
              Tạo mã khôi phục
            </Text>
            <Muted>
              Nhập mật khẩu hiện tại để xác nhận. Mã cũ (nếu có) sẽ hết hiệu lực.
            </Muted>
            <Field
              label="Mật khẩu hiện tại"
              value={curPw}
              onChangeText={setCurPw}
              secureTextEntry
              error={pwError}
            />
            <View
              style={{
                flexDirection: "row",
                gap: 12,
                justifyContent: "flex-end",
              }}
            >
              <Button
                kind="text"
                title="Huỷ"
                onPress={() => {
                  setAskPw(false);
                  setCurPw("");
                  setPwError(null);
                }}
              />
              <Button
                title={creating ? "Đang tạo…" : "Tạo mã"}
                onPress={createCode}
                disabled={creating || curPw.length === 0}
              />
            </View>
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}
