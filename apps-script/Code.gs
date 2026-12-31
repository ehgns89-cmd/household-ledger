/**
 * KB국민은행 입출금 문자/알림 → '2027 가계부' 자동 입력 웹훅
 *
 * 흐름: 안드로이드(MacroDroid) → 이 웹앱(GET/POST) → 파싱 → 분류
 *   - 분류 확정  → 해당 월 시트 A~G열 다음 빈 행에 입력 (C열 수식은 건드리지 않음)
 *   - 고정지출   → 월 시트 '고정지출 체크리스트'(O~R) 납부금액·상태 입력
 *   - 제외 대상  → '문자수신' 로그에만 기록
 *   - 확인 필요  → '문자수신' 로그에 '대기'로 기록 → 대분류 채우고 메뉴에서 반영
 *
 * 설치 방법은 docs/sms-연동-가이드.md 참고.
 */

var CONFIG = {
  YEAR: 2027,               // 이 파일이 담당하는 연도. 다른 연도 거래는 로그에만 남김
  LOG_SHEET: '문자수신',
  MEMO_TAG: '자동(문자)',
  MAX_SCAN_ROWS: 700,       // 월 시트 입력 가능 행(600건) + 여유
  LOCAL_MIN_AMOUNT: 1000,   // 지역화폐 이 금액 이하는 가계부에 안 넣음
  EVENT_SHEET: '경조사',    // 경조사·선물로 보낸 돈을 이 탭 M~Q(2027 보낸 기록)에 자동 기록
  EVENT_START_ROW: 7,
  NOTIFY_TO: '',            // 알림 받을 메일(쉼표로 여러 명). 비우면 스크립트 주인 Gmail
};

// ───────────────────────── 규칙 (household-ledger 스킬과 동일하게 유지) ─────────────────────────

var EXCLUDE_RULES = [
  { test: function (t) { return t.merchant === '김도훈'; }, reason: '본인 이체' },
  { test: function (t) { return /NH농협카드|KB카드|삼성카드/.test(t.merchant + ' ' + t.methodWord); }, reason: '카드대금(개별 내역으로 집계)' },
  { test: function (t) { return t.direction === 'in' && /평택사랑카드/.test(t.merchant); }, reason: '가족 간 이동' },
  { test: function (t) { return t.source !== '지역화폐' && t.direction === 'out' && /평택사랑|지역화폐/.test(t.merchant); }, reason: '지역화폐 충전(사용 알림으로 집계)' },
  { test: function (t) { return /김선낭/.test(t.merchant); }, reason: '가족 간 이동' },
  { test: function (t) { return t.amount === 0; }, reason: '0원' },
];

// 고정지출: 출금일 때만. item = 월 시트 O열 이름
var FIXED_RULES = [
  { re: /호반써밋/, item: '아파트 관리비' },
  { re: /SK텔레콤|SKT/, item: '핸드폰' },
  { re: /(LGU\+|LG유플러스).*(인터넷|TV)/, item: '통신비(인터넷·TV)' },
  { re: /LGU\+|LG유플러스/, item: '핸드폰' },
  { re: /DB손/, item: '김도훈 보험료(DB)' },
  { re: /AIA/, item: '김도훈 보험료(AIA)' },
  { re: /기일출금/, item: '아파트 대출금' },   // 배우자 통장 대출 원리금 자동출금 (2026-12-21 확인)
];

var INCOME_RULES = [
  { re: /급여/, cat: '급여' },
  { re: /복지카드대금/, cat: '수당' },
  { re: /출장여|방호활동/, cat: '수당' },             // 출장여비·보수방호활동비 (2026-12 확인)
  { re: /DB손보|DB손|이자|저축예금|KB체크할인|네이버페이 ?포인트/, cat: '기타수입' },
];

