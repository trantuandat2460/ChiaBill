import { arrayUnion, collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { BillSpec, PaymentTarget } from '@/domain';
import { Device, errorOf } from './harness';

const devices: Device[] = [];
async function newUser(name: string): Promise<Device> {
  const d = new Device();
  devices.push(d);
  return d.signUp(name);
}
afterAll(() => Promise.all(devices.map((d) => d.close())));

const equal = (payer: string, subtotal: number, participants: string[]) =>
  new BillSpec({ payerId: payer, subtotal, participants });

/** Đạt, Minh, Lan (tài khoản) và khách Hùng do Đạt tạo. Chưa có hoá đơn nào. */
async function dalat() {
  const dat = await newUser('Đạt');
  const minh = await newUser('Minh');
  const lan = await newUser('Lan');
  const hung = await dat.ledger.createGuest('Hùng', dat.id);
  const people = [dat.id, minh.id, lan.id, hung];
  return { dat, minh, lan, hung, people };
}

/** Ghi một hoá đơn mới và chờ mọi tài khoản trong đó thấy nó. */
async function newBill(
  by: Device,
  title: string,
  spec: BillSpec,
  waitFor: readonly Device[] = [],
): Promise<string> {
  const id = await by.ledger.saveBill({ id: null, title, spec, category: 'AN_UONG', date: 0 }, by.id);
  await Promise.all([by, ...waitFor].map((d) => d.until((x) => x.ledger().bill(id) != null, 'hoá đơn của ' + d.user.name)));
  return id;
}

describe('tài khoản và tìm kiếm', () => {
  it('tìm đúng số điện thoại, không tìm gần đúng, không thấy khách', async () => {
    const a = await newUser('Đạt');
    const b = await newUser('Tuấn');
    const spaced = b.user.phone.replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3');
    const found = await a.ledger.findUserByPhone(spaced);
    expect(found?.id).toBe(b.id);
    expect(found?.name).toBe('Tuấn');

    expect(await a.ledger.findUserByPhone('0900000000')).toBeNull();
    expect((await errorOf(a.ledger.findUserByPhone('123')))?.message).toBe(
      'Số điện thoại không hợp lệ. Nhập đủ 10 số, vd 0904 444 444.',
    );
    // users không cho liệt kê
    expect((await errorOf(getDocs(collection(a.db, 'users'))))?.code).toBe('permission-denied');
  });

  it('nối lại mạng (reconnect) không làm chết listener: vẫn nhận thay đổi từ máy khác', async () => {
    const a = await newUser('Đạt');
    const b = await newUser('Tuấn');
    await a.ledger.reconnect();
    await a.ledger.reconnect();
    const billId = await b.ledger.saveBill(
      { id: null, title: 'Sau khi nối lại', spec: equal(b.id, 20_000, [a.id, b.id]), category: 'KHAC', date: 0 },
      b.id,
    );
    const s = await a.until((x) => x.ledger().bill(billId) != null, 'Đạt thấy hoá đơn mới');
    expect(s.peopleOf(billId)).toEqual([b.id, a.id]);
  });

  it('đổi tên và khai QR nhận tiền', async () => {
    const a = await newUser('Đạt');
    expect((await errorOf(a.ledger.renameUser(a.id, '   ')))?.message).toBe('Tên không được để trống.');
    expect((await errorOf(a.ledger.renameUser(a.id, 'x'.repeat(41))))?.message).toBe('Tên tối đa 40 ký tự.');
    await a.ledger.renameUser(a.id, '  Đạt Trần ');
    await a.until((s) => s.name(a.id) === 'Đạt Trần', 'đổi tên');

    const target = new PaymentTarget('970436', '1012345678', 'TRAN TUAN DAT');
    const before = Date.now();
    await a.ledger.setPaymentTarget(a.id, target);
    const s = await a.until((x) => x.paymentTarget(a.id) != null, 'QR');
    expect(s.paymentTarget(a.id)?.accountNo).toBe('1012345678');
    expect(s.user(a.id)?.qrUpdatedAt).toBeGreaterThanOrEqual(before);

    await a.ledger.clearPaymentTarget(a.id);
    const cleared = await a.until((x) => x.paymentTarget(a.id) == null, 'xoá QR');
    expect(cleared.user(a.id)?.qrUpdatedAt).toBe(0);
  });

  it('không sửa được hồ sơ của người khác', async () => {
    const a = await newUser('Đạt');
    const b = await newUser('Minh');
    const e = await errorOf(updateDoc(doc(a.db, 'users', b.id), { name: 'Hacker' }));
    expect(e?.code).toBe('permission-denied');
  });
});

describe('người trong hoá đơn', () => {
  it('thêm hoá đơn với bạn và khách: mỗi người thấy hoá đơn, được báo phần của mình (khách thì không)', async () => {
    const { dat, minh, lan, hung, people } = await dalat();
    const id = await newBill(dat, 'Đà Lạt', equal(dat.id, 400_000, people), [minh, lan]);
    const raw = (await getDoc(doc(dat.db, 'bills', id))).data()!;
    expect(raw.memberIds).toEqual([dat.id, minh.id, lan.id, hung]);
    expect(dat.snap!.user(hung)?.guest).toBe(true);
    expect(dat.snap!.name(hung)).toBe('Hùng');

    const inbox = await minh.until((x) => x.inboxOf(minh.id).some((m) => m.billId === id), 'thông báo');
    expect(inbox.inboxOf(minh.id).find((m) => m.billId === id)!.message).toBe(
      'Đạt thêm bạn vào hoá đơn “Đà Lạt”: phần của bạn 100.000đ, trả cho Đạt.',
    );
    expect(dat.snap!.inboxOf(dat.id)).toHaveLength(0);
  });

  it('người ngoài hoá đơn không đọc được hoá đơn lẫn khoản nợ, không tự chen vào', async () => {
    const { dat, minh, people } = await dalat();
    const id = await newBill(dat, 'Riêng', equal(dat.id, 300_000, people), [minh]);
    const outsider = await newUser('Người ngoài');
    expect((await errorOf(getDoc(doc(outsider.db, 'bills', id))))?.code).toBe('permission-denied');
    expect((await errorOf(getDocs(query(collection(outsider.db, 'debtStatuses'), where('billId', '==', id)))))?.code).toBe(
      'permission-denied',
    );
    expect((await errorOf(getDocs(collection(outsider.db, 'bills'))))?.code).toBe('permission-denied');
    expect(
      (await errorOf(updateDoc(doc(outsider.db, 'bills', id), { memberIds: arrayUnion(outsider.id), participants: arrayUnion(outsider.id) })))?.code,
    ).toBe('permission-denied');
    expect(outsider.snap?.bills() ?? []).toHaveLength(0);
  });

  it('rules: memberIds phải đúng bằng người tạo + người trả + người tham gia', async () => {
    const { dat, minh } = await dalat();
    const base = {
      title: 'x', payerId: dat.id, subtotal: 10_000, participants: [dat.id, minh.id], category: 'KHAC',
      createdBy: dat.id, createdAt: 1, updatedAt: 1,
    };
    // thiếu Minh trong memberIds: Minh sẽ không thấy hoá đơn mình nợ
    expect((await errorOf(setDoc(doc(collection(dat.db, 'bills')), { ...base, memberIds: [dat.id] })))?.code).toBe('permission-denied');
    // giả làm người khác tạo
    expect(
      (await errorOf(setDoc(doc(collection(dat.db, 'bills')), { ...base, createdBy: minh.id, memberIds: [minh.id, dat.id] })))?.code,
    ).toBe('permission-denied');
    // trường lạ
    expect(
      (await errorOf(setDoc(doc(collection(dat.db, 'bills')), { ...base, memberIds: [dat.id, minh.id], groupId: 'g' })))?.code,
    ).toBe('permission-denied');
    await setDoc(doc(collection(dat.db, 'bills')), { ...base, memberIds: [dat.id, minh.id] });
  });

  it('sửa hoá đơn: thêm người mới nối cuối (đồng dư không đổi chủ), người bị bỏ mất hoá đơn và được báo', async () => {
    const { dat, minh, lan, hung } = await dalat();
    const tuan = await newUser('Tuấn');
    const id = await newBill(dat, 'Cà phê', equal(dat.id, 100_000, [minh.id, dat.id, lan.id]), [minh, lan]);
    let s = dat.snap!;
    expect(s.ledger().splitOf(id)!.lineOf(minh.id)!.amount).toBe(33_334); // đứng đầu danh sách

    // gửi lên theo thứ tự khác + thêm Tuấn, bỏ Lan: thứ tự cũ giữ nguyên, Tuấn nối cuối
    await dat.ledger.saveBill(
      { id, title: 'Cà phê', spec: equal(dat.id, 100_000, [tuan.id, dat.id, minh.id, hung]), category: 'AN_UONG', date: 0 },
      dat.id,
    );
    s = await tuan.until((x) => x.ledger().bill(id) != null, 'Tuấn thấy hoá đơn');
    expect((await getDoc(doc(dat.db, 'bills', id))).data()!.participants).toEqual([minh.id, dat.id, tuan.id, hung]);
    expect(s.ledger().splitOf(id)!.lineOf(minh.id)!.amount).toBe(25_000);
    await lan.until((x) => x.ledger().bill(id) == null, 'Lan mất hoá đơn');
    expect(lan.snap!.inboxOf(lan.id).some((m) => m.message === 'Đạt đã bỏ bạn khỏi hoá đơn “Cà phê”.')).toBe(true);
  });

  it('không bỏ được người đã được xác nhận trả, không đổi người trả khi đã có khoản xác nhận', async () => {
    const { dat, minh, lan, people } = await dalat();
    const id = await newBill(dat, 'Lẩu', equal(dat.id, 400_000, people), [minh, lan]);
    await dat.ledger.applyDebtAction(`${id}:${lan.id}`, 'CONFIRM', dat.id);
    await dat.until((x) => x.ledger().debt(`${id}:${lan.id}`)?.status === 'CONFIRMED');
    const without = people.filter((p) => p !== lan.id);
    expect((await errorOf(dat.ledger.saveBill({ id, title: 'Lẩu', spec: equal(dat.id, 400_000, without), category: 'AN_UONG', date: 0 }, dat.id)))?.message)
      .toBe('Lan đã được xác nhận trả, không bỏ khỏi hoá đơn được.');
    expect((await errorOf(dat.ledger.saveBill({ id, title: 'Lẩu', spec: equal(minh.id, 400_000, people), category: 'AN_UONG', date: 0 }, dat.id)))?.message)
      .toBe('Đã có khoản được xác nhận trả, không đổi người trả được.');
    // rules: khoản đã xác nhận không xoá lẻ được khi hoá đơn còn
    expect((await errorOf(deleteDoc(doc(dat.db, 'debtStatuses', `${id}:${lan.id}`))))?.code).toBe('permission-denied');
  });

  it('khách: tên không trống; ai cũng chỉ tạo khách dưới tên mình', async () => {
    const { dat, minh } = await dalat();
    expect((await errorOf(dat.ledger.createGuest('  ', dat.id)))?.message).toBe('Tên không được để trống.');
    const e = await errorOf(
      setDoc(doc(dat.db, 'users', 'guest-gia'), {
        name: 'Giả', guest: true, phone: null, colorIndex: 0, bankBin: null, accountNo: null, accountName: null,
        qrUpdatedAt: 0, createdAt: 1, createdBy: minh.id,
      }),
    );
    expect(e?.code).toBe('permission-denied');
  });
});

describe('hoá đơn và khoản nợ', () => {
  it('lẩu gà: chia đều 4 người, người trả Minh', async () => {
    const { dat, minh, lan, hung, people: members } = await dalat();
    const billId = await minh.ledger.saveBill(
      { id: null, title: 'Lẩu gà lá é', spec: equal(minh.id, 1_140_000, members), category: 'AN_UONG', date: 0 },
      minh.id,
    );
    const s = await dat.until((x) => x.ledger().bill(billId) != null, 'hoá đơn');
    const r = s.ledger().splitOf(billId)!;
    expect(r.total).toBe(1_140_000);
    expect(r.lineOf(dat.id)?.amount).toBe(285_000);
    expect(r.lineOf(minh.id)?.amount).toBe(285_000);
    expect(r.isBalanced()).toBe(true);

    expect(s.ledger().owedBy(dat.id, billId)).toBe(285_000);
    expect(s.ledger().owedTo(minh.id, billId)).toBe(285_000 * 3 /* Đạt, Lan, Hùng */);
    expect(s.ledger().debt(`${billId}:${dat.id}`)?.status).toBe('PENDING');

    // Đạt và Lan được báo; Minh (người trả) và khách Hùng thì không.
    const inbox = await dat.until((x) => x.inboxOf(dat.id).some((m) => m.billId === billId), 'thông báo hoá đơn');
    const note = inbox.inboxOf(dat.id).find((m) => m.billId === billId)!;
    expect(note.message).toBe('Minh thêm bạn vào hoá đơn “Lẩu gà lá é”: phần của bạn 285.000đ, trả cho Minh.');
    expect(note.debtKey).toBe(`${billId}:${dat.id}`);
    expect(minh.snap!.inboxOf(minh.id).some((m) => m.billId === billId)).toBe(false);
  });

  it('chia lẻ đồng lưu và đọc lại đúng; tài liệu chỉ có các trường chia đều', async () => {
    const { dat, minh, lan, hung } = await dalat();
    const id = await dat.ledger.saveBill(
      { id: null, title: 'Cà phê', spec: equal(dat.id, 100_000, [dat.id, minh.id, lan.id]), category: 'AN_UONG', date: 0 },
      dat.id,
    );
    const s = await lan.until((x) => x.ledger().bill(id) != null, 'hoá đơn');
    const r = s.ledger().splitOf(id)!;
    expect(r.lineOf(dat.id)!.amount).toBe(33_334);
    expect(r.lineOf(minh.id)!.amount).toBe(33_333);
    expect(r.lineOf(lan.id)!.amount).toBe(33_333);
    expect(r.lineOf(hung)).toBeNull();
    const raw = (await getDoc(doc(dat.db, 'bills', id))).data()!;
    expect(Object.keys(raw).sort()).toEqual(
      ['category', 'createdAt', 'createdBy', 'memberIds', 'participants', 'payerId', 'subtotal', 'title', 'updatedAt'],
    );
  });

  it('kiểm tra đầu vào: tổng 0, chưa chọn ai, người không có tài khoản, hoá đơn không còn', async () => {
    const { dat, minh, lan, hung, people: members } = await dalat();
    const save = (spec: BillSpec) => dat.ledger.saveBill({ id: null, title: '', spec, category: 'KHAC', date: 0 }, dat.id);

    expect((await errorOf(save(equal(dat.id, 0, members))))?.message).toBe('Hoá đơn chưa có số tiền.');
    expect((await errorOf(save(equal(dat.id, 1000, []))))?.message).toBe('Chọn ít nhất một người tham gia');

    expect((await errorOf(save(equal(dat.id, 1000, [dat.id, 'khong-co-ai']))))?.message).toBe(
      'Một hoặc nhiều người trong hoá đơn không còn tài khoản.',
    );
    expect(
      (await errorOf(dat.ledger.saveBill({ id: 'khong-co', title: 'x', spec: equal(dat.id, 5000, [dat.id]), category: 'KHAC', date: 0 }, dat.id)))?.message,
    ).toBe('Hoá đơn không còn.');
  });

  it('tiêu đề trống thành “Hoá đơn”; ngày chi chọn được', async () => {
    const { dat } = await dalat();
    const when = Date.now() - 5 * 86_400_000;
    const id = await dat.ledger.saveBill(
      { id: null, title: '   ', spec: equal(dat.id, 50_000, [dat.id]), category: 'KHAC', date: when },
      dat.id,
    );
    const s = await dat.until((x) => x.ledger().bill(id) != null);
    expect(s.ledger().bill(id)!.title).toBe('Hoá đơn');
    expect(s.ledger().bill(id)!.createdAt).toBe(when);
  });

  it('chỉ người tạo hoặc người trả sửa/xoá hoá đơn, cả ở repository lẫn rules', async () => {
    const { dat, minh, lan, hung, people: members } = await dalat();
    const id = await minh.ledger.saveBill(
      { id: null, title: 'Lẩu', spec: equal(minh.id, 400_000, members), category: 'AN_UONG', date: 0 }, minh.id);
    await lan.until((x) => x.ledger().bill(id) != null);

    const edit = { id, title: 'Lẩu 2', spec: equal(minh.id, 500_000, members), category: 'AN_UONG' as const, date: 0 };
    expect((await errorOf(lan.ledger.saveBill(edit, lan.id)))?.message).toBe('Chỉ người tạo hoặc người trả được sửa hoá đơn này.');
    expect((await errorOf(lan.ledger.deleteBill(id, lan.id)))?.message).toBe('Chỉ người tạo hoặc người trả được xoá hoá đơn này.');
    expect((await errorOf(updateDoc(doc(lan.db, 'bills', id), { subtotal: 1 })))?.code).toBe('permission-denied');
    expect((await errorOf(setDoc(doc(lan.db, 'bills', 'forged'), { createdBy: minh.id, payerId: minh.id, title: 'x' })))?.code).toBe('permission-denied');

    await minh.ledger.saveBill(edit, minh.id);
    const s = await lan.until((x) => x.ledger().bill(id)?.title === 'Lẩu 2');
    expect(s.ledger().splitOf(id)!.total).toBe(500_000);
    // Lan được báo phần mới
    const inbox = await lan.until((x) => x.inboxOf(lan.id).some((m) => m.message.includes('sửa hoá đơn')));
    expect(inbox.inboxOf(lan.id)[0].message).toBe('Minh sửa hoá đơn “Lẩu 2”: phần của bạn giờ là 125.000đ, trả cho Minh.');
  });

  it('máy trạng thái thanh toán: đúng vai trò, đúng thứ tự, đúng thông điệp', async () => {
    const { dat, minh, lan, hung, people: members } = await dalat();
    const id = await minh.ledger.saveBill(
      { id: null, title: 'Lẩu', spec: equal(minh.id, 400_000, members), category: 'AN_UONG', date: 0 }, minh.id);
    await lan.until((x) => x.ledger().debt(`${id}:${lan.id}`) != null);
    const key = `${id}:${lan.id}`;
    const notSupported = 'Không thực hiện được thao tác này ở trạng thái hiện tại.';

    // Minh (người được trả) không tự báo "đã chuyển"; Đạt (người khác) không động vào được.
    expect((await errorOf(minh.ledger.applyDebtAction(key, 'MARK_PAID', minh.id)))?.message).toBe(notSupported);
    expect((await errorOf(dat.ledger.applyDebtAction(key, 'CONFIRM', dat.id)))?.message).toBe(notSupported);
    expect((await errorOf(lan.ledger.applyDebtAction(key, 'CONFIRM', lan.id)))?.message).toBe(notSupported);
    expect((await errorOf(lan.ledger.applyDebtAction(key, 'DISPUTE', lan.id)))?.message).toBe(notSupported);
    expect((await errorOf(minh.ledger.applyDebtAction(`${id}:${minh.id}`, 'CONFIRM', minh.id)))?.message).toBe('Khoản nợ không còn.');
    expect((await errorOf(minh.ledger.applyDebtAction('hỏng', 'CONFIRM', minh.id)))?.message).toBe('Khoản nợ không hợp lệ.');
    expect((await errorOf(minh.ledger.applyDebtAction('nope:x', 'CONFIRM', minh.id)))?.message).toBe('Hoá đơn không còn.');

    // rules chặn cả khi ghi thẳng: Lan không tự đặt CONFIRMED
    const forged = await errorOf(setDoc(doc(lan.db, 'debtStatuses', key), { billId: id, debtorId: lan.id, status: 'CONFIRMED', updatedAt: 1 }));
    expect(forged?.code).toBe('permission-denied');

    await lan.ledger.applyDebtAction(key, 'MARK_PAID', lan.id);
    await minh.until((x) => x.ledger().debt(key)?.status === 'MARKED_PAID');
    const toMinh = minh.snap!.inboxOf(minh.id)[0].message;
    expect(toMinh).toBe('Lan báo đã chuyển 100.000đ cho “Lẩu”. Mở để xác nhận.');

    await minh.ledger.applyDebtAction(key, 'DISPUTE', minh.id);
    await lan.until((x) => x.ledger().debt(key)?.status === 'DISPUTED');
    expect(lan.snap!.inboxOf(lan.id)[0].message).toBe('Minh báo chưa nhận được 100.000đ (“Lẩu”). Kiểm tra lại giao dịch.');

    await lan.ledger.applyDebtAction(key, 'MARK_PAID', lan.id); // DISPUTED → MARKED_PAID
    await minh.until((x) => x.ledger().debt(key)?.status === 'MARKED_PAID');
    await minh.ledger.applyDebtAction(key, 'CONFIRM', minh.id);
    const s = await lan.until((x) => x.ledger().debt(key)?.status === 'CONFIRMED');
    expect(lan.snap!.inboxOf(lan.id)[0].message).toBe('Minh đã xác nhận nhận 100.000đ (“Lẩu”). Xong khoản này.');
    expect(s.ledger().owedBy(lan.id, id)).toBe(0);
    expect((await errorOf(minh.ledger.applyDebtAction(key, 'CONFIRM', minh.id)))?.message).toBe(notSupported);

    // người được trả nhận tiền mặt: PENDING → CONFIRMED thẳng (khoản của Đạt)
    await minh.ledger.applyDebtAction(`${id}:${dat.id}`, 'CONFIRM', minh.id);
    await dat.until((x) => x.ledger().debt(`${id}:${dat.id}`)?.status === 'CONFIRMED');
  });

  it('sửa hoá đơn: khoản đã xác nhận giữ nguyên, khoản đổi tiền hoặc người trả quay về chưa trả', async () => {
    const { dat, minh, lan, hung, people: members } = await dalat();
    const spec = (subtotal: number, payer = minh.id) => equal(payer, subtotal, members);
    const id = await minh.ledger.saveBill({ id: null, title: 'Lẩu', spec: spec(400_000), category: 'AN_UONG', date: 0 }, minh.id);
    await lan.until((x) => x.ledger().debt(`${id}:${lan.id}`) != null);
    await minh.ledger.applyDebtAction(`${id}:${dat.id}`, 'CONFIRM', minh.id);
    await lan.ledger.applyDebtAction(`${id}:${lan.id}`, 'MARK_PAID', lan.id);
    await minh.until((x) => x.ledger().debt(`${id}:${lan.id}`)?.status === 'MARKED_PAID' && x.ledger().debt(`${id}:${dat.id}`)?.status === 'CONFIRMED');

    // đổi số tiền: Đạt đã xác nhận giữ nguyên, Lan quay về PENDING
    await minh.ledger.saveBill({ id, title: 'Lẩu', spec: spec(480_000), category: 'AN_UONG', date: 0 }, minh.id);
    const s = await minh.until((x) => x.ledger().splitOf(id)?.total === 480_000 && x.ledger().debt(`${id}:${lan.id}`)?.status === 'PENDING');
    expect(s.ledger().debt(`${id}:${dat.id}`)?.status).toBe('CONFIRMED');
    expect(s.ledger().debt(`${id}:${dat.id}`)?.amount).toBe(120_000);

    // không đổi gì → không báo lại, không đổi trạng thái
    await lan.ledger.applyDebtAction(`${id}:${lan.id}`, 'MARK_PAID', lan.id);
    await minh.until((x) => x.ledger().debt(`${id}:${lan.id}`)?.status === 'MARKED_PAID');
    await minh.ledger.saveBill({ id, title: 'Lẩu (đổi tên)', spec: spec(480_000), category: 'AN_UONG', date: 0 }, minh.id);
    await minh.until((x) => x.ledger().bill(id)?.title === 'Lẩu (đổi tên)');
    expect(minh.snap!.ledger().debt(`${id}:${lan.id}`)?.status).toBe('MARKED_PAID');

    // đổi người trả: mọi khoản chưa xác nhận quay về PENDING
    await minh.ledger.saveBill({ id, title: 'Lẩu (đổi tên)', spec: spec(480_000, dat.id), category: 'AN_UONG', date: 0 }, minh.id);
    const swapped = await minh.until((x) => x.ledger().bill(id)?.payerId === dat.id);
    expect(swapped.ledger().debt(`${id}:${lan.id}`)?.status).toBe('PENDING');
    expect(swapped.ledger().debt(`${id}:${lan.id}`)?.creditorId).toBe(dat.id);
  });

  it('xoá hoá đơn: được khi chưa ai được xác nhận hoặc khi mọi khoản đã xong; trả dở thì không', async () => {
    const { dat, minh, lan, hung, people: members } = await dalat();
    const mk = async (title: string) => {
      const id = await minh.ledger.saveBill({ id: null, title, spec: equal(minh.id, 400_000, members), category: 'KHAC', date: 0 }, minh.id);
      await lan.until((x) => x.ledger().debt(`${id}:${lan.id}`) != null);
      return id;
    };
    const keep = await mk('Giữ');
    await minh.ledger.applyDebtAction(`${keep}:${lan.id}`, 'CONFIRM', minh.id);
    expect((await errorOf(minh.ledger.deleteBill(keep, minh.id)))?.message).toBe(
      'Hoá đơn đang thanh toán dở (đã có người được xác nhận trả). Chờ mọi khoản xong rồi mới xoá được.',
    );
    for (const id of [dat.id, hung]) await minh.ledger.applyDebtAction(`${keep}:${id}`, 'CONFIRM', minh.id);
    await minh.until((x) => x.ledger().openDebtCount(keep) === 0);
    await minh.ledger.deleteBill(keep, minh.id); // xong hết thì xoá được, kèm các khoản đã xác nhận
    await lan.until((x) => x.ledger().bill(keep) == null);
    expect(lan.snap!.inboxOf(lan.id).some((m) => m.message === 'Minh đã xoá hoá đơn “Giữ”.')).toBe(true);

    const drop = await mk('Xoá');
    await lan.ledger.applyDebtAction(`${drop}:${lan.id}`, 'MARK_PAID', lan.id);
    await minh.until((x) => x.ledger().debt(`${drop}:${lan.id}`)?.status === 'MARKED_PAID');
    await minh.ledger.deleteBill(drop, minh.id);
    const s = await lan.until((x) => x.ledger().bill(drop) == null);
    expect(s.ledger().debt(`${drop}:${lan.id}`)).toBeUndefined();
    await minh.ledger.deleteBill(drop, minh.id); // đã xoá thì im lặng
  });

  it('nhắc nợ: tài khoản nhận được, khách thì không', async () => {
    const { dat, minh, hung } = await dalat();
    await minh.ledger.sendReminder(dat.id, minh.id, 'Nhớ trả tiền nhé', null, null);
    await minh.ledger.sendReminder(hung, minh.id, 'Khách không có hộp thư', null, null);
    const s = await dat.until((x) => x.inboxOf(dat.id).some((m) => m.message === 'Nhớ trả tiền nhé'));
    expect(s.inboxOf(dat.id).filter((m) => m.message === 'Nhớ trả tiền nhé')).toHaveLength(1);
    expect(s.user(hung)?.guest).toBe(true);
  });
});

describe('tất toán', () => {
  it('hai người: một lần chuyển số ròng kèm bảng hoá đơn, người nhận xác nhận một lần là xong cả hai chiều', async () => {
    const { dat, minh } = await dalat();
    // Đạt trả Lẩu 200k chia 2 → Minh nợ Đạt 100k; Minh trả Xe 300k chia 2 → Đạt nợ Minh 150k
    const a = await newBill(dat, 'Lẩu', equal(dat.id, 200_000, [dat.id, minh.id]), [minh]);
    const b = await newBill(minh, 'Xe', equal(minh.id, 300_000, [minh.id, dat.id]), [dat]);
    await dat.until((x) => x.ledger().pair(dat.id, minh.id).net === -50_000, 'cặp Đạt-Minh');

    expect((await errorOf(minh.ledger.startSettlement(minh.id, dat.id)))?.message).toMatch(/Người kia mới là bên cần trả/);
    const sid = await dat.ledger.startSettlement(dat.id, minh.id);
    const s1 = await minh.until((x) => x.settlement(sid) != null, 'lần tất toán');
    const st = s1.settlement(sid)!;
    expect([st.memberIds, st.transfers, st.approvedBy]).toEqual([[dat.id, minh.id], [{ from: dat.id, to: minh.id, amount: 50_000 }], [dat.id]]);
    const msg = await minh.until((x) => x.inboxOf(minh.id).some((m) => m.settlementId === sid));
    expect(msg.inboxOf(minh.id).find((m) => m.settlementId === sid)?.message).toBe(
      'Đạt báo đã chuyển 50.000đ để tất toán 2 hoá đơn: Đạt nợ Minh 150.000đ (Xe) − Minh nợ Đạt 100.000đ (Lẩu) = 50.000đ. Mở để xác nhận.',
    );
    // Khoản đang trong lần tất toán: không trả riêng, không sửa hoá đơn, không lập lần thứ hai
    expect((await errorOf(minh.ledger.applyDebtAction(`${a}:${minh.id}`, 'MARK_PAID', minh.id)))?.message).toMatch(/lần tất toán/);
    expect((await errorOf(dat.ledger.startSettlement(dat.id, minh.id)))?.message).toMatch(/chưa xong/);
    expect((await errorOf(dat.ledger.approveSettlement(sid, dat.id)))?.message).toBe('Bạn đã xác nhận rồi.');

    expect(await minh.ledger.approveSettlement(sid, minh.id)).toBe(true);
    const s = await dat.until((x) => x.ledger().pairs(dat.id).every((p) => p.otherId !== minh.id), 'xong cặp');
    expect(s.ledger().debt(`${a}:${minh.id}`)?.status).toBe('CONFIRMED');
    expect(s.ledger().debt(`${b}:${dat.id}`)?.status).toBe('CONFIRMED');
    expect(s.settlement(sid)?.status).toBe('CONFIRMED');
  });

  it('nhiều người không chung hoá đơn: A nợ B, B nợ C, C nợ A → bù trừ hết, mỗi người đồng ý một lần', async () => {
    const { dat, minh, lan } = await dalat();
    const a = await newBill(minh, 'Lẩu', equal(minh.id, 200_000, [minh.id, dat.id]), [dat]); // Đạt nợ Minh 100k
    const b = await newBill(lan, 'Xe', equal(lan.id, 200_000, [lan.id, minh.id]), [minh]); // Minh nợ Lan 100k
    const c = await newBill(dat, 'Cà phê', equal(dat.id, 200_000, [dat.id, lan.id]), [lan]); // Lan nợ Đạt 100k
    // Mỗi người chia sẻ khoản mở của mình (app làm tự động khi sổ nợ đổi)
    for (const d of [dat, minh, lan]) {
      const snap = await d.until((x) => x.myOpenLines(d.id).length === 2);
      await d.ledger.publishDebtSummary(d.id, snap.myOpenLines(d.id));
    }
    const { draft } = await dat.ledger.circleDraft(dat.id);
    expect(draft.memberIds.length).toBe(3);
    expect(draft.transfers).toEqual([]);
    const sid = await dat.ledger.startSettlement(dat.id, null);
    expect(await dat.ledger.approveSettlement(sid, dat.id)).toBe(false);
    expect(await minh.ledger.approveSettlement(sid, minh.id)).toBe(false);
    expect(await lan.ledger.approveSettlement(sid, lan.id)).toBe(true); // Lan không thuộc hoá đơn Lẩu nhưng đóng được
    const s = await minh.until((x) => x.ledger().debt(`${a}:${dat.id}`)?.status === 'CONFIRMED');
    expect(s.ledger().debt(`${b}:${minh.id}`)?.status).toBe('CONFIRMED');
    const s2 = await lan.until((x) => x.ledger().debt(`${c}:${lan.id}`)?.status === 'CONFIRMED');
    expect(s2.settlement(sid)?.status).toBe('CONFIRMED');
  });

  it('chưa nhận được: huỷ, mọi khoản giữ nguyên', async () => {
    const { dat, minh } = await dalat();
    const a = await newBill(dat, 'Lẩu', equal(dat.id, 200_000, [dat.id, minh.id]), [minh]);
    await newBill(minh, 'Xe', equal(minh.id, 300_000, [minh.id, dat.id]), [dat]);
    await dat.until((x) => x.ledger().pair(dat.id, minh.id).net === -50_000);
    const sid = await dat.ledger.startSettlement(dat.id, minh.id);
    await minh.until((x) => x.settlement(sid) != null);
    await minh.ledger.cancelSettlement(sid, minh.id, 'NOT_RECEIVED');
    const s = await dat.until((x) => x.settlement(sid)?.status === 'CANCELLED');
    expect(s.settlement(sid)?.cancelReason).toBe('NOT_RECEIVED');
    expect(s.ledger().debt(`${a}:${minh.id}`)?.status).toBe('PENDING');
    expect(s.ledger().pair(dat.id, minh.id).net).toBe(-50_000);
  });

  it('rules: không tự đóng khoản, không xác nhận thay, người ngoài không đọc được', async () => {
    const { dat, minh, lan } = await dalat();
    const a = await newBill(dat, 'Lẩu', equal(dat.id, 200_000, [dat.id, minh.id]), [minh]);
    await newBill(minh, 'Xe', equal(minh.id, 300_000, [minh.id, dat.id]), [dat]);
    await dat.until((x) => x.ledger().pair(dat.id, minh.id).net === -50_000);
    const own = { billId: a, debtorId: minh.id, status: 'CONFIRMED', updatedAt: 1, settlementId: 'khong-co' };
    expect((await errorOf(setDoc(doc(minh.db, 'debtStatuses', `${a}:${minh.id}`), own)))?.code).toBe('permission-denied');
    const sid = await dat.ledger.startSettlement(dat.id, minh.id);
    await minh.until((x) => x.settlement(sid) != null);
    // Đạt tự chuyển sang CONFIRMED, thêm người khác vào approvedBy, sửa số tiền: đều bị chặn
    expect((await errorOf(updateDoc(doc(dat.db, 'settlements', sid), { status: 'CONFIRMED', updatedAt: 2 })))?.code).toBe('permission-denied');
    expect((await errorOf(updateDoc(doc(dat.db, 'settlements', sid), { approvedBy: [dat.id, minh.id], status: 'CONFIRMED', updatedAt: 2 })))?.code).toBe('permission-denied');
    expect((await errorOf(updateDoc(doc(minh.db, 'settlements', sid), { transfers: [], updatedAt: 2 })))?.code).toBe('permission-denied');
    expect((await errorOf(getDoc(doc(lan.db, 'settlements', sid))))?.code).toBe('permission-denied');
    // Lần tất toán còn mở chưa cho đóng khoản
    expect((await errorOf(setDoc(doc(minh.db, 'debtStatuses', `${a}:${minh.id}`), { ...own, settlementId: sid })))?.code).toBe('permission-denied');
    // debtSummaries: người không có nợ qua lại không đọc được
    await dat.ledger.publishDebtSummary(dat.id, (await dat.until(() => true)).myOpenLines(dat.id));
    expect(await errorOf(getDoc(doc(minh.db, 'debtSummaries', dat.id)))).toBeNull();
    expect((await errorOf(getDoc(doc(lan.db, 'debtSummaries', dat.id))))?.code).toBe('permission-denied');
  });
});

describe('hộp thư', () => {
  it('chỉ đọc được thư của mình', async () => {
    const a = await newUser('Đạt');
    const b = await newUser('Minh');
    await a.ledger.sendReminder(b.id, a.id, 'Chào Minh', null, null);
    const s = await b.until((x) => x.inboxOf(b.id).length > 0);
    const noteId = s.inboxOf(b.id)[0].id;
    expect((await errorOf(getDoc(doc(a.db, 'inbox', noteId))))?.code).toBe('permission-denied');
    expect((await errorOf(setDoc(doc(a.db, 'inbox', 'giả'), { recipientId: b.id, fromId: b.id, message: 'giả mạo', createdAt: 1 })))?.code).toBe('permission-denied');
  });

  it('bạn bè: thêm/bỏ hiện trong snapshot, chỉ chủ đọc/ghi, không thêm khách', async () => {
    const { dat, minh, lan, hung, people } = await dalat();
    await newBill(dat, 'Chung', equal(dat.id, 40_000, people), [minh, lan]);
    expect(await dat.ledger.addFriends(dat.id, [minh.id, dat.id, minh.id, hung])).toBe(1);
    expect(await dat.ledger.addFriends(dat.id, [minh.id])).toBe(0);
    const s = await dat.until((x) => x.isFriend(minh.id), 'bạn Minh');
    expect(s.friends().map((u) => u.id)).toEqual([minh.id]);
    expect(s.friendSuggestions(dat.id).map((x) => x.user.id)).toEqual([lan.id]);

    expect((await errorOf(getDocs(collection(minh.db, 'users', dat.id, 'friends'))))?.code).toBe('permission-denied');
    expect((await errorOf(setDoc(doc(minh.db, 'users', dat.id, 'friends', lan.id), { addedAt: 1 })))?.code).toBe('permission-denied');
    expect((await errorOf(setDoc(doc(dat.db, 'users', dat.id, 'friends', hung), { addedAt: 1 })))?.code).toBe('permission-denied');

    await dat.ledger.removeFriend(dat.id, minh.id);
    await dat.until((x) => !x.isFriend(minh.id), 'bỏ bạn Minh');
  });
});

