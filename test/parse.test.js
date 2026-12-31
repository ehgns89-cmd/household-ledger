// 실행: node test/parse.test.js
// 여러 줄 형식은 실제 KB 문자와 일치 확인함. 한 줄 형식 등은 가상 예시.
const assert = require('assert');
const { parseKbMessage, classify, paymentMethod, signedAmount } = require('../apps-script/Code.gs');
const at = new Date('2027-03-10T15:00:00+09:00');
const cases = [
  { name: '여러 줄 체크카드 출금', text: '[Web발신]\n[KB]03/10 14:32\n123456**789\n버거킹평택점\n체크카드출금\n12,900\n잔액1,234,567',
    expect: { month: 3, day: 10, amount: 12900, direction: 'out', merchant: '버거킹평택점' }, kind: 'entry', cat: '외식·배달', method: '체크카드' },
  { name: '한 줄 출금', text: 'KB국민 03/10 09:05 출금 35,000원 다이소 잔액 500,000',
    expect: { amount: 35000, merchant: '다이소' }, kind: 'entry', cat: '육아·생활용품', method: '체크카드' },
  { name: '급여 입금', text: '[KB]03/25 10:00\n123456**789\n급여\n입금\n3,500,000\n잔액4,000,000',
    expect: { amount: 3500000, direction: 'in' }, kind: 'entry', cat: '급여', method: '계좌이체' },
  { name: '본인 이체 제외', text: '[KB]03/10 07:00\n123456**789\n김도훈\n입금\n14,039\n잔액1,000',
    kind: 'exclude' },
  { name: '카드대금 제외', text: '[KB]03/15 06:00\n123456**789\nNH농협카드\nFBS출금\n820,000\n잔액1,000', kind: 'exclude' },
  { name: '관리비 고정지출', text: '[KB]03/16 06:00\n123456**789\n호반써밋\nCMS출금\n250,000\n잔액1,000', kind: 'fixed', item: '아파트 관리비' },
  { name: '모르는 사용처', text: '[KB]03/10 12:00\n123456**789\n새로운가게\n체크카드출금\n9,000\n잔액1,000', kind: 'review' },
  { name: '개인 송금 추정', text: '[KB]03/10 12:00\n123456**789\n홍길동\n입금\n50,000\n잔액1,000', kind: 'review' },
  { name: '취소는 음수', text: '[KB]03/10 12:00\n123456**789\n다이소\n체크카드출금취소\n3,000\n잔액1,000', kind: 'entry', cat: '육아·생활용품', signed: -3000 },
  { name: 'KB체크할인 수입', text: '[KB]03/10 12:00\n123456**789\nKB체크할인\n입금\n1,000\n잔액1,000', kind: 'entry', cat: '기타수입' },
  { name: '실제 KB 형식(2026-12 수신 샘플, 계좌·잔액 변경)', text: '[Web발신]\n[KB]12/07 11:34\n123456**789\n김도훈\n출금\n20,000\n잔액100,000',
    expect: { month: 12, day: 7, hour: 11, minute: 34, amount: 20000, direction: 'out', merchant: '김도훈' }, kind: 'exclude' },
  { name: '실제 체크카드 결제(2026-12-08 샘플, 계좌·잔액 변경)', text: '[Web발신]\n[KB]12/08 12:16\n123456**789\n불닭발땡초동대문엽\n출금\n23,500\n잔액100,000',
    expect: { month: 12, day: 8, amount: 23500, direction: 'out', merchant: '불닭발땡초동대문엽' }, kind: 'entry', cat: '외식·배달', method: '체크카드' },
  { name: '실제 롯데슈퍼(2026-12-08)', text: '[Web발신]\n[KB]12/08 16:54\n123456**789\n롯데슈퍼평택고덕점\n출금\n45,860\n잔액100,000', kind: 'entry', cat: '식비(장보기)', method: '체크카드' },
  { name: '실제 버거집(2026-12-08)', text: '[Web발신]\n[KB]12/08 16:57\n123456**789\n지티에스버거고덕신\n출금\n7,500\n잔액100,000', kind: 'entry', cat: '외식·배달', method: '체크카드' },
  { name: '실제 엔터핏(2026-12-09)', text: '[Web발신]\n[KB]12/09 11:03\n123456**789\n엔터핏명일점\n출금\n11,000\n잔액100,000', kind: 'entry', cat: '문화·여가', method: '체크카드' },
  { name: '실제 가스충전소(2026-12-09)', text: '[Web발신]\n[KB]12/09 12:36\n123456**789\n은실충전소\n출금\n60,868\n잔액100,000', kind: 'entry', cat: '교통·차량', method: '체크카드' },
  { name: '배우자 체크카드 승인 문자(실제 형식, 카드번호 변경)', text: '[Web발신]\nKB국민체크1234\n승인\n52,910원\n롯데슈퍼평택고덕점\n고객명 김*낭님\n승인시각 11/23 16:48',
    expect: { month: 11, day: 23, hour: 16, minute: 48, amount: 52910, direction: 'out', merchant: '롯데슈퍼평택고덕점' }, kind: 'entry', cat: '식비(장보기)', method: '체크카드' },
  { name: '체크카드 승인취소는 음수', text: 'KB국민체크1234\n승인취소\n52,910원\n롯데슈퍼평택고덕점\n고객명 김*낭님\n승인시각 11/23 16:48',
    expect: { merchant: '롯데슈퍼평택고덕점' }, kind: 'entry', signed: -52910 },
  { name: '카드 월 결제금액 안내는 무시', text: '[Web발신] [KB국민카드]김*훈님 12/21 체크 결제금액 103,000원. 포인트리잔액30(12/08기준)', parseFail: true },
  { name: '전각 LGU+ 핸드폰(실제 2026-12-15)', text: '[Web발신]\n[KB]12/15 20:56\n123456**789\nＬＧＵ＋７７４９\n출금\n91,759\n잔액0', expect: { merchant: 'LGU+7749' }, kind: 'fixed', item: '핸드폰' },
  { name: '전각 LGU+ 인터넷(실제 2026-12-15)', text: '[Web발신]\n[KB]12/15 21:05\n123456**789\nＬＧＵ＋인터넷\n출금\n42,900\n잔액100', expect: { merchant: 'LGU+인터넷' }, kind: 'fixed', item: '통신비(인터넷·TV)' },
  { name: '사람에게 송금은 계좌이체', text: '[KB]03/10 12:00\n123456**789\n홍길동\n출금\n50,000\n잔액1,000', kind: 'review', method: '계좌이체' },
  { name: '광고 문자 무시', text: '[KB국민은행] 이번 달 혜택을 확인하세요', parseFail: true },
];
let pass = 0;
for (const c of cases) {
  try {
    const t = parseKbMessage(c.text, at);
    if (c.parseFail) { assert.strictEqual(t, null); pass++; continue; }
    assert.ok(t, 'parse null');
    for (const [k, v] of Object.entries(c.expect || {})) assert.strictEqual(t[k], v, k);
    const r = classify(t);
    assert.strictEqual(r.kind, c.kind, 'kind ' + JSON.stringify(r) + ' merchant=' + t.merchant);
    if (c.cat) assert.strictEqual(r.category, c.cat);
    if (c.item) assert.strictEqual(r.item, c.item);
    if (c.method) assert.strictEqual(paymentMethod(t), c.method);
    if (c.signed) assert.strictEqual(signedAmount(t), c.signed);
    pass++;
  } catch (e) { console.log('FAIL', c.name, '-', e.message); }
}
console.log(`${pass}/${cases.length} passed`);