var EXPENSE_RULES = [
  { re: /롯데슈퍼|트레이더스|지에스더프레시|GS더프레시|김프로축산|현대농산|100원딜|과일|농협경제지주|하나로마트/, cat: '식비(장보기)' },
  { re: /양꼬치|노브랜드버거|우이락|미스진햄버거|미스리햄버거|버거킹|해장국|김네집|역북집|안주일체|홀딱반한닭|칼국수|곰탕|파주옥|불닭발|엽기|떡볶이|버거|배달의민족|식당|119안전센터|반송119|써브웨이|우아한형제들|김밥|돈필살/, cat: '외식·배달' },
  { re: /메가MGC|메가엠지씨|투썸|빙과|CU|씨유|KOCES|땅콩빵|이디야|빽다방|스타벅스|커피|(?<!키즈)카페|파리바게뜨|떡|요거빙|지에스25|GS25|배스킨라빈스|사과당/, cat: '카페·간식' },
  { re: /올리브영|크린토피아/, cat: '의류·미용' },
  { re: /다이소|토이빌리지|토이킹덤/, cat: '육아·생활용품' },
  { re: /평송|LPG|충전소|주유소|택시|도로공사|서해안고속도로|경기고속도로|모비스몰|GSPay|GS페이|주차|(?:평택송탄|평택시)\(/, cat: '교통·차량' },
  { re: /클래스어뮤즈먼트|스타필드|월드킹|엔터핏|T ?우주|피시랜드|티켓|키즈카페|플레이월드|플레이레고/, cat: '문화·여가' },
  { re: /약국|의원|소아청소년과/, cat: '의료·건강' },
  { re: /기프트카드|교환권/, cat: '경조사·선물' },
  { re: /e-제너두|입출통지|승인안내|UMS수수료|올댓쇼핑/, cat: '기타지출' },
];

// ───────────────────────── 파싱 ─────────────────────────

/**
 * KB 문자/앱알림 본문을 거래 객체로 변환. 실패 시 null.
 * 형식이 조금씩 달라도 동작하도록 '토큰 제거' 방식으로 사용처를 남긴다.
 */
function parseKbMessage(text, receivedAt) {
  if (!text) return null;
  var raw = String(text);
  // NFKC: 전각 ＬＧＵ＋７７４９ → LGU+7749
  var s = raw.normalize('NFKC').replace(/\r/g, '').replace(/\[Web발신\]/g, ' ');

  var now = receivedAt ? new Date(receivedAt) : new Date();
  var dt = s.match(/(\d{1,2})\/(\d{1,2})\s*(\d{1,2}):(\d{2})/);
  var month, day, hour, minute, year = now.getFullYear();
  if (dt) {
    month = +dt[1]; day = +dt[2]; hour = +dt[3]; minute = +dt[4];
    if (month === 12 && now.getMonth() === 0) year -= 1; // 1월 초에 받은 12월 거래
  } else if (/(입금|출금)\s*[\d,]+\s*원/.test(s)) {
    // KB스타뱅킹 앱 푸시: 시각이 없음 → 수신 시각 사용
    month = now.getMonth() + 1; day = now.getDate(); hour = now.getHours(); minute = now.getMinutes();
    dt = [''];
  } else {
    return null;
  }

  var isCancel = /취소/.test(s);
  var direction = null;
  var methodWord = '';
  var mw = s.match(/(\S*?)(입금|출금)/);
  if (mw) { direction = mw[2] === '입금' ? 'in' : 'out'; methodWord = mw[0]; }
  // 스타뱅킹 푸시 본문의 거래 방식(체크카드출금·기일출금·전자금융입금…)이 더 정확
  var pm = s.match(/(\S+?)(입금|출금)\s+[\d,]+\s+잔액/);
  if (pm) { direction = pm[2] === '입금' ? 'in' : 'out'; methodWord = pm[1] + pm[2]; }
  else if (/승인|결제|사용/.test(s)) { direction = 'out'; methodWord = '체크카드승인'; }
  if (!direction) return null;

  // 숫자 섞인 잡음 제거
  var body = s
    .replace(dt[0], ' ')
    .replace(/\d+-[\d*]+-[\d*]+/g, ' ')    // 계좌번호 746702-**-***231
    .replace(/잔액\s*[\d,]+\s*원?/g, ' ')
    .replace(/누적\s*[\d,]+\s*원?/g, ' ')
    .replace(/\d+\*+\d+/g, ' ')            // 계좌번호 123456**789
    .replace(/\[[^\]]*\]/g, ' ');          // [KB] 등

  var am = body.match(/(?:입금|출금|승인|결제|취소)\s*([\d,]+)\s*원?/) ||
           body.match(/(?:^|\s)(\d{1,3}(?:,\d{3})+|\d+)\s*원/) ||
           body.match(/(?:^|\n)\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(?:\n|$)/);
  if (!am) return null;
  var amount = +am[1].replace(/,/g, '');

  var merchant = body
    .replace(am[0], ' ')
    .replace(/(^|\s)(?:KB국민(?:은행|체크|카드)?|국민은행|KB스타뱅킹|KB)(?=\s|$)/g, ' ')
    .replace(/KB국민(?:체크|카드)\(?\d*\)?/g, ' ')  // 카드 승인 문자: KB국민체크7019
    .replace(/고객명|승인시각|이용시각|거래시각/g, ' ')
    .replace(/\S*(입금|출금)/g, ' ')
    .replace(/체크카드|승인|일시불|결제|취소|사용/g, ' ')
    .replace(/[가-힣]\*[가-힣]+님?/g, ' ')  // 김*훈 같은 마스킹 이름
    .replace(/(^|\s)[\d,]+원?(?=\s|$)/g, ' ') // 스타뱅킹 푸시: 제목·본문에 금액이 두 번 → 남은 숫자 덩어리 제거
    .replace(/\s+/g, ' ')
    .trim();
  if (!merchant && pm) merchant = methodWord; // 대출 기일출금처럼 사용처가 계좌번호뿐인 경우

  return {
    raw: raw,
    year: year, month: month, day: day, hour: hour, minute: minute,
    direction: direction,
    amount: amount,
    isCancel: isCancel,
    methodWord: methodWord,
    merchant: merchant,
  };
}

