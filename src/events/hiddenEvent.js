// /src/events/hiddenEvent.js
// 히든 이벤트 계산/정규화 유틸
// - 개인: 참가자가 비밀 상대를 1명 선택, 조 차이에 따른 추가 G핸디를 본인에게만 ± 적용
// - 포볼: 운영자가 A/B 그룹 조합 기준으로 2인 1팀을 무작위 배정, 공개 전까지 참가자에게 비공개

import { getParticipantGroupNo } from './pickLineup';

export function defaultHiddenEventParams() {
  return {
    mode: 'personal', // personal | fourball
    fourballMode: 'random', // random | self | select
    revealed: false,
    handicapSteps: {
      '1-2': 3,
      '2-3': 3,
      '3-4': 3,
      same: 0,
    },
    pairGroups: {
      A: [1, 2],
      B: [3, 4],
    },
    // 포볼 A/B 구성 기준: group(기존 조 기준) | participant(운영자 참가자 직접 지정)
    pairGroupMode: 'group',
    pairParticipantGroups: {
      A: [],
      B: [],
    },
    selectionLocked: false,
    personalPoints: {
      win: 1,
      lose: 0,
      draw: 0.5,
      mutual: 0,
      upward: 1,
      downward: 1,
    },
    // 포볼 점수 방식: rank(순위점수) | converted(환산점수)
    pointType: 'rank',
    // 포볼 참가자 버튼 무작위 2인팀에서 어느 그룹이 포볼선택 버튼을 누를 수 있는지
    // - A | B | both (기본 A: 기존 안내 문구/운영 흐름 유지)
    selfPickSide: 'A',
    // 포볼 지목전에서 내 조를 제외한 참가자만 후보로 노출(기본 체크)
    excludeSameGroupTargets: true,
    // 개인 1대1에서 같은 조 참가자만 상대 후보로 허용
    sameGroupOnly: false,
    sameGroupTargetOnly: false,
    sameGroupTargetsOnly: false,
    onlySameGroup: false,
    sameGroup: false,
    targetScope: 'all', // all | sameGroup
    // 개인 1대1에서 상대방별 지목받는 횟수 제한
    // - targetLimitMode: unlimited | personal
    // - targetLimits: { [participantId]: number }
    targetLimitMode: 'unlimited',
    targetLimits: {},
    handicapOverrides: {},
    // 히든이벤트 전용: 같은 2인팀이 되면 안 되는 참가자 페어 (STEP4 방조정과 별개)
    hiddenForbiddenPairs: [],
  };
}

function clampGroupNo(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 && n <= 4 ? n : NaN;
}