// 형식이 다른 같은 결제(카드 승인 + 통장 출금) 판별
{
  const { sameTx_ } = require('../apps-script/Code.gs');
  const card = '2027|11|23|1648|out|52910|롯데슈퍼평택고덕점';
  const acct = '2027|11|23|1649|out|52910|롯데슈퍼평택고덕';
  assert.strictEqual(sameTx_(card, acct), true);
  assert.strictEqual(sameTx_(card, '2027|11|23|1720|out|52910|롯데슈퍼평택고덕'), false); // 30분 뒤 = 다른 결제
  assert.strictEqual(sameTx_(card, '2027|11|23|1648|out|12000|롯데슈퍼평택고덕'), false); // 금액 다름
  assert.strictEqual(sameTx_('2027|12|12|1158|out|18000|(주)히든스페이스동', '2027|12|12|1159|out|18000|히든스페이스'), true);
  console.log('sameTx_ ok');
}
// 경기지역화폐 앱 알림 (실제 12/17 알림, 제목 줄 포함)
{
  const { parseLocalCurrency, memoTag_, parseKbMessage: kb } = require('../apps-script/Code.gs');
  const at2 = new Date(2027, 0, 5, 10, 37);
  const body = '전라도손칼국수\r\n평택사랑상품권추가형인센티브 1,482원\r\n평택사랑카드 총 보유 잔액 431,495원';
  const t = parseLocalCurrency('결제 완료 20,000원\n' + body, at2);
  assert.ok(t);
  assert.strictEqual(t.amount, 20000);
  assert.strictEqual(t.merchant, '전라도손칼국수');
  assert.strictEqual(t.month, 1); assert.strictEqual(t.day, 5); assert.strictEqual(t.hour, 10);
  assert.strictEqual(classify(t).category, '외식·배달');
  assert.strictEqual(paymentMethod(t), '기타');
  assert.strictEqual(memoTag_(t), '자동(지역화폐) 인센티브 1,482원');
  t.who = '배우자'; assert.strictEqual(memoTag_(t), '자동(지역화폐·배우자) 인센티브 1,482원');
  // 제목(금액) 없이 오면 파싱 실패로 남김
  assert.strictEqual(parseLocalCurrency('{notification_title}\n' + body, at2), null);
  // 취소
  const c = parseLocalCurrency('결제 취소 20,000원\n' + body, at2);
  assert.strictEqual(signedAmount(c), -20000);
  // 1,000원 이하 판정용 금액
  assert.strictEqual(parseLocalCurrency('결제 완료 800원\n편의점\n평택사랑카드 총 보유 잔액 1,000원', at2).amount, 800);
  // KB 문자는 지역화폐 파서가 건드리지 않음
  assert.strictEqual(parseLocalCurrency('[KB]12/17 10:37 123456**789 출금 20,000 전라도손칼국수 잔액 1,000', at2), null);
  // 통장에서 평택사랑카드 충전 출금 → 제외 (사용 알림과 이중 집계 방지)
  const charge = kb('[KB]01/05 09:00 123456**789 출금 100,000 평택사랑카드 잔액 1,000', at2);
  assert.strictEqual(classify(charge).kind, 'exclude');
  // 파주옥(곰탕) → 외식, 결제 실패 알림은 파싱 안 됨(→ 무시)
  assert.strictEqual(classify(parseLocalCurrency('결제 완료 22,000원\n파주옥 송탄직영점\n평택사랑상품권추가형인센티브 1,630원', at2)).category, '외식·배달');
  assert.strictEqual(parseLocalCurrency('결제 실패 22,000원\n경기지역화폐 결제를 지원하지 않는 매장이에요', at2), null);
  // 회사식당 계좌 입금 (KB 문자는 상호가 8~9자에서 잘림)
  const meal = parseKbMessage('[Web발신]\n[KB]01/05 09:00\n613802**867\n반송119안전센\n출금\n110,000\n잔액1,000', at2);
  assert.strictEqual(classify(meal).category, '외식·배달'); assert.strictEqual(paymentMethod(meal), '계좌이체');
  console.log('지역화폐 ok');
}
// KB스타뱅킹 앱 푸시 (배우자 폰): 시각 없음 → 수신 시각, 계좌번호 746702-**-***231
{
  const at3 = new Date(2027, 0, 18, 16, 29);
  const t = parseKbMessage('출금 37,000원\n아성다이소\n746702-**-***231\n잔액 1,152,957원', at3);
  assert.strictEqual(t.merchant, '아성다이소');
  assert.strictEqual(t.amount, 37000);
  assert.strictEqual(t.day, 18); assert.strictEqual(t.hour, 16);
  assert.strictEqual(paymentMethod(t), '체크카드');
  const g = parseKbMessage('입금 1,134,160원\n급여\n746702-**-***231\n잔액 1,190,957원', at3);
  assert.strictEqual(g.direction, 'in'); assert.strictEqual(classify(g).category, '급여');
  // 시각도 입출금 금액도 없는 앱 공지는 실패
  assert.strictEqual(parseKbMessage('KB스타뱅킹\n이번 달 혜택을 확인하세요', at3), null);
  // 실제 스타뱅킹 푸시 (12/19 확인): 제목 + 한 줄 본문, 시각 있음
  const r = parseKbMessage('입금 1,000원\n김*낭님 12/19 09:56 746702-**-***231 김도훈 스마트폰입금 1,000 잔액1,153,957', at3);
  assert.strictEqual(r.merchant, '김도훈'); assert.strictEqual(r.amount, 1000); assert.strictEqual(r.hour, 9);
  assert.strictEqual(classify(r).kind, 'exclude');
  const o = parseKbMessage('출금 37,000원\n김*낭님 01/18 16:29 746702-**-***231 아성다이소 체크카드출금 37,000 잔액1,152,957', at3);
  assert.strictEqual(o.merchant, '아성다이소'); assert.strictEqual(paymentMethod(o), '체크카드');
  console.log('스타뱅킹 ok');
}
// 고정지출 미납 체크: 1월 시트 O~R 실제 모양
{
  const { unpaidFixed_ } = require('../apps-script/Code.gs');
  const rows = [['', '', '', ''], ['', '', '', ''], ['■ 고정지출 체크리스트 (미납 12건)', '', '', ''], ['고정지출', '납부금액', '납부일', '상태'],
    ['아파트 대출금', '', '20일', ''], ['아파트 관리비', 250000, '16일', '납부'], ['김도훈 보험료(AIA)', '', '10일', ''],
    ['', '', '', ''], ['합계', '', '', '']];
  while (rows.length < 40) rows.push(['', '', '', '']);
  const sh = { getRange: () => ({ getValues: () => rows }) };
  assert.deepStrictEqual(unpaidFixed_(sh, (d) => d === 20).map((x) => x.item), ['아파트 대출금']);
  assert.deepStrictEqual(unpaidFixed_(sh, () => true).map((x) => x.item), ['아파트 대출금', '김도훈 보험료(AIA)']); // 납부한 관리비 제외
  console.log('미납 체크 ok');
}
// 경조사 탭 자동 기록 대상 판정 + 빈 행 찾기
{
  const { isEventTx_, eventEmptyRow_ } = require('../apps-script/Code.gs');
  assert.strictEqual(isEventTx_({ direction: 'out', merchant: '정미희' }, '경조사·선물'), true);
  assert.strictEqual(isEventTx_({ direction: 'out', merchant: '컬쳐랜드 기프트카드' }, '경조사·선물'), false);
  assert.strictEqual(isEventTx_({ direction: 'in', merchant: '정미희' }, '경조사·선물'), false);
  assert.strictEqual(isEventTx_({ direction: 'out', merchant: '이마트' }, '생활용품'), false);
  assert.strictEqual(eventEmptyRow_([[new Date(), '정미희'], ['', '']], 7), 8);
  assert.strictEqual(eventEmptyRow_([[1, 'a']], 7), -1);
  console.log('경조사 자동 기록 ok');
}
// 12/20~12/29 실제 알림으로 추가한 규칙
{
  const m = require('../apps-script/Code.gs');
  const at = new Date(2027, 0, 5, 10, 0);
  const kb = (mer, dir = '출금', amt = '10,000') => m.parseKbMessage('[Web발신]\n[KB]01/05 11:12\n613802**867\n' + mer + '\n' + dir + '\n' + amt + '\n잔액466,219', at);
  const cat = (t) => m.classify(t).category;
  assert.strictEqual(cat(kb('써브웨이평택고덕에')), '외식·배달');
  assert.strictEqual(cat(kb('지에스25고덕레이크')), '카페·간식');
  assert.strictEqual(cat(kb('11월2차출장여', '입금')), '수당');
  assert.strictEqual(cat(kb('보수방호활동', '입금')), '수당');
  assert.strictEqual(cat(kb('NICE(주차장)')), '교통·차량');
  assert.strictEqual(cat(kb('토이킹덤스타필드')), '육아·생활용품');
  const loc = (mer) => m.parseLocalCurrency('결제 완료 5,000원\n' + mer + '\r\n평택사랑상품권추가형인센티브 100원\r\n평택사랑카드 총 보유 잔액 1,000원', at);
  assert.strictEqual(cat(loc('그라운드 카페')), '카페·간식');
  assert.strictEqual(cat(loc('키즈카페 뛰뛰')), '문화·여가');
  assert.strictEqual(cat(loc('과일픽 평택고덕점')), '식비(장보기)');
  assert.strictEqual(cat(loc('또또꼬마김밥 평택고덕점')), '외식·배달');
  const pb = m.parseLocalCurrency('결제 완료 69,000원\n역북집 고덕점\r\n평택시_페이백 이벤트(사회 10,000원\r\n평택사랑카드 총 보유 잔액 300,605원', at);
  assert.strictEqual(pb.incentive, 10000);
  const sb = m.parseKbMessage('출금 23,000원\n김*낭님 01/05 13:01 746702-**-***231 우아한형제들 체크카드출금 23,000 잔액182,667', at);
  assert.strictEqual(cat(sb), '외식·배달'); assert.strictEqual(m.paymentMethod(sb), '체크카드');
  const loan = m.parseKbMessage('출금 948,290원\n김*낭님 01/05 10:36 746702-**-***231 610909011626 기일출금 948,290 잔액205,667', at);
  assert.strictEqual(loan.merchant, '기일출금'); assert.strictEqual(m.paymentMethod(loan), '계좌이체');
  const cms = m.parseKbMessage('출금 80,000원\n김*낭님 01/05 19:42 746702-**-***231 KB손19512 공동CMS출  80,000 잔액80,667', at);
  assert.strictEqual(m.paymentMethod(cms), '계좌이체');
  assert.strictEqual(m.parseKbMessage('대출 안내\n김*낭  님 610909-**-***699 계좌 12 월 21 일 기준  납부예정원리금  안내입니다', at), null);
  assert.strictEqual(cat(loc('배스킨라빈스 평택고덕에듀타운점')), '카페·간식');
  assert.strictEqual(cat(loc('플레이월드 평택점')), '문화·여가');
  assert.strictEqual(cat(loc('돈필살 고덕점')), '외식·배달');
  assert.strictEqual(m.parseKbMessage('[Web발신] KB국민체크7030 승인\n김*훈\n74,970원 12/28\nSK텔레콤-자동납부', at), null);
  assert.strictEqual(cat(kb('평택송탄(김도훈)')), '교통·차량');   // 자동차세
  assert.strictEqual(cat(kb('경기평택시(김정')), '교통·차량');
  assert.strictEqual(cat(loc('사과당 평택고덕점')), '카페·간식');
  assert.strictEqual(cat(loc('플레이레고&비즈')), '문화·여가');
  assert.deepStrictEqual(m.classify(loan), { kind: 'fixed', item: '아파트 대출금' });
  assert.strictEqual(m.classify(cms).kind, 'review');
  console.log('12월 말 규칙 ok');
}
process.exit(pass === cases.length ? 0 : 1);