/**
 * 경기지역화폐(평택사랑카드) 앱 알림. 지역화폐가 아니거나 실패 시 null.
 *   제목: 결제 완료 20,000원   (금액은 제목에만 있음 → MacroDroid title 파라미터 필수)
 *   본문: 전라도손칼국수 / 평택사랑상품권추가형인센티브 1,482원 / 평택사랑카드 총 보유 잔액 431,495원
 * 알림엔 시각이 없어서 수신 시각을 거래 시각으로 씀.
 */
function parseLocalCurrency(text, receivedAt) {
  if (!text) return null;
  var raw = String(text);
  var s = raw.normalize('NFKC').replace(/\r/g, '').replace(/\{[a-z_]+\}/g, ' '); // 안 바뀐 매직텍스트 제거
  if (!/평택사랑|지역화폐|인센티브/.test(s)) return null;

  var head = s.match(/(결제|사용)\s*(완료|취소)\s*([\d,]+)\s*원/) || s.match(/(결제|사용)?\s*(취소)\s*([\d,]+)\s*원/);
  if (!head) return null;
  var amount = +head[3].replace(/,/g, '');
  var isCancel = head[2] === '취소';

  var lines = s.replace(head[0], '\n').split('\n').map(function (l) { return l.trim(); }).filter(function (l) {
    return l && !/인센티브|잔액|평택사랑|지역화폐|결제\s*(완료|취소)/.test(l);
  });
  var merchant = lines.length ? lines[0] : '';
  if (!merchant) return null;

  var inc = s.match(/인센티브\s*([\d,]+)\s*원/) || s.match(/페이백[^\d\n]*([\d,]+)\s*원/); // 평택시 페이백 이벤트도 혜택으로
  var now = receivedAt ? new Date(receivedAt) : new Date();
  return {
    raw: raw, source: '지역화폐',
    year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(),
    hour: now.getHours(), minute: now.getMinutes(),
    direction: 'out', amount: amount, isCancel: isCancel,
    methodWord: '지역화폐', merchant: merchant,
    incentive: inc ? +inc[1].replace(/,/g, '') : 0,
  };
}

// ───────────────────────── 분류 ─────────────────────────