function normalizeStepValue(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function normalizePointValue(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeHiddenPersonalPoints(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  return {
    win: normalizePointValue(src.win ?? src.winPoint ?? src.winner ?? src.WIN, 1),
    lose: normalizePointValue(src.lose ?? src.losePoint ?? src.loser ?? src.LOSE, 0),
    draw: normalizePointValue(src.draw ?? src.drawPoint ?? src.tie ?? src.DRAW, 0.5),
    mutual: normalizePointValue(src.mutual ?? src.mutualPoint ?? src.match ?? src.MUTUAL, 0),
    upward: normalizePointValue(src.upward ?? src.upwardPoint ?? src.upSelect ?? src.upper ?? src.UPWARD, 1),
    downward: normalizePointValue(src.downward ?? src.downwardPoint ?? src.downSelect ?? src.lower ?? src.DOWNWARD, 1),
  };
}

function normalizeHiddenHandicapOverrides(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const out = {};
  Object.entries(src).forEach(([key, value]) => {
    const n = Number(value);
    if (String(key || '') && Number.isFinite(n)) out[String(key)] = n;
  });
  return out;
}

function normalizeHiddenTargetLimits(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const out = {};
  Object.entries(src).forEach(([key, value]) => {
    const n = Number(value);
    if (String(key || '') && Number.isFinite(n) && n >= 0) out[String(key)] = Math.floor(n);
  });
  return out;
}

function getHiddenParticipantHandicap(participant, params) {
  const cfg = normalizeHiddenEventParams(params);
  const pid = String(participant?.id ?? '');
  if (pid && Object.prototype.hasOwnProperty.call(cfg.handicapOverrides || {}, pid)) {
    const n = Number(cfg.handicapOverrides[pid]);
    if (Number.isFinite(n)) return n;
  }
  return Number(participant?.handicap ?? 0) || 0;
}

export function normalizeHiddenHandicapSteps(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  return {
    '1-2': normalizeStepValue(src['1-2'] ?? src['1_2'] ?? src.g12 ?? src.step12 ?? 3),
    '2-3': normalizeStepValue(src['2-3'] ?? src['2_3'] ?? src.g23 ?? src.step23 ?? 3),
    '3-4': normalizeStepValue(src['3-4'] ?? src['3_4'] ?? src.g34 ?? src.step34 ?? 3),
    same: normalizeStepValue(src.same ?? src.sameGroup ?? src['same-group'] ?? src.sameStep ?? 0),
  };
}

export function normalizeHiddenPairParticipantGroups(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const normalizeIds = (value) => Array.from(new Set((Array.isArray(value) ? value : [])
    .map((id) => String(id ?? '').trim())
    .filter(Boolean)));

  const A = normalizeIds(src.A || src.a || src.groupA || src.teamA || src.sideA);
  const aSet = new Set(A);
  const B = normalizeIds(src.B || src.b || src.groupB || src.teamB || src.sideB)
    .filter((id) => !aSet.has(id));
  return { A, B };
}

function getHiddenFourballSideFromConfig(participant, cfg) {
  const pid = String(participant?.id ?? '').trim();
  if (!pid) return '';

  if (cfg?.pairGroupMode === 'participant') {
    const direct = cfg?.pairParticipantGroups || { A: [], B: [] };
    if ((direct.A || []).map(String).includes(pid)) return 'A';
    if ((direct.B || []).map(String).includes(pid)) return 'B';
    return '';
  }

  const g = clampGroupNo(getParticipantGroupNo(participant));
  if (cfg?.pairGroups?.A?.includes(g)) return 'A';
  if (cfg?.pairGroups?.B?.includes(g)) return 'B';
  return '';
}

export function getHiddenFourballSide(participant, params = {}) {
  const cfg = normalizeHiddenEventParams(params);
  return getHiddenFourballSideFromConfig(participant, cfg);
}

export function getHiddenFourballGroupStatus(participants = [], params = {}) {
  const cfg = normalizeHiddenEventParams(params);
  const safeParticipants = Array.isArray(participants) ? participants : [];
  const A = [];
  const B = [];
  const unassigned = [];

  safeParticipants.forEach((p) => {
    const side = getHiddenFourballSideFromConfig(p, cfg);
    if (side === 'A') A.push(p);
    else if (side === 'B') B.push(p);
    else unassigned.push(p);
  });

  return {
    mode: cfg.pairGroupMode,
    A,
    B,
    unassigned,
    countA: A.length,
    countB: B.length,
    total: safeParticipants.length,
    isBalanced: A.length > 0 && A.length === B.length,
    isComplete: safeParticipants.length > 0 && unassigned.length === 0 && A.length === B.length,
  };
}

export function normalizeHiddenPairGroups(raw) {
  const def = defaultHiddenEventParams().pairGroups;
  const src = (raw && typeof raw === 'object') ? raw : {};
  const normalizeList = (value) => {
    const arr = Array.isArray(value) ? value : [];
    return Array.from(new Set(arr.map(clampGroupNo).filter(Number.isFinite))).sort((a, b) => a - b);
  };

  let A = normalizeList(src.A || src.a || src.groupA || src.teamA);
  let B = normalizeList(src.B || src.b || src.groupB || src.teamB);
  if (!A.length && !B.length) {
    A = [...def.A];
    B = [...def.B];
  } else if (A.length && !B.length) {
    B = [1, 2, 3, 4].filter((g) => !A.includes(g));
  } else if (!A.length && B.length) {
    A = [1, 2, 3, 4].filter((g) => !B.includes(g));
  }

  const aSet = new Set(A);
  B = B.filter((g) => !aSet.has(g));
  if (!A.length || !B.length) return { A: [...def.A], B: [...def.B] };
  return { A, B };
}

// Firestore 배열 안의 배열을 사용하지 않고 {a,b} 객체 배열로 저장합니다.
export function normalizeHiddenForbiddenPairs(raw, participants = null) {
  const ids = Array.isArray(participants) ? new Set(participants.map(p => String(p?.id ?? ''))) : null;
  const used = new Set();
  return (Array.isArray(raw) ? raw : []).reduce((out, item) => {
    const a = String(Array.isArray(item) ? item[0] : (item?.a ?? item?.id1 ?? '')).trim();
    const b = String(Array.isArray(item) ? item[1] : (item?.b ?? item?.id2 ?? '')).trim();
    if (!a || !b || a === b || (ids && (!ids.has(a) || !ids.has(b)))) return out;
    const [first, second] = [a,b].sort();
    const key = JSON.stringify([first, second]);
    if (used.has(key)) return out;
    used.add(key);
    out.push({ a:first, b:second });
    return out;
  }, []);
}

// 히든 포볼의 금지-페어는 A/B 반대 그룹끼리만 의미가 있습니다.
// 기존 조 기준과 운영자가 참가자를 직접 A/B에 지정한 경우 모두 같은 판정기를 사용합니다.
// 직접 2인팀 지목(select)도 A/B 참가자를 별도로 지정했다면 해당 A/B 소속을 검사합니다.
// A/B를 별도로 지정하지 않는 직접 지목은 기존 판정 방식을 유지합니다.
export function findHiddenForbiddenSameSidePair(rawPairs, participants = [], params = {}) {
  const cfg = normalizeHiddenEventParams(params);
  // 참가자를 직접 A/B로 지정한 이벤트에서는 지목 방식이라도 실제 A/B 소속을 검사합니다.
  // A/B 그룹을 쓰지 않는 '참가자 직접 2인팀 지목'은 기존 동작을 유지합니다.
  if (cfg.mode !== 'fourball' || (cfg.fourballMode === 'select' && cfg.pairGroupMode !== 'participant')) return null;
  const byId = new Map((Array.isArray(participants) ? participants : [])
    .map(p => [String(p?.id ?? ''), p]));
  for (const pair of normalizeHiddenForbiddenPairs(rawPairs, participants)) {
    const a = byId.get(pair.a);
    const b = byId.get(pair.b);
    if (!a || !b) continue;
    const firstSide = getHiddenFourballSideFromConfig(a, cfg);
    const secondSide = getHiddenFourballSideFromConfig(b, cfg);
    if (firstSide && firstSide === secondSide) return { ...pair, side: firstSide };
  }
  return null;
}

export function isHiddenForbiddenPair(params, firstId, secondId) {
  const a = String(firstId ?? '');
  const b = String(secondId ?? '');
  if (!a || !b) return false;
  return normalizeHiddenForbiddenPairs(params?.hiddenForbiddenPairs).some(p =>
    (p.a === a && p.b === b) || (p.a === b && p.b === a));
}

export function normalizeHiddenEventParams(raw) {
  const base = defaultHiddenEventParams();
  const src = (raw && typeof raw === 'object') ? raw : {};
  const rawMode = String(src.mode || 'personal');
  const mode = ['fourball', 'fourball-random', 'fourball-self', 'fourball-select'].includes(rawMode) ? 'fourball' : 'personal';
  let fourballMode = 'random';
  if (mode === 'fourball') {
    const rawFourballMode = String(src.fourballMode || src.assignMode || '').toLowerCase();
    if (rawFourballMode === 'select' || rawMode === 'fourball-select') fourballMode = 'select';
    else if (rawFourballMode === 'self' || rawMode === 'fourball-self') fourballMode = 'self';
    else fourballMode = 'random';
  }
  const pointType = ['converted', 'rank'].includes(src.pointType) ? src.pointType : base.pointType;
  const rawSelfPickSide = String(src.selfPickSide || src.selfPickerSide || src.pickSide || base.selfPickSide || 'A').toUpperCase();
  const selfPickSide = rawSelfPickSide === 'B' ? 'B' : (rawSelfPickSide === 'BOTH' || rawSelfPickSide === 'ALL' ? 'both' : 'A');
  const excludeSameGroupTargets = src.excludeSameGroupTargets === false || src.excludeOwnGroupTargets === false || src.allowSameGroupTargets === true ? false : true;
  const rawPairGroupMode = String(src.pairGroupMode || src.pairGroupSource || src.groupBuildMode || base.pairGroupMode || 'group').toLowerCase();
  const pairGroupMode = ['participant', 'manual', 'direct', 'custom'].includes(rawPairGroupMode) ? 'participant' : 'group';
  const pairParticipantGroups = normalizeHiddenPairParticipantGroups(src.pairParticipantGroups || src.participantPairGroups || src.manualPairGroups);
  return {
    ...base,
    ...src,
    mode,
    fourballMode,
    revealed: !!src.revealed,
    handicapSteps: normalizeHiddenHandicapSteps(src.handicapSteps),
    pairGroups: normalizeHiddenPairGroups(src.pairGroups),
    pairGroupMode,
    pairGroupSource: pairGroupMode,
    groupBuildMode: pairGroupMode,
    pairParticipantGroups,
    participantPairGroups: pairParticipantGroups,
    manualPairGroups: pairParticipantGroups,
    selectionLocked: !!(src.selectionLocked || src.locked),
    personalPoints: normalizeHiddenPersonalPoints(src.personalPoints || src.points),
    pointType,
    selfPickSide,
    selfPickerSide: selfPickSide,
    pickSide: selfPickSide,
    excludeSameGroupTargets,
    excludeOwnGroupTargets: excludeSameGroupTargets,
    allowSameGroupTargets: !excludeSameGroupTargets,
    sameGroupOnly: !!(src.sameGroupOnly || src.sameGroupTargetOnly || src.sameGroupTargetsOnly || src.onlySameGroup || src.sameGroup || String(src.targetScope || '').toLowerCase() === 'samegroup' || String(src.opponentScope || '').toLowerCase() === 'samegroup' || src.targetScope === '같은조' || src.opponentScope === '같은조'),
    sameGroupTargetOnly: !!(src.sameGroupOnly || src.sameGroupTargetOnly || src.sameGroupTargetsOnly || src.onlySameGroup || src.sameGroup || String(src.targetScope || '').toLowerCase() === 'samegroup' || String(src.opponentScope || '').toLowerCase() === 'samegroup' || src.targetScope === '같은조' || src.opponentScope === '같은조'),
    sameGroupTargetsOnly: !!(src.sameGroupOnly || src.sameGroupTargetOnly || src.sameGroupTargetsOnly || src.onlySameGroup || src.sameGroup || String(src.targetScope || '').toLowerCase() === 'samegroup' || String(src.opponentScope || '').toLowerCase() === 'samegroup' || src.targetScope === '같은조' || src.opponentScope === '같은조'),
    onlySameGroup: !!(src.sameGroupOnly || src.sameGroupTargetOnly || src.sameGroupTargetsOnly || src.onlySameGroup || src.sameGroup || String(src.targetScope || '').toLowerCase() === 'samegroup' || String(src.opponentScope || '').toLowerCase() === 'samegroup' || src.targetScope === '같은조' || src.opponentScope === '같은조'),
    sameGroup: !!(src.sameGroupOnly || src.sameGroupTargetOnly || src.sameGroupTargetsOnly || src.onlySameGroup || src.sameGroup || String(src.targetScope || '').toLowerCase() === 'samegroup' || String(src.opponentScope || '').toLowerCase() === 'samegroup' || src.targetScope === '같은조' || src.opponentScope === '같은조'),
    targetScope: (src.sameGroupOnly || src.sameGroupTargetOnly || src.sameGroupTargetsOnly || src.onlySameGroup || src.sameGroup || String(src.targetScope || '').toLowerCase() === 'samegroup' || String(src.opponentScope || '').toLowerCase() === 'samegroup' || src.targetScope === '같은조' || src.opponentScope === '같은조') ? 'sameGroup' : 'all',
    opponentScope: (src.sameGroupOnly || src.sameGroupTargetOnly || src.sameGroupTargetsOnly || src.onlySameGroup || src.sameGroup || String(src.targetScope || '').toLowerCase() === 'samegroup' || String(src.opponentScope || '').toLowerCase() === 'samegroup' || src.targetScope === '같은조' || src.opponentScope === '같은조') ? 'sameGroup' : 'all',
    targetLimitMode: (src.targetLimitMode === 'personal' || src.limitMode === 'personal') ? 'personal' : 'unlimited',
    targetLimits: normalizeHiddenTargetLimits(src.targetLimits || src.receiveLimits || src.targetReceiveLimits),
    handicapOverrides: normalizeHiddenHandicapOverrides(src.handicapOverrides),
    hiddenForbiddenPairs: normalizeHiddenForbiddenPairs(src.hiddenForbiddenPairs),
  };
}

export function getHiddenEventMetaText(params) {
  const cfg = normalizeHiddenEventParams(params);
  if (cfg.mode === 'fourball') {
    const method = cfg.fourballMode === 'select' ? '참가자 직접지목' : (cfg.fourballMode === 'self' ? '참가자 무작위배정' : '운영자 무작위');
    const groupText = cfg.fourballMode === 'select'
      ? ''
      : (cfg.pairGroupMode === 'participant'
        ? ` · A/B 참가자 직접지정`
        : ` · A그룹 ${cfg.pairGroups.A.join('+')}조 / B그룹 ${cfg.pairGroups.B.join('+')}조`);
    return `hidden-event · 포볼(${method})${groupText} · ${cfg.revealed ? '공개' : '비공개'} · ${cfg.selectionLocked ? '마감' : '진행중'}`;
  }
  return `hidden-event · 개인 1대1 · ${cfg.revealed ? '공개' : '비공개'} · ${cfg.selectionLocked ? '마감' : '진행중'}`;
}

export function getHiddenHandicapAdjustment(selector, opponent, params) {
  const cfg = normalizeHiddenEventParams(params);
  const from = clampGroupNo(getParticipantGroupNo(selector));
  const to = clampGroupNo(getParticipantGroupNo(opponent));
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return 0;

  const low = Math.min(from, to);
  const high = Math.max(from, to);
  let total = 0;
  for (let g = low; g < high; g += 1) {
    total += normalizeStepValue(cfg.handicapSteps[`${g}-${g + 1}`]);
  }

  // 높은 번호 조가 낮은 번호 조를 선택하면 본인 G핸디 +@, 반대는 -@
  return from > to ? total : -total;
}


export function getHiddenFourballDirectHandicapAdjustment(selector, opponent, params) {
  const cfg = normalizeHiddenEventParams(params);
  const from = clampGroupNo(getParticipantGroupNo(selector));
  const to = clampGroupNo(getParticipantGroupNo(opponent));
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;

  // 포볼 · 참가자 직접 2인팀 지목에서 같은 조를 선택한 경우에는
  // 조간 방향성과 관계없이 "같은조" 입력값을 최종결과값에 무조건 가산한다.
  if (from === to) return Math.abs(normalizeStepValue(cfg.handicapSteps?.same ?? 0));

  return getHiddenHandicapAdjustment(selector, opponent, cfg);
}

export function getHiddenSelectionPointDelta(selector, opponent, status, params) {
  const cfg = normalizeHiddenEventParams(params);
  const points = normalizeHiddenPersonalPoints(cfg.personalPoints);
  const from = clampGroupNo(getParticipantGroupNo(selector));
  const to = clampGroupNo(getParticipantGroupNo(opponent));
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return { kind: '', value: 0 };

  // 조간 추가 G핸디 합계가 0이면 해당 조간 상향/하향 보너스/패널티는 반영하지 않음
  const adjustment = getHiddenHandicapAdjustment(selector, opponent, cfg);
  if (!adjustment) return { kind: from > to ? 'upward' : 'downward', value: 0 };

  if (from > to && status === 'win') {
    return { kind: 'upward', value: normalizePointValue(points.upward, 0) };
  }
  if (from < to && status === 'lose') {
    return { kind: 'downward', value: -normalizePointValue(points.downward, 0) };
  }
  return { kind: from > to ? 'upward' : 'downward', value: 0 };
}

export function getHiddenOpponentId(slot) {
  if (!slot || typeof slot !== 'object') return '';
  if (slot.opponentId != null) return String(slot.opponentId || '');
  if (slot.targetId != null) return String(slot.targetId || '');
  if (Array.isArray(slot.memberIds) && slot.memberIds[0] != null) return String(slot.memberIds[0] || '');
  return '';
}

function resultValue(p, handicapOverride = null) {
  const score = Number(p?.score ?? 0) || 0;
  const baseHandicap = Number(p?.handicap ?? 0) || 0;
  const handicap = Number.isFinite(Number(handicapOverride)) ? Number(handicapOverride) : baseHandicap;
  return score - handicap;
}

function hiddenResultValue(p, params, handicapOverride = null) {
  const score = Number(p?.score ?? 0) || 0;
  const baseHandicap = getHiddenParticipantHandicap(p, params);
  const handicap = Number.isFinite(Number(handicapOverride)) ? Number(handicapOverride) : baseHandicap;
  return score - handicap;
}

function roomLabel(roomNames = [], roomNo) {
  const n = Number(roomNo);
  if (!Number.isFinite(n) || n < 1) return '-';
  return (Array.isArray(roomNames) && roomNames[n - 1] && String(roomNames[n - 1]).trim()) ? String(roomNames[n - 1]).trim() : `${n}번방`;
}

function strongRandomFloat() {
  try {
    const cryptoObj = typeof window !== 'undefined' ? window.crypto : null;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const bucket = new Uint32Array(1);
      cryptoObj.getRandomValues(bucket);
      return bucket[0] / 4294967296;
    }
  } catch {}
  return Math.random();
}

function randomInt(max) {
  const n = Math.floor(Number(max));
  if (!Number.isFinite(n) || n <= 1) return 0;
  return Math.floor(strongRandomFloat() * n);
}

function shuffle(items) {
  const out = [...(Array.isArray(items) ? items : [])];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function compactRecentPartnerHistory(history, limit = 6) {
  const src = Array.isArray(history) ? history : [];
  const out = [];
  src.forEach((id) => {
    const key = String(id || '');
    if (!key) return;
    const prevIdx = out.indexOf(key);
    if (prevIdx >= 0) out.splice(prevIdx, 1);
    out.push(key);
  });
  return out.slice(-Math.max(1, Number(limit) || 6));
}

function isAvoidedPair(avoidMap, aId, bId) {
  const a = String(aId || '');
  const b = String(bId || '');
  if (!a || !b) return false;
  const direct = avoidMap?.[a];
  if (Array.isArray(direct)) return direct.map(String).includes(b);
  return String(direct || '') === b || String(avoidMap?.[b] || '') === a;
}

export function assignHiddenFourballPairs(participants = [], params = {}, existingPairs = {}, options = {}) {
  const cfg = normalizeHiddenEventParams(params);
  const safeParticipants = Array.isArray(participants) ? participants : [];
  const byId = new Map(safeParticipants.map((p) => [String(p?.id ?? ''), p]));
  const avoidPairs = normalizeHiddenFourballPairs(options?.avoidPairs || options?.historyPairs || {});
  const recentHistory = (options?.recentHistory && typeof options.recentHistory === 'object') ? options.recentHistory : {};
  const sideOf = (p) => getHiddenFourballSideFromConfig(p, cfg);

  // 기존 배정팀이 있으면 먼저 유지하고, 남은 참가자만 무작위 배정한다.
  const pairs = {};
  const paired = new Set();
  const normalizedExisting = normalizeHiddenFourballPairs(existingPairs);
  const forbidden = normalizeHiddenForbiddenPairs(cfg.hiddenForbiddenPairs);
  // 금지 페어가 있을 때는 탐욕적 1팀 선택 대신 전체 매칭 가능성을 검사합니다.
  // 이미 확정된 팀도 반드시 금지 조건을 만족해야 합니다.
  if (forbidden.length) {
    const eligible = safeParticipants.filter(p => ['A', 'B'].includes(sideOf(p)));
    const fixed = {};
    const occupied = new Set();
    Object.entries(normalizedExisting).forEach(([aId,bId]) => {
      if (occupied.has(aId) || occupied.has(bId)) return;
      const a=byId.get(aId), b=byId.get(bId);
      if (!a || !b || sideOf(a)===sideOf(b) || !sideOf(a) || !sideOf(b)) return;
      if (isHiddenForbiddenPair(cfg,aId,bId)) throw new Error('hidden-forbidden-existing-pair');
      fixed[aId]=bId; fixed[bId]=aId;
      occupied.add(aId); occupied.add(bId);
    });
    const left=shuffle(eligible.filter(p=>sideOf(p)==='A' && !occupied.has(String(p.id))));
    const right=shuffle(eligible.filter(p=>sideOf(p)==='B' && !occupied.has(String(p.id))));
    const matchRight=new Map();
    const visit=(leftPerson, seen) => {
      const aid=String(leftPerson.id);
      const options=shuffle(right.filter(p=>!isHiddenForbiddenPair(cfg,aid,String(p.id))));
      // 최근 팀원과의 재매칭은 가능한 범위에서만 우선 회피 (강제 금지 아님)
      options.sort((a,b)=>Number(isAvoidedPair(avoidPairs,aid,String(a.id)))-Number(isAvoidedPair(avoidPairs,aid,String(b.id))));
      for (const p of options) {
        const bid=String(p.id);
        if(seen.has(bid)) continue;
        seen.add(bid);
        const previous=matchRight.get(bid);
        if (!previous || visit(previous,seen)) { matchRight.set(bid,leftPerson); return true; }
      }
      return false;
    };
    for(const p of left) {
      if(!visit(p,new Set())) throw new Error('hidden-forbidden-no-complete-match');
    }
    if(left.length !== right.length) throw new Error('hidden-forbidden-unbalanced-groups');
    matchRight.forEach((p,bid)=>{ const aid=String(p.id); fixed[aid]=bid; fixed[bid]=aid; });
    return fixed;
  }
  Object.entries(normalizedExisting).forEach(([aId, bId]) => {
    const aKey = String(aId || '');
    const bKey = String(bId || '');
    if (!aKey || !bKey || paired.has(aKey) || paired.has(bKey)) return;
    const a = byId.get(aKey);
    const b = byId.get(bKey);
    const aSide = sideOf(a);
    const bSide = sideOf(b);
    if (!a || !b || !aSide || !bSide || aSide === bSide) return;
    pairs[aKey] = bKey;
    pairs[bKey] = aKey;
    paired.add(aKey);
    paired.add(bKey);
  });

  const aList = shuffle(safeParticipants.filter((p) => sideOf(p) === 'A' && !paired.has(String(p?.id ?? ''))));
  let bList = shuffle(safeParticipants.filter((p) => sideOf(p) === 'B' && !paired.has(String(p?.id ?? ''))));

  aList.forEach((a) => {
    const aId = String(a?.id ?? '');
    if (!aId || !bList.length) return;
    const recentSet = new Set(compactRecentPartnerHistory(recentHistory?.[aId], 4));
    let candidateIndexes = bList
      .map((b, idx) => ({ b, idx }))
      .filter(({ b }) => {
        const bId = String(b?.id ?? '');
        return bId && !isAvoidedPair(avoidPairs, aId, bId) && !recentSet.has(bId);
      });

    if (!candidateIndexes.length && bList.length > 1) {
      candidateIndexes = bList
        .map((b, idx) => ({ b, idx }))
        .filter(({ b }) => {
          const bId = String(b?.id ?? '');
          return bId && !isAvoidedPair(avoidPairs, aId, bId);
        });
    }
    if (!candidateIndexes.length) candidateIndexes = bList.map((b, idx) => ({ b, idx }));

    const chosen = candidateIndexes[randomInt(candidateIndexes.length)];
    const b = chosen?.b;
    const bIdx = Number(chosen?.idx);
    const bId = String(b?.id ?? '');
    if (!bId || !Number.isFinite(bIdx) || bIdx < 0) return;
    pairs[aId] = bId;
    pairs[bId] = aId;
    paired.add(aId);
    paired.add(bId);
    bList = bList.filter((_, idx) => idx !== bIdx);
  });
  return pairs;
}
export function normalizeHiddenFourballPairs(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const pairs = {};
  Object.entries(src).forEach(([a, b]) => {
    const aId = String(a || '');
    const bId = String(b || '');
    if (!aId || !bId || aId === bId) return;
    pairs[aId] = bId;
  });
  Object.entries({ ...pairs }).forEach(([a, b]) => {
    if (!pairs[String(b)]) pairs[String(b)] = String(a);
  });
  return pairs;
}

function filterHiddenFourballPairsByConfig(rawPairs, participants = [], cfg = {}) {
  const normalized = normalizeHiddenFourballPairs(rawPairs);
  const byId = new Map((Array.isArray(participants) ? participants : []).map((p) => [String(p?.id ?? ''), p]));
  const out = {};
  const seen = new Set();

  Object.entries(normalized).forEach(([aId, bId]) => {
    const aKey = String(aId || '');
    const bKey = String(bId || '');
    if (!aKey || !bKey || aKey === bKey || seen.has(aKey) || seen.has(bKey)) return;
    const a = byId.get(aKey);
    const b = byId.get(bKey);
    if (!a || !b) return;
    const aSide = getHiddenFourballSideFromConfig(a, cfg);
    const bSide = getHiddenFourballSideFromConfig(b, cfg);
    if (!aSide || !bSide || aSide === bSide) return;
    out[aKey] = bKey;
    out[bKey] = aKey;
    seen.add(aKey);
    seen.add(bKey);
  });

  return out;
}

export function getHiddenFourballPairsFromPerson(personSlot = {}) {
  const src = (personSlot && typeof personSlot === 'object') ? personSlot : {};
  const pairs = {};
  Object.entries(src).forEach(([selectorId, slot]) => {
    const opponentId = getHiddenOpponentId(slot);
    const aId = String(selectorId || '');
    const bId = String(opponentId || '');
    if (!aId || !bId || aId === bId) return;
    pairs[aId] = bId;
    if (!pairs[bId]) pairs[bId] = aId;
  });
  return normalizeHiddenFourballPairs(pairs);
}

export function getHiddenFourballDirectSelectionsFromPerson(personSlot = {}) {
  const src = (personSlot && typeof personSlot === 'object') ? personSlot : {};
  const selections = {};
  Object.entries(src).forEach(([selectorId, slot]) => {
    const opponentId = getHiddenOpponentId(slot);
    const aId = String(selectorId || '');
    const bId = String(opponentId || '');
    if (!aId || !bId || aId === bId) return;
    selections[aId] = bId;
  });
  return selections;
}

function buildPersonalRows(eventDef, participants = [], inputsSlot = {}, opt = {}) {
  const cfg = normalizeHiddenEventParams(eventDef?.params);
  const byId = new Map((Array.isArray(participants) ? participants : []).map((p) => [String(p?.id), p]));
  const person = (inputsSlot?.person && typeof inputsSlot.person === 'object') ? inputsSlot.person : {};
  const roomNames = Array.isArray(opt.roomNames) ? opt.roomNames : [];

  const points = normalizeHiddenPersonalPoints(cfg.personalPoints);
  const matchRows = Object.entries(person).map(([selectorId, slot]) => {
    const selector = byId.get(String(selectorId));
    const opponentId = getHiddenOpponentId(slot);
    const opponent = byId.get(String(opponentId));
    if (!selector || !opponent) return null;
    const adjustment = getHiddenHandicapAdjustment(selector, opponent, cfg);
    const selectorBaseHandicap = getHiddenParticipantHandicap(selector, cfg);
    const selectorEffectiveHandicap = selectorBaseHandicap + adjustment;
    const opponentHandicap = getHiddenParticipantHandicap(opponent, cfg);
    const selectorValue = hiddenResultValue(selector, cfg, selectorEffectiveHandicap);
    const opponentValue = hiddenResultValue(opponent, cfg, opponentHandicap);
    const status = selectorValue < opponentValue ? 'win' : selectorValue > opponentValue ? 'lose' : 'draw';
    const opponentSelectionId = getHiddenOpponentId(person[String(opponentId)] || {});
    const mutual = String(opponentSelectionId || '') === String(selectorId || '');
    const basePoint = status === 'win' ? points.win : status === 'draw' ? points.draw : points.lose;
    const mutualDelta = mutual && status === 'win' ? points.mutual : mutual && status === 'lose' ? -points.mutual : 0;
    const selectionDelta = getHiddenSelectionPointDelta(selector, opponent, status, cfg);
    const point = basePoint + mutualDelta + (Number(selectionDelta.value) || 0);
    return {
      key: `${selectorId}-${opponentId}`,
      selectorId: String(selectorId),
      opponentId: String(opponentId),
      name: String(selector?.nickname || ''),
      opponentName: String(opponent?.nickname || ''),
      room: Number(selector?.room ?? 0) || 0,
      roomLabel: roomLabel(roomNames, selector?.room),
      selectorGroup: getParticipantGroupNo(selector),
      opponentGroup: getParticipantGroupNo(opponent),
      baseHandicap: selectorBaseHandicap,
      adjustment,
      effectiveHandicap: selectorEffectiveHandicap,
      opponentHandicap,
      score: Number(selector?.score ?? 0) || 0,
      opponentScore: Number(opponent?.score ?? 0) || 0,
      value: selectorValue,
      opponentValue,
      point,
      basePoint,
      mutualPoint: mutualDelta,
      selectionPointKind: selectionDelta.kind,
      selectionPoint: Number(selectionDelta.value) || 0,
      mutual,
      status,
      resultText: status === 'win' ? '승' : status === 'lose' ? '패' : '무',
      detailText: `${selectorValue} : ${opponentValue}`,
    };
  }).filter(Boolean);

  const rankOrder = String(eventDef?.rankOrder || cfg.rankOrder || 'desc') === 'asc' ? 'asc' : 'desc';
  matchRows.sort((a, b) => {
    const pointDiff = rankOrder === 'asc' ? (a.point - b.point) : (b.point - a.point);
    if (pointDiff) return pointDiff;
    if (a.value !== b.value) return a.value - b.value;
    return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
  });

  const personRows = matchRows.map((row, idx) => ({
    ...row,
    rank: idx + 1,
    label: `${row.name} vs ${row.opponentName}`,
  }));

  return { kind: 'person', mode: 'personal', revealed: cfg.revealed, matchRows, personRows };
}

function buildFourballRows(eventDef, participants = [], inputsSlot = {}, opt = {}) {
  const cfg = normalizeHiddenEventParams(eventDef?.params);
  const byId = new Map((Array.isArray(participants) ? participants : []).map((p) => [String(p?.id), p]));
  const roomNames = Array.isArray(opt.roomNames) ? opt.roomNames : [];
  const roomCount = Number(opt.roomCount || 0) || Math.max(0, ...(Array.isArray(participants) ? participants : []).map((p) => Number(p?.room || p?.roomNumber || 0) || 0));
  const pointType = cfg.pointType === 'converted' ? 'converted' : 'rank';
  const rankOrder = String(eventDef?.rankOrder || cfg.rankOrder || 'asc') === 'desc' ? 'desc' : 'asc';
  const rows = [];

  const pushTeam = (aId, bId, keyPrefix = '') => {
    const aKey = String(aId || '');
    const bKey = String(bId || '');
    if (!aKey || !bKey || aKey === bKey) return;
    const a = byId.get(aKey);
    const b = byId.get(bKey);
    if (!a || !b) return;
    if (cfg.fourballMode !== 'select') {
      const aSide = getHiddenFourballSideFromConfig(a, cfg);
      const bSide = getHiddenFourballSideFromConfig(b, cfg);
      if (!aSide || !bSide || aSide === bSide) return;
    }
    const aScore = Number(a?.score ?? 0) || 0;
    const bScore = Number(b?.score ?? 0) || 0;
    const scoreSum = aScore + bScore;
    const aHandicap = getHiddenParticipantHandicap(a, cfg);
    const bHandicap = getHiddenParticipantHandicap(b, cfg);
    const handicapSum = aHandicap + bHandicap;
    const directAdjustment = cfg.fourballMode === 'select' ? getHiddenFourballDirectHandicapAdjustment(a, b, cfg) : 0;
    // 최종결과값 = 팀별 참가자 합산점수 - 팀 G합 + 직접지목 조간 보정
    // 직접 2인팀 지목은 개인 1대1과 반대로 적용: 낮은조→높은조 선택 시 감산, 높은조→낮은조 선택 시 가산
    const value = scoreSum - handicapSum + directAdjustment;
    rows.push({
      key: `${keyPrefix}${aKey}-${bKey}`,
      memberIds: [aKey, bKey],
      selectorId: aKey,
      opponentId: bKey,
      label: `${a?.nickname || '-'} + ${b?.nickname || '-'}`,
      value,
      scoreSum,
      handicapSum,
      directAdjustment,
      members: [a, b].map((p) => ({
        id: String(p?.id ?? ''),
        name: String(p?.nickname || ''),
        room: Number(p?.room ?? 0) || 0,
        roomLabel: roomLabel(roomNames, p?.room),
        group: getParticipantGroupNo(p),
        score: Number(p?.score ?? 0) || 0,
        handicap: getHiddenParticipantHandicap(p, cfg),
        baseHandicap: Number(p?.handicap ?? 0) || 0,
        resultValue: hiddenResultValue(p, cfg),
      })),
    });
  };

  if (cfg.fourballMode === 'select') {
    const selections = getHiddenFourballDirectSelectionsFromPerson(inputsSlot?.person || {});
    Object.entries(selections).forEach(([aId, bId]) => {
      const aKey = String(aId || '');
      const bKey = String(bId || '');
      if (!aKey || !bKey) return;
      // 참가자 직접 2인팀 지목은 선택자가 독립적으로 본인 기준 포볼팀을 갖는다.
      // 따라서 상대가 다른 사람에게 선택되었거나 직접 선택했더라도 중복 제거하지 않는다.
      pushTeam(aKey, bKey, 'select-');
    });
  } else if (cfg.fourballMode === 'self') {
    const personPairs = getHiddenFourballPairsFromPerson(inputsSlot?.person || {});
    const sharedPairs = normalizeHiddenFourballPairs(inputsSlot?.shared?.hiddenFourballPairs || inputsSlot?.shared?.pairs || {});
    const pairs = filterHiddenFourballPairsByConfig({ ...sharedPairs, ...personPairs }, participants, cfg);
    const seen = new Set();
    Object.entries(pairs).forEach(([aId, bId]) => {
      const aKey = String(aId || '');
      const bKey = String(bId || '');
      if (!aKey || !bKey || seen.has(aKey) || seen.has(bKey)) return;
      seen.add(aKey);
      seen.add(bKey);
      pushTeam(aKey, bKey, 'self-');
    });
  } else {
    const pairs = filterHiddenFourballPairsByConfig(inputsSlot?.shared?.hiddenFourballPairs || inputsSlot?.shared?.pairs || {}, participants, cfg);
    const seen = new Set();
    Object.entries(pairs).forEach(([aId, bId]) => {
      const aKey = String(aId || '');
      const bKey = String(bId || '');
      if (!aKey || !bKey || seen.has(aKey) || seen.has(bKey)) return;
      seen.add(aKey);
      seen.add(bKey);
      pushTeam(aKey, bKey);
    });
  }

  rows.sort((a, b) => {
    if (a.value !== b.value) return rankOrder === 'desc' ? (b.value - a.value) : (a.value - b.value);
    if (a.handicapSum !== b.handicapSum) return a.handicapSum - b.handicapSum;
    return String(a.label || '').localeCompare(String(b.label || ''), 'ko');
  });

  let prevKey = '';
  let rank = 0;
  rows.forEach((row, idx) => {
    const rankKey = `${row.value}|${row.handicapSum}`;
    if (idx === 0 || rankKey !== prevKey) {
      rank = idx + 1;
      prevKey = rankKey;
    }
    row.rank = rank;
  });
  const validCount = rows.filter((row) => Number.isFinite(Number(row.value))).length;
  rows.forEach((row) => {
    row.rankScore = row.rank || null;
    row.convertedScore = row.rank ? Math.max(0, validCount - row.rank + 1) : null;
    row.eventScore = pointType === 'converted' ? row.convertedScore : row.rankScore;
    row.pointType = pointType;
  });

  const roomMap = new Map();
  for (let r = 1; r <= roomCount; r += 1) {
    roomMap.set(r, { key: String(r), room: r, label: roomLabel(roomNames, r), value: 0, teamCount: 0, teams: [] });
  }
  rows.forEach((row) => {
    const firstRoom = Number(row?.members?.[0]?.room ?? 0) || Number(row?.members?.[1]?.room ?? 0) || 0;
    if (!Number.isFinite(firstRoom) || firstRoom < 1) return;
    if (!roomMap.has(firstRoom)) roomMap.set(firstRoom, { key: String(firstRoom), room: firstRoom, label: roomLabel(roomNames, firstRoom), value: 0, teamCount: 0, teams: [] });
    const bucket = roomMap.get(firstRoom);
    bucket.value += Number(row.eventScore ?? 0) || 0;
    bucket.teamCount += 1;
    bucket.teams.push(row);
  });
  const roomRows = Array.from(roomMap.values())
    .filter((row) => row.teamCount > 0 || roomCount > 0)
    .sort((a, b) => {
      const diff = a.value - b.value;
      if (diff) return diff;
      return a.room - b.room;
    })
    .map((row, idx) => ({ ...row, rank: idx + 1 }));

  const pairMap = cfg.fourballMode === 'select'
    ? getHiddenFourballDirectSelectionsFromPerson(inputsSlot?.person || {})
    : (cfg.fourballMode === 'self'
      ? filterHiddenFourballPairsByConfig({
          ...normalizeHiddenFourballPairs(inputsSlot?.shared?.hiddenFourballPairs || inputsSlot?.shared?.pairs || {}),
          ...getHiddenFourballPairsFromPerson(inputsSlot?.person || {}),
        }, participants, cfg)
      : filterHiddenFourballPairsByConfig(inputsSlot?.shared?.hiddenFourballPairs || inputsSlot?.shared?.pairs || {}, participants, cfg));
  return { kind: 'team', mode: 'fourball', fourballMode: cfg.fourballMode, revealed: cfg.revealed, pairMap, pointType, teamRows: rows, roomRows };
}

export function computeHiddenEvent(eventDef, participants = [], inputsSlot = {}, opt = {}) {
  const cfg = normalizeHiddenEventParams(eventDef?.params);
  if (cfg.mode === 'fourball') return buildFourballRows(eventDef, participants, inputsSlot, opt);
  return buildPersonalRows(eventDef, participants, inputsSlot, opt);
}
