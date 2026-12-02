import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { type Draft, Settlements } from '@/domain';
import { useAction, useLedger } from '@/state/AppContext';
import { Button, Card, Loading, Muted, Screen, confirm, toast } from '@/ui/components';
import { SettlementTable } from '@/ui/settlement/SettlementTable';
import { colors } from '@/ui/theme';

/**
 * Xem trước tất toán chung: gộp các khoản của mình với các khoản giữa những người mình có nợ qua lại
 * (kể cả khi mình không chung hoá đơn với họ), tính số lần chuyển ít nhất. Bấm "Lập" để gửi cho mọi người.
 */
export default function NewSettlement() {
  const app = useLedger();
  const run = useAction();
  const [plan, setPlan] = useState<{ draft: Draft; names: Record<string, string> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const me = app?.userId;
  const repo = app?.repo;

  useEffect(() => {
    if (!me || !repo) return;
    let live = true;
    repo
      .circleDraft(me)
      .then((p) => live && setPlan(p))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [me, repo]);

  if (!app) return <Loading />;
  if (error) {
    return (
      <Screen>
        <Muted>{error}</Muted>
      </Screen>
    );
  }
  if (!plan) return <Loading />;
  const { draft, names } = plan;
  const name = (id: string) => names[id] ?? app.snapshot.name(id);

  if (draft.memberIds.length < 3) {
    return (
      <Screen>
        <Card>
          <Text style={{ color: colors.ink }}>
            Các khoản của bạn hiện chỉ liên quan tới từng người một, chưa có ai để tất toán chung. Mở từng người ở tab Khoản nợ để tất toán hai người.
          </Text>
        </Card>
        <Muted>
          App chỉ thấy khoản giữa hai người khác khi họ đã mở app sau khi có khoản đó. Nếu thiếu ai, nhờ họ mở app rồi thử lại.
        </Muted>
      </Screen>
    );
  }

  const worth = Settlements.worthIt(draft);
  return (
    <Screen>
      <Card style={{ gap: 6 }}>
        <Text style={{ fontSize: 17, fontWeight: '800', color: colors.ink }}>
          {`Tất toán chung với ${draft.memberIds.filter((x) => x !== app.userId).map(name).join(', ')}`}
        </Text>
        <Text style={{ fontSize: 16, color: colors.ink }}>
          {Settlements.partSentence(draft, app.userId, name).replace(/^bạn/, 'Bạn')}.
        </Text>
        <Muted>
          {worth
            ? `Cả nhóm chỉ cần ${draft.transfers.length} lần chuyển thay vì ${Settlements.pairwiseTransferCount(draft.lines)}.`
            : 'Gộp chung không giúp giảm số lần chuyển, nhưng vẫn xong mọi khoản trong một lần.'}
        </Muted>
      </Card>

      <SettlementTable draft={draft} me={app.userId} name={name} canOpen={(k) => app.snapshot.ledger().debt(k) != null} />

      <Muted>
        Mỗi người trong bảng nhận một thông báo và bấm một lần: người chuyển "Tôi đã chuyển", người nhận "Đã nhận đủ", người không chuyển
        không nhận "Đồng ý". Khi đủ mọi người, các khoản trong bảng xong hết. Mọi người trong lần này đều thấy bảng, kể cả khoản giữa hai
        người khác.
      </Muted>
      <Button
        title="Lập tất toán chung"
        disabled={busy}
        onPress={() =>
          confirm('Lập tất toán chung?', `Gửi bảng này cho ${draft.memberIds.length - 1} người để xác nhận.`, 'Lập', async () => {
            setBusy(true);
            await run(async () => {
              const id = await app.repo.startSettlement(app.userId, null);
              toast('Đã gửi cho mọi người.');
              router.replace({ pathname: '/settlement/[id]', params: { id } });
            });
            setBusy(false);
          })
        }
      />
    </Screen>
  );
}