function paymentMethod(t) {
  if (t.source === '지역화폐') return '기타'; // 설정 E열 목록(검증)에 지역화폐가 없어서 기타 + 메모로 구분
  if (t.direction === 'in') return '계좌이체';
  if (/카카오페이|카카오|배달의민족/.test(t.merchant)) return '간편결제';
  if (/119안전센터|반송119/.test(t.merchant)) return '계좌이체'; // 회사식당 식비: 2027년부터 계좌 입금
  if (/CMS|FBS|기일출금|자동이체/.test(t.merchant + ' ' + t.methodWord)) return '계좌이체'; // 보험 CMS·카드대금 FBS·대출 기일출금
  if (/체크카드|현금IC|승인/.test(t.methodWord)) return '체크카드';
  // 실제 KB 체크카드 결제 문자는 '출금'만 찍힘 (2026-12-08 확인). 사람 이름이 아니면 카드 결제로 본다.
  if (t.methodWord === '출금' && (matchesExpense_(t.merchant) || !/^[가-힣]{2,3}$/.test(t.merchant))) return '체크카드';
  return '계좌이체'; // 스마트출금·지로·CMS·FBS 등 통장 출금
}

function matchesExpense_(m) {
  for (var i = 0; i < EXPENSE_RULES.length; i++) if (EXPENSE_RULES[i].re.test(m)) return true;
  return false;
}

/**
 * 결과 kind: 'entry' | 'fixed' | 'exclude' | 'review'
 */
function classify(t) {
  for (var i = 0; i < EXCLUDE_RULES.length; i++) {
    if (EXCLUDE_RULES[i].test(t)) return { kind: 'exclude', reason: EXCLUDE_RULES[i].reason };
  }
  if (t.direction === 'out') {
    for (var f = 0; f < FIXED_RULES.length; f++) {
      if (FIXED_RULES[f].re.test(t.merchant)) return { kind: 'fixed', item: FIXED_RULES[f].item };
    }
  }
  var rules = t.direction === 'in' && !t.isCancel ? INCOME_RULES : EXPENSE_RULES;
  for (var r = 0; r < rules.length; r++) {
    if (rules[r].re.test(t.merchant)) return { kind: 'entry', category: rules[r].cat };
  }
  if (/KB손/.test(t.merchant)) return { kind: 'review', reason: '배우자 보험료 추정 (고정지출 항목 확인)' };
  if (/^[가-힣]{2,4}$/.test(t.merchant)) return { kind: 'review', reason: '개인 송금/입금 추정 (보통 제외)' };
  if (/쿠팡|네이버페이/.test(t.merchant)) return { kind: 'review', reason: '상품명 보고 판단' };
  return { kind: 'review', reason: '규칙에 없는 사용처' };
}

/** 월 시트에 넣을 금액: 지출은 양수, 환불(취소)은 음수. 수입은 양수. */
function signedAmount(t) {
  return t.isCancel ? -t.amount : t.amount;
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function txKey(t) {
  return [t.year, pad2(t.month), pad2(t.day), pad2(t.hour) + pad2(t.minute), t.direction, t.amount, t.merchant].join('|');
}

// ───────────────────────── 웹훅 진입점 ─────────────────────────

function doGet(e) { return handle_(e); }
function doPost(e) { return handle_(e); }

function handle_(e) {
  var p = (e && e.parameter) || {};
  if (e && e.postData && e.postData.type === 'application/json') {
    try { var j = JSON.parse(e.postData.contents); for (var k in j) p[k] = j[k]; } catch (err) {}
  }
  var token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || p.token !== token) return json_({ ok: false, error: 'unauthorized' });

  var text = p.text || '';
  if (p.title) text = p.title + '\n' + text;

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var who = String(p.who || '').trim().slice(0, 10); // 보낸 폰 구분 (예: 배우자). 없으면 빈칸
    return json_(ingest_(text, new Date(), who));
  } finally {
    lock.releaseLock();
  }
}

function ingest_(text, receivedAt, who) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var log = getLogSheet_(ss);
  var t = parseLocalCurrency(text, receivedAt) || parseKbMessage(text, receivedAt);
  if (t) t.who = who || '';

  if (!t && /\(광고\)/.test(text)) return { ok: true, status: '광고무시' }; // 광고 문자는 기록 안 함
  if (!t && /결제\s*실패/.test(text)) return { ok: true, status: '결제실패무시' }; // 지역화폐 미지원 매장 등
  if (!t && /안내|명세서|결제금액|시황/.test(text)) return { ok: true, status: '안내무시' }; // 대출·환율 안내, 카드 명세서 등
  if (!t && /승인/.test(text)) return { ok: true, status: '카드승인무시' }; // 시각 없는 카드 승인 문자: 같은 건이 통장 출금 문자로 들어옴
  if (!t) {
    appendLog_(log, receivedAt, { who: who || '' }, '파싱실패', '', text);
    return { ok: true, status: '파싱실패' };
  }
  var key = txKey(t);
  var dup = isDuplicate_(log, key);
  if (dup === 'exact') return { ok: true, status: '중복' };
  if (dup === 'similar') {
    appendLog_(log, receivedAt, t, '중복의심', '같은 결제 문자가 이미 들어옴 (다르면 I열에 대분류 입력)', text, key);
    if (t.year === CONFIG.YEAR) notifyPending_(t, '중복 의심 (같은 결제가 두 번 들어온 것 같음)');
    return { ok: true, status: '중복의심' };
  }

  if (t.year !== CONFIG.YEAR) {
    appendLog_(log, receivedAt, t, '연도불일치', CONFIG.YEAR + '년 거래만 입력', text, key);
    return { ok: true, status: '연도불일치' };
  }

  var c = classify(t);
  if (t.source === '지역화폐' && t.amount <= CONFIG.LOCAL_MIN_AMOUNT) c = { kind: 'exclude', reason: CONFIG.LOCAL_MIN_AMOUNT + '원 이하 지역화폐' };
  if (c.kind === 'exclude') {
    appendLog_(log, receivedAt, t, '제외', c.reason, text, key);
  } else if (c.kind === 'fixed') {
    addFixedPayment_(ss, t, c.item);
    appendLog_(log, receivedAt, t, '고정지출', c.item, text, key);
  } else if (c.kind === 'entry') {
    writeEntry_(ss, t, c.category);
    addEvent_(ss, t, c.category);
    appendLog_(log, receivedAt, t, '입력', c.category, text, key);
  } else {
    appendLog_(log, receivedAt, t, '대기', c.reason, text, key);
    notifyPending_(t, c.reason);
  }
  return { ok: true, status: c.kind, merchant: t.merchant, amount: t.amount };
}

// ───────────────────────── 시트 쓰기 ─────────────────────────

function monthSheet_(ss, month) {
  var sh = ss.getSheetByName(month + '월');
  if (!sh) throw new Error(month + '월 시트를 찾을 수 없습니다');
  return sh;
}

/** A1:A6에서 '날짜' 헤더 행을 찾아 데이터 시작 행 반환 */
function dataStartRow_(sh) {
  var a = sh.getRange(1, 1, 6, 1).getValues();
  for (var i = 0; i < a.length; i++) if (String(a[i][0]).trim() === '날짜') return i + 2;
  return 5;
}

/** A·B·D·F가 모두 빈 첫 행 (C는 수식, H 이후는 요약표라 appendRow 사용 불가) */
function nextEmptyRow_(sh) {
  var start = dataStartRow_(sh);
  var n = CONFIG.MAX_SCAN_ROWS;
  var v = sh.getRange(start, 1, n, 6).getValues();
  for (var i = 0; i < v.length; i++) {
    if (v[i][0] === '' && v[i][1] === '' && v[i][3] === '' && v[i][5] === '') return start + i;
  }
  throw new Error('월 시트에 빈 행이 없습니다');
}

function writeEntry_(ss, t, category) {
  var sh = monthSheet_(ss, t.month);
  var row = nextEmptyRow_(sh);
  var date = t.month * 100 + t.day; // 숫자 310 → 시트 서식이 '3월 10일'로 표시 (A열 검증: 숫자 301~331)
  sh.getRange(row, 1, 1, 2).setValues([[date, category]]);
  sh.getRange(row, 4, 1, 4).setValues([[t.merchant, paymentMethod(t), signedAmount(t), memoTag_(t)]]);
}

// ───────────────────────── 경조사 탭 자동 기록 ─────────────────────────

/** 경조사 탭 '2027 보낸 기록'(M~Q) 대상인지: 경조사·선물로 나간 돈, 기프트카드·교환권은 제외 */
function isEventTx_(t, category) {
  return category === '경조사·선물' && t.direction === 'out' && !/기프트카드|교환권/.test(t.merchant);
}

/** M열(날짜)·N열(이름)이 모두 빈 첫 행 번호. values는 M7부터 읽은 2차원 배열 */
function eventEmptyRow_(values, startRow) {
  for (var i = 0; i < values.length; i++) {
    if (values[i][0] === '' && values[i][1] === '') return startRow + i;
  }
  return -1;
}

function addEvent_(ss, t, category) {
  if (!isEventTx_(t, category)) return;
  try {
    var sh = ss.getSheetByName(CONFIG.EVENT_SHEET);
    if (!sh) return;
    var start = CONFIG.EVENT_START_ROW;
    var n = Math.max(sh.getMaxRows() - start + 1, 1);
    var row = eventEmptyRow_(sh.getRange(start, 13, n, 2).getValues(), start);
    if (row < 0) { sh.insertRowsAfter(sh.getMaxRows(), 50); row = start + n; }
    sh.getRange(row, 13, 1, 5).setValues([[new Date(t.year, t.month - 1, t.day), t.merchant, '', t.amount, memoTag_(t) + ' · 종류 선택']]);
  } catch (e) {}
}

/** 메모: 자동(문자) / 자동(문자·배우자) */
function memoTag_(t) {
  if (t.source === '지역화폐') {
    return '자동(지역화폐' + (t.who ? '·' + t.who : '') + ')' + (t.incentive ? ' 인센티브 ' + t.incentive.toLocaleString('en-US') + '원' : '');
  }
  return t.who ? '자동(문자·' + t.who + ')' : CONFIG.MEMO_TAG;
}

function addFixedPayment_(ss, t, item) {
  var sh = monthSheet_(ss, t.month);
  var v = sh.getRange(1, 15, 40, 1).getValues(); // O열
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][0]).trim() === item) {
      var cell = sh.getRange(i + 1, 16); // P 납부금액 (핸드폰 SKT+LGU+ 합산)
      var prev = Number(cell.getValue()) || 0;
      cell.setValue(prev + t.amount);
      sh.getRange(i + 1, 18).setValue('납부'); // R 상태
      return;
    }
  }
  throw new Error('고정지출 체크리스트에 "' + item + '" 항목이 없습니다');
}

// ───────────────────────── 로그 시트 ─────────────────────────

var LOG_HEADER = ['수신시각', '거래일', '시각', '구분', '사용처', '금액', '처리', '사유/대분류', '대분류(직접입력)', '원문', '키', '보낸폰'];

function getLogSheet_(ss) {
  var sh = ss.getSheetByName(CONFIG.LOG_SHEET);
  if (sh && sh.getRange(1, LOG_HEADER.length).getValue() === '') {
    sh.getRange(1, 1, 1, LOG_HEADER.length).setValues([LOG_HEADER]).setFontWeight('bold'); // 예전 시트에 열 추가
  }
  if (!sh) {
    sh = ss.insertSheet(CONFIG.LOG_SHEET);
    sh.getRange(1, 1, 1, LOG_HEADER.length).setValues([LOG_HEADER]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function appendLog_(sh, receivedAt, t, status, note, text, key) {
  var ok = t && t.month; // 파싱 실패면 t에 who만 있음
  sh.appendRow([
    receivedAt,
    ok ? t.year + '-' + pad2(t.month) + '-' + pad2(t.day) : '',
    ok ? pad2(t.hour) + ':' + pad2(t.minute) : '',
    ok ? (t.isCancel ? '취소' : (t.direction === 'in' ? '입금' : '출금')) : '',
    ok ? t.merchant : '',
    ok ? t.amount : '',
    status, note, '', text, key || '', (t && t.who) || '',
  ]);
}

/** 'exact' = 같은 문자 재수신, 'similar' = 형식만 다른 같은 결제(카드승인+통장출금 등), '' = 새 거래 */
function isDuplicate_(sh, key) {
  var last = sh.getLastRow();
  if (last < 2) return '';
  var from = Math.max(2, last - 300);
  var keys = sh.getRange(from, 11, last - from + 1, 1).getValues();
  var hit = '';
  for (var i = 0; i < keys.length; i++) {
    if (keys[i][0] === key) return 'exact';
    if (sameTx_(keys[i][0], key)) hit = 'similar';
  }
  return hit;
}

/** 같은 날·같은 금액·같은 방향, 3분 이내, 사용처 앞 4글자 일치 → 같은 결제로 본다 */
function sameTx_(a, b) {
  a = String(a || '').split('|'); b = String(b || '').split('|');
  if (a.length < 7 || b.length < 7) return false;
  if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] || a[4] !== b[4] || a[5] !== b[5]) return false;
  var mins = function (x) { return +x.slice(0, 2) * 60 + +x.slice(2, 4); };
  if (Math.abs(mins(a[3]) - mins(b[3])) > 3) return false;
  var head = function (m) { return m.replace(/\(주\)|주식회사|[\s*()]/g, '').slice(0, 4); };
  var ha = head(a.slice(6).join('|')), hb = head(b.slice(6).join('|'));
  return ha.length >= 2 && ha === hb;
}

// ───────────────────────── 메뉴: '대기' 건 반영 ─────────────────────────

function onOpen() {
  SpreadsheetApp.getUi().createMenu('문자 연동')
    .addItem('대기 건 반영 (I열 대분류 입력한 것만)', 'applyPending')
    .addItem('연결 테스트 토큰 보기', 'showToken')
    .addSeparator()
    .addItem('알림 켜기 (처음 1번)', 'setupAutomation')
    .addItem('고정지출 미납 알림 테스트 (1월 시트)', 'testFixedCheck')
    .addToUi();
}

function applyPending() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var log = getLogSheet_(ss);
  var last = log.getLastRow();
  if (last < 2) return;
  var rows = log.getRange(2, 1, last - 1, LOG_HEADER.length).getValues();
  var done = 0;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if ((r[6] !== '대기' && r[6] !== '중복의심') || !r[8]) continue;
    var cat = String(r[8]).trim();
    if (cat === '제외') { log.getRange(i + 2, 7).setValue('제외(수동)'); continue; }
    var t = parseLocalCurrency(r[9], r[0]) || parseKbMessage(r[9], r[0]);
    if (!t) continue;
    t.who = r[11] || '';
    writeEntry_(ss, t, cat);
    addEvent_(ss, t, cat);
    log.getRange(i + 2, 7).setValue('입력(수동)');
    done++;
  }
  SpreadsheetApp.getActive().toast(done + '건 반영했습니다');
}

function showToken() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TOKEN');
  if (!token) { token = Utilities.getUuid(); props.setProperty('TOKEN', token); }
  SpreadsheetApp.getUi().alert('MacroDroid에 넣을 토큰:\n\n' + token);
}

/** 편집기에서 실행: 2027년 3월 가짜 거래 1건을 3월 시트에 입력 (확인 후 그 행은 지우기) */
function testWrite() {
  var r = ingest_('[KB]03/10 14:32\n123456**789\n다이소\n체크카드출금\n3,000\n잔액1,000', new Date(2027, 2, 10, 15, 0));
  Logger.log(JSON.stringify(r));
}

// ───────────────────────── 메일 알림 ─────────────────────────

function notifyTo_() {
  return CONFIG.NOTIFY_TO || Session.getEffectiveUser().getEmail();
}

function sheetUrl_(sheetName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(sheetName);
  return ss.getUrl() + (sh ? '#gid=' + sh.getSheetId() : '');
}

/** 분류 안 된 거래('대기')가 생기면 바로 메일. 메일 실패해도 입력은 계속 */
function notifyPending_(t, reason) {
  try {
    var who = t.who ? ' (' + t.who + ')' : '';
    MailApp.sendEmail(notifyTo_(),
      '[가계부] 분류 필요: ' + t.merchant + ' ' + t.amount.toLocaleString('en-US') + '원' + who,
      t.month + '/' + t.day + ' ' + pad2(t.hour) + ':' + pad2(t.minute) + '  ' + t.merchant + '  ' +
      t.amount.toLocaleString('en-US') + '원' + who + '\n사유: ' + reason + '\n\n' +
      '문자수신 탭 I열에서 대분류를 고른 뒤, 메뉴 [문자 연동 → 대기 건 반영]을 누르세요.\n' + sheetUrl_(CONFIG.LOG_SHEET));
  } catch (err) { console.log('알림 메일 실패: ' + err); }
}

// ───────────────────────── 고정지출 미납 체크 ─────────────────────────

/** 월 시트 고정지출 체크리스트(O 항목, Q 납부일 'N일', R 상태)에서 납부일 지난 미납 항목 */
function unpaidFixed_(sh, dayLimit) {
  var v = sh.getRange(1, 15, 40, 4).getValues(); // O~R
  var start = -1;
  for (var i = 0; i < v.length; i++) if (String(v[i][0]).trim() === '고정지출') { start = i + 1; break; }
  if (start < 0) return [];
  var out = [];
  for (var j = start; j < v.length; j++) {
    var item = String(v[j][0]).trim();
    if (!item || item === '합계' || /^※/.test(item)) break;
    var due = parseInt(String(v[j][2]), 10);
    if (!due || String(v[j][3]).trim() === '납부') continue;
    if (dayLimit(due)) out.push({ item: item, due: due });
  }
  return out;
}

/** 매월 1일 아침 트리거: 지난달 체크리스트에서 '납부'가 없는 항목을 한 번에 메일 */
function monthlyFixedCheck() {
  var now = new Date();
  var prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  if (prev.getFullYear() !== CONFIG.YEAR) return;
  var month = prev.getMonth() + 1;
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(month + '월');
  if (!sh) return;
  var list = unpaidFixed_(sh, function () { return true; });
  if (list.length) sendUnpaidMail_(month, list);
}

/** 예전 매일 트리거가 남아 있어도 오류 안 나게 (알림 켜기를 다시 누르면 삭제됨) */
function dailyFixedCheck() {}

function sendUnpaidMail_(month, list) {
  var lines = list.map(function (x) { return '· ' + x.item + ' (납부일 ' + x.due + '일)'; }).join('\n');
  MailApp.sendEmail(notifyTo_(), '[가계부] ' + month + '월 고정지출 미납 확인 ' + list.length + '건',
    month + '월 고정지출 체크리스트에 \'납부\'가 없는 항목입니다.\n\n' + lines + '\n\n' +
    '이미 냈다면 ' + month + '월 시트 고정지출 체크리스트에 납부금액과 상태(납부)를 적어주세요.\n' + sheetUrl_(month + '월'));
}

/** 메뉴에서 1번 실행: 권한 승인 + 매월 1일 오전 8시 지난달 미납 체크 트리거 + 확인 메일 */
function setupAutomation() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    var h = tr.getHandlerFunction();
    if (h === 'dailyFixedCheck' || h === 'monthlyFixedCheck') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('monthlyFixedCheck').timeBased().onMonthDay(1).atHour(8).create();
  MailApp.sendEmail(notifyTo_(), '[가계부] 알림 설정 완료',
    '이 메일이 보이면 알림이 정상입니다.\n· 분류 필요(대기) 거래: 들어오는 즉시\n· 고정지출 미납: 매월 1일 오전 8~9시, 지난달 미납 항목을 한 번에');
  try { SpreadsheetApp.getActive().toast('알림 설정 완료. 메일함을 확인하세요.'); } catch (e) {}
}

/** 1월 시트로 미납 메일 미리보기 (날짜 상관없이 1월 미납 전체) */
function testFixedCheck() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('1월');
  var list = unpaidFixed_(sh, function () { return true; });
  if (list.length) sendUnpaidMail_(1, list);
  try { SpreadsheetApp.getActive().toast('1월 미납 ' + list.length + '건 테스트 메일 발송'); } catch (e) {}
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// Node 테스트용 (Apps Script에서는 무시됨)
if (typeof module !== 'undefined') {
  module.exports = { isEventTx_: isEventTx_, eventEmptyRow_: eventEmptyRow_, unpaidFixed_: unpaidFixed_, sameTx_: sameTx_, parseLocalCurrency: parseLocalCurrency, memoTag_: memoTag_, parseKbMessage: parseKbMessage, classify: classify, paymentMethod: paymentMethod, signedAmount: signedAmount };
}
