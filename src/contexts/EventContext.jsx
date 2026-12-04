// /src/contexts/EventContext.jsx
// (원본 최대 유지 + 필요한 최소 보강: 익명 인증 보장, participants 파생필드, scores 브리지/초기화, 업로드 파일명 유지)

import React, { createContext, useState, useEffect, useRef, useContext, useCallback } from 'react';
import { useLocation } from 'react-router-dom';

import {
  collection,
  doc,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  serverTimestamp,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  runTransaction,
  FieldPath,
  deleteField,
} from 'firebase/firestore';
import { db, waitForAuthRestored, ensureAnonAfterCode } from '../firebase';
import { broadcastEventSync, subscribeEventSync } from '../utils/crossTabEventSync';
import { diagMerge, diagPush, diagSummaryEvent, diagMarkError } from '../utils/agmDiag';
import { ADMIN_EMAIL, isRulesAdminUser } from '../utils/adminAuth';

import {
  getAuth,
  onAuthStateChanged,
} from 'firebase/auth';

/* 저장 전에 undefined/NaN 정제 */
function sanitizeUndefinedDeep(v) {
  if (v === undefined) return null;
  if (typeof v === 'number' && Number.isNaN(v)) return null;
  if (Array.isArray(v)) return v.map(sanitizeUndefinedDeep);
  if (v && typeof v === 'object') {
    // Firestore FieldValue(serverTimestamp 등), Timestamp, Date, DocumentReference 같은 비-plain object는 그대로 보존
    try {
      if (v instanceof Date) return v;
      const proto = Object.getPrototypeOf(v);
      if (proto && proto !== Object.prototype) return v;
    } catch {}
    const out = {};
    for (const k of Object.keys(v)) out[k] = sanitizeUndefinedDeep(v[k]);
    return out;
  }
  return v;
}

/* participants 시드(지문) 생성 — STEP5/7 seed 가드와 연동 */
function participantsSeedOf(list = []) {
  try {
    const base = (list || []).map((p) => [
      String(p?.id ?? ''),
      String(p?.nickname ?? ''),
      Number(p?.group ?? 0),
    ]);
    base.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return JSON.stringify(base);
  } catch {
    return '';
  }
}

const KNOWN_EVENT_SUBCOLLECTIONS = [
  'participants',
  'preMembers',
  'memberships',
  'scores',
  'fourballRooms',
  'rooms',
  'eventInputs',
  'players',
  'playerStates',
  'presence',
];

async function deleteCollectionDocs(colRef, chunkSize = 50) {
  const snap = await getDocsFromServer(colRef);
  if (!snap?.docs?.length) return 0;
  let deleted = 0;
  for (let i = 0; i < snap.docs.length; i += chunkSize) {
    const batch = writeBatch(db);
    const chunk = snap.docs.slice(i, i + chunkSize);
    chunk.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    deleted += chunk.length;
  }
  return deleted;
}

async function countCollectionDocs(colRef) {
  const snap = await getDocsFromServer(colRef);
  return snap?.docs?.length || 0;
}

async function deleteKnownEventSubcollections(eventId) {
  if (!eventId) return;
  for (const name of KNOWN_EVENT_SUBCOLLECTIONS) {
    await deleteCollectionDocs(collection(db, 'events', eventId, name));
  }
}

async function verifyKnownEventSubcollectionsDeleted(eventId) {
  if (!eventId) return;
  const remains = [];
  for (const name of KNOWN_EVENT_SUBCOLLECTIONS) {
    const count = await countCollectionDocs(collection(db, 'events', eventId, name));
    if (count > 0) remains.push(`${name}:${count}`);
  }
  if (remains.length) {
    throw new Error(`이벤트 하위 데이터 삭제 미완료: ${remains.join(', ')}`);
  }
}

const DELETED_EVENT_IDS_STORAGE_KEY = 'agm.deletedEventIds.v1';

function readDeletedEventIdsFromLocal() {
  try {
    if (typeof window === 'undefined') return new Set();
    const raw = window.localStorage.getItem(DELETED_EVENT_IDS_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set((Array.isArray(arr) ? arr : []).map(String).filter(Boolean));
  } catch {
    return new Set();
  }
}

function writeDeletedEventIdsToLocal(set) {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(DELETED_EVENT_IDS_STORAGE_KEY, JSON.stringify(Array.from(set || [])));
  } catch {}
}

function isMissingDocError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error?.message || error || '').toLowerCase();
  return (
    code.includes('not-found') ||
    msg.includes('no document to update') ||
    msg.includes('not found')
  );
}

/* participants 포함 업데이트에 파생필드 자동 부여 */
function enrichParticipantsDerived(updates) {
  if (!updates || typeof updates !== 'object') return updates;
  if (!('participants' in updates)) return updates;
  const out = { ...updates };
  try {
    const seed = participantsSeedOf(out.participants || []);
    out.participantsSeed = seed;
    if (!('participantsUpdatedAt' in out)) out.participantsUpdatedAt = serverTimestamp();
  } catch {}
  return out;
}

// ✅ 모드별 참가자 리스트(스트로크/포볼) 완전 분리 저장 지원
// - 문서 필드: participantsStroke / participantsFourball
// - 기존 호환: participants는 "현재 모드"의 미러로 계속 유지
function normalizeMode(mode = 'stroke') {
  const m = String(mode || '').toLowerCase();
  return (m === 'fourball' || m === 'agm') ? 'fourball' : 'stroke';
}
function participantsFieldByMode(mode = 'stroke') {
  // ✅ mode 값이 'agm'으로 들어오는 케이스까지 포볼로 동일 취급
  return normalizeMode(mode) === 'fourball' ? 'participantsFourball' : 'participantsStroke';
}
function guardEventModeUpdate(updates, current) {
  try {
    if (!updates || typeof updates !== 'object') return updates;
    if (!Object.prototype.hasOwnProperty.call(updates, 'mode')) return updates;
    const currentModeRaw = current?.mode;
    if (!currentModeRaw) {
      updates.mode = normalizeMode(updates.mode);
      return updates;
    }
    const currentMode = normalizeMode(currentModeRaw);
    const nextMode = normalizeMode(updates.mode);
    // 명시적 모드 변경 플래그가 없는 일반 저장에서는 기존 대회 mode를 보존
    if (currentMode !== nextMode && updates.__allowModeChange !== true) {
      updates.mode = currentMode;
    } else {
      updates.mode = nextMode;
    }
    delete updates.__allowModeChange;
  } catch {}
  return updates;
}

// ✅ mode가 실제로 변경되는 경우만 추적 로그를 남깁니다.
// - 일반 저장에서 mode가 실수로 들어와 guard에 의해 보존된 경우에는 로그가 남지 않습니다.
// - __allowModeChange === true 등 명시적 변경만 modeChanged* 필드에 기록됩니다.
function appendModeChangeAudit(updates, current) {
  try {
    if (!updates || typeof updates !== 'object') return updates;
    if (!Object.prototype.hasOwnProperty.call(updates, 'mode')) return updates;
    const beforeRaw = current?.mode;
    if (!beforeRaw) return updates;
    const beforeMode = normalizeMode(beforeRaw);
    const afterMode = normalizeMode(updates.mode);
    if (beforeMode === afterMode) return updates;

    const user = getAuth()?.currentUser || null;
    const by = user?.email || user?.uid || 'unknown';
    return {
      ...updates,
      modeChangedAt: serverTimestamp(),
      modeChangedFrom: beforeMode,
      modeChangedTo: afterMode,
      modeChangedBy: by,
    };
  } catch {}
  return updates;
}
function mergeParticipantsById(primary = [], legacy = []) {
  const map = new Map();
  const push = (arr) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((p, i) => {
      if (!p || typeof p !== 'object') return;
      const id = String(p?.id ?? p?.uid ?? p?.authCode ?? i);
      map.set(id, { ...(map.get(id) || {}), ...p });
    });
  };
  push(legacy);
  push(primary);
  return Array.from(map.values());
}

// room/roomNumber 혼용(구버전/모드 혼합)으로 인한 동기화 오류 방지
function resolveParticipantRoom(p) {
  try {
    const room = p?.room;
    const roomNumber = p?.roomNumber;
    const raw = (room !== undefined && room !== null && room !== '') ? room : roomNumber;
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : raw;
  } catch {
    return null;
  }
}
function normalizeParticipantsRoomFields(list) {
  if (!Array.isArray(list)) return [];
  return list.map((p) => {
    if (!p || typeof p !== 'object') return p;
    let next = { ...p };

    // ✅ [SSOT/SAFE] 방 정보는 항상 room/roomNumber를 같은 값으로 맞춤
    // - 일부 화면은 room, 일부 화면은 roomNumber를 참조하므로 한쪽만 바뀌면 화면별 불일치가 발생함
    const roomValue = resolveParticipantRoom(next);
    next.room = roomValue;
    next.roomNumber = roomValue;

    // ✅ [SSOT/SAFE] 포볼 파트너 필드도 partner/teammateId/teammate를 같은 값으로 맞춤
    const partnerValue = next.partner ?? next.teammateId ?? next.teammate ?? null;
    next.partner = partnerValue;
    next.teammateId = partnerValue;
    next.teammate = partnerValue;

    // ✅ [SSOT/SAFE] participants에 score/scoreRaw를 저장하지 않음 (점수는 /scores SSOT)
    // - 실시간 동기화 레이스(방배정/접속 상태 덮어쓰기) 확률을 줄이기 위한 안전장치
    try {
      if (Object.prototype.hasOwnProperty.call(next, 'score')) delete next.score;
      if (Object.prototype.hasOwnProperty.call(next, 'scoreRaw')) delete next.scoreRaw;
    } catch {}

    return next;
  });
}

function ensureModeSplitParticipants(updates, currentMode) {
  try {
    if (!updates || typeof updates !== 'object') return updates;

    // participants / participantsStroke / participantsFourball 중 하나라도 있으면 정규화 & 미러링 적용
    const hasParticipants = ('participants' in updates);
    const hasStroke = ('participantsStroke' in updates);
    const hasFourball = ('participantsFourball' in updates);
    if (!hasParticipants && !hasStroke && !hasFourball) return updates;

    const mode = updates.mode || currentMode || 'stroke';
    const field = participantsFieldByMode(mode);

    // ✅ room/roomNumber 동기화(스트로크/포볼/참가자/운영자 화면 모두 동일 기준)
    if (hasParticipants) updates.participants = normalizeParticipantsRoomFields(updates.participants || []);
    if (hasStroke) updates.participantsStroke = normalizeParticipantsRoomFields(updates.participantsStroke || []);
    if (hasFourball) updates.participantsFourball = normalizeParticipantsRoomFields(updates.participantsFourball || []);

    // ✅ (핵심) participants만 저장하는 구버전/호환 로직
    // - participants가 들어오면 현재 mode 필드(participantsStroke/Fourball)도 항상 같이 채움
    // - 반대로, mode 전용 필드만 업데이트되는 경우(예: 포볼 배정 시 participantsFourball만 업데이트)
    //   participants 미러도 같이 채워서 Player/Admin이 동일하게 보도록 보강
    if (hasParticipants) {
      if (!(field in updates)) {
        updates[field] = updates.participants || [];
      } else {
        updates[field] = normalizeParticipantsRoomFields(updates[field] || []);
      }
    } else {
      if ((field in updates) && !('participants' in updates)) {
        updates.participants = updates[field] || [];
      }
    }
  } catch {}
  return updates;
}

export const EventContext = createContext({});

// ✅ Step5 등에서 import 해서 쓰는 훅 (기존 구조 유지)
export const useEvent = () => useContext(EventContext);

// ───────────────────────────────────────────────
// 인증 보장(경로 무관, 사용자 미인증 시 익명 로그인 수행)
// ───────────────────────────────────────────────
const auth = getAuth();
if (typeof window !== 'undefined') window.auth = auth; // ← 추가
function isPlayerLoginOrCodeRoute() {
  try { return String(window?.location?.pathname || '').startsWith('/player/login-or-code'); }
  catch { return false; }
}

const ensureAuthed = (() => {
  let p;
  return () => {
    if (p) return p;
    p = (async () => {
      const restored = await waitForAuthRestored(1800);
      if (restored) { p = null; return restored; }

      // 로그인 화면 진입만으로 익명 계정이 생성되지 않도록 차단합니다.
      // 인증코드 입력/세션이 있는 참가자 흐름에서만 익명 인증을 허용합니다.
      if (isPlayerLoginOrCodeRoute()) { p = null; return null; }

      const anon = await ensureAnonAfterCode('', { timeoutMs: 300 });
      p = null;
      return anon || null;
    })();
    return p;
  };
})();

async function assertAdminForEventDelete() {
  const user = auth.currentUser || await waitForAuthRestored(1800);
  if (!isRulesAdminUser(user)) {
    const email = String(user?.email || '').trim().toLowerCase();
    throw new Error(`관리자 권한이 없습니다. (${email || '로그인 없음'}) ${ADMIN_EMAIL} 로그인 상태를 확인해 주세요.`);
  }
  try { await user.getIdToken(true); } catch {}
  return user;
}

const MANUAL_REFRESH_COOLDOWN_MS = 1200;
const MANUAL_SYNC_RAF_MS = 180;
const PLAYER_ROUTE_REFRESH_STALE_MS = 3500;
const PLAYER_ROUTE_REFRESH_INTERVAL_MS = 8000;
const PLAYER_ROUTE_INITIAL_REFRESH_DELAY_MS = 900;

export function EventProvider({ children }) {
  const location = useLocation();
  const isPlayerRoute = !!location?.pathname?.startsWith('/player');

  // ✅ Auth 복원/변경 시 Firestore 구독을 반드시 다시 시도하기 위한 트리거
  // - iOS/모바일 PWA에서 Firebase 세션 복원이 늦으면 기존 1회 구독 시도가 null로 끝나고
  //   이후 대회 목록이 계속 빈 상태로 남는 문제가 있어 auth state 변화를 구독 재시도 기준으로 사용합니다.
  const [authStateTick, setAuthStateTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const off = onAuthStateChanged(auth, () => {
      if (alive) setAuthStateTick((v) => v + 1);
    });
    return () => { alive = false; try { off(); } catch {} };
  }, []);

  const [allEvents, setAllEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState(null);
  const [eventsHydratedAt, setEventsHydratedAt] = useState(0);
  // ✅ [EVENT-SSOT] Player 라우트는 Admin 선택 대회(localStorage.eventId)를 공유하지 않습니다.
  // - 기존에는 /player/* 화면에서도 loadEvent()가 localStorage.eventId를 갱신해서,
  //   같은 브라우저/탭에서 1부 운영 중 2부 참가자 화면을 열면 Admin 선택 대회가 흔들릴 수 있었습니다.
  // - Player는 player.eventId만 사용하고, Admin은 eventId만 사용하도록 분리합니다.
  const [eventId, setEventId] = useState(() => {
    try { return isPlayerRoute ? null : (localStorage.getItem('eventId') || null); } catch { return null; }
  });
  const [eventData, setEventData] = useState(null);

  // ✅ [6/10] 라이브 진단: 대회 목록/선택 이벤트 상태를 콘솔 스냅샷에 남깁니다.
  // 켜는 법: localStorage.setItem('AGM_DEBUG','1'); location.reload();
  useEffect(() => {
    try {
      diagMerge('eventContext', {
        route: location?.pathname || '',
        isPlayerRoute,
        authStateTick,
        allEventsCount: Array.isArray(allEvents) ? allEvents.length : 0,
        eventsLoading: !!eventsLoading,
        eventsError: eventsError || null,
        eventsHydratedAt: eventsHydratedAt || 0,
        eventId: eventId || '',
      });
    } catch {}
  }, [location?.pathname, isPlayerRoute, authStateTick, allEvents, eventsLoading, eventsError, eventsHydratedAt, eventId]);

  // ✅ scores 서브컬렉션 SSOT: Admin↔Player 공용 점수 맵(읽기 전용, 루트 문서에 미러링하지 않음)
  const [scoresMap, setScoresMap] = useState({});
  const scoresMapRef = useRef({});
  const [scoresReady, setScoresReady] = useState(false);
  const scoresReadyRef = useRef(false);
  const eventInputsSubRef = useRef({});

  const lastEventDataRef = useRef(null);
  // ✅ [EVENT-SSOT] loadEvent 중복 호출 방지
  // Player STEP3/STEP6에서 loadEvent가 반복 호출되면 eventData를 null로 비우는 순간 때문에
  // 이벤트/결과 화면이 보였다가 사라지는 현상이 발생할 수 있습니다.
  const loadEventInFlightRef = useRef({});
  const queuedUpdatesRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const lastEventSnapshotAtRef = useRef(0);
  const lastScoresSnapshotAtRef = useRef(0);
  const lastEventRefreshAtRef = useRef(0);
  const lastScoresRefreshAtRef = useRef(0);
  const deletedEventIdsRef = useRef(readDeletedEventIdsFromLocal());

  const stableStringify = (value) => {
    const seen = new WeakSet();
    const normalize = (v) => {
      if (v === null || typeof v !== 'object') return v;
      if (seen.has(v)) return null; // 순환참조 방지
      seen.add(v);

      if (Array.isArray(v)) return v.map(normalize);

      const out = {};
      Object.keys(v).sort().forEach((k) => {
        out[k] = normalize(v[k]);
      });
      return out;
    };
    
    try {
      return JSON.stringify(normalize(value));
    } catch (e) {
      try { return JSON.stringify(value); } catch { return String(value); }
    }
  };
        
  const deepEqual = (a, b) => {
    if (a === b) return true;
    // 원시/널 체크
    if (a == null || b == null) return a === b;
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    try {
      return stableStringify(a) === stableStringify(b);
    } catch {
      return false;
    }
  };

  const isDeletedEventId = useCallback((targetId) => {
    if (!targetId) return false;
    return deletedEventIdsRef.current.has(String(targetId));
  }, []);

  const markDeletedEventId = useCallback((targetId) => {
    if (!targetId) return;
    const next = new Set(deletedEventIdsRef.current || []);
    next.add(String(targetId));
    deletedEventIdsRef.current = next;
    writeDeletedEventIdsToLocal(next);
  }, []);

  const unmarkDeletedEventId = useCallback((targetId) => {
    if (!targetId) return;
    const next = new Set(deletedEventIdsRef.current || []);
    next.delete(String(targetId));
    deletedEventIdsRef.current = next;
    writeDeletedEventIdsToLocal(next);
  }, []);

  const getPendingWriteEventId = useCallback(() => {
    try {
      const pending = queuedUpdatesRef.current;
      if (!pending) return '';
      return String(pending.eventId || eventId || '');
    } catch {
      return String(eventId || '');
    }
  }, [eventId]);

  const flushPendingEventWrite = useCallback(async (reason = '') => {
    const pending = queuedUpdatesRef.current;
    if (!pending) return false;

    const pendingEventId = String(pending.eventId || '');
    const pendingPayload = pending.payload && typeof pending.payload === 'object'
      ? pending.payload
      : (pending && typeof pending === 'object' ? pending : null);

    if (!pendingEventId || !pendingPayload || isDeletedEventId(pendingEventId)) {
      queuedUpdatesRef.current = null;
      try {
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
      } catch {}
      return false;
    }

    queuedUpdatesRef.current = null;
    try {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    } catch {}

    try {
      await updateDoc(doc(db, 'events', pendingEventId), sanitizeUndefinedDeep(pendingPayload));
      try {
        diagPush('timeline', {
          type: 'event.flushPendingEventWrite:success',
          eventId: pendingEventId,
          reason,
          keys: Object.keys(pendingPayload || {}),
        });
      } catch {}
      try { broadcastEventSync(pendingEventId, { reason: 'flushPendingEventWrite' }); } catch {}
      return true;
    } catch (e) {
      console.warn('[EventContext] flushPendingEventWrite failed:', e, { eventId: pendingEventId, reason, payload: pendingPayload });
      return false;
    }
  }, [eventId, isDeletedEventId]);

  const cancelPendingEventWrites = useCallback((targetId) => {
    if (!targetId) return;
    const pendingEventId = getPendingWriteEventId();
    if (pendingEventId && String(pendingEventId) !== String(targetId)) return;
    try {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    } catch {}
    queuedUpdatesRef.current = null;
  }, [getPendingWriteEventId]);

  const clearCurrentEventSelection = useCallback((targetId) => {
    if (!targetId) return;
    try {
      const pendingEventId = getPendingWriteEventId();
      if (!pendingEventId || String(pendingEventId) === String(targetId)) {
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        queuedUpdatesRef.current = null;
      }
    } catch {}
    setEventData(null);
    lastEventDataRef.current = null;
    scoresMapRef.current = {};
    setScoresMap({});
    scoresReadyRef.current = false;
    setScoresReady(false);
    setEventId((prev) => (String(prev || '') === String(targetId) ? null : prev));
    try {
      if (localStorage.getItem('eventId') === String(targetId)) {
        localStorage.removeItem('eventId');
      }
    } catch {}
  }, []);


  const isCurrentLoadedEventSafeForWrite = useCallback((targetId) => {
    if (!targetId) return false;
    const loaded = lastEventDataRef.current;
    if (!loaded) return true;
    const loadedId = String(loaded?.__eventId || loaded?.id || '');
    return !loadedId || loadedId === String(targetId);
  }, []);


  const normalizePublicView = (data) => {
    const d = data || {};
    const pv = d.publicView || {};
    const base = {
      hiddenRooms: Array.isArray(pv.hiddenRooms) ? pv.hiddenRooms : [],
      visibleMetrics:
        pv.visibleMetrics && typeof pv.visibleMetrics === 'object'
          ? pv.visibleMetrics
          : { score: pv.score ?? true, banddang: pv.banddang ?? true },
    };
    const stroke = pv.stroke && typeof pv.stroke === 'object' ? pv.stroke : base;
    const fourball = pv.fourball && typeof pv.fourball === 'object' ? pv.fourball : base;
    return { ...d, publicView: { ...pv, stroke, fourball } };
  };

  const defaultPlayerGate = {
    steps: {
      1: 'enabled',
      2: 'enabled',
      3: 'enabled',
      4: 'enabled',
      5: 'enabled',
      6: 'enabled',
      7: 'enabled',
      8: 'enabled',
    },
    step1: { teamConfirmEnabled: true },
  };
  const normalizePlayerGate = (data) => {
    const d = data || {};
    const g = d.playerGate || {};
    const steps = g.steps || {};
    const normSteps = {};
    for (let i = 1; i <= 8; i += 1) normSteps[i] = steps[i] || 'enabled';
    const step1 = { ...(g.step1 || {}) };
    if (typeof step1.teamConfirmEnabled !== 'boolean') step1.teamConfirmEnabled = true;
    return { ...d, playerGate: { steps: normSteps, step1 } };
  };

  // 전체 이벤트 구독
  const applyEventsSnapshotToState = useCallback((snap) => {
    const evts = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((evt) => !isDeletedEventId(evt.id));
    setAllEvents(evts);
    setEventsHydratedAt(Date.now());
    setEventsError(null);
    setEventsLoading(false);
    try {
      diagMerge('eventList', { lastSnapshotAt: Date.now(), count: evts.length, ids: evts.slice(0, 12).map((e) => e.id) });
      diagPush('timeline', { type: 'event.eventsSnapshot:apply', count: evts.length });
    } catch {}
    return evts;
  }, [isDeletedEventId]);

  const refreshEventsNow = useCallback(async (reason = 'manual') => {
    setEventsLoading(true);
    try { diagPush('timeline', { type: 'event.refreshEventsNow:start', reason, authUid: auth.currentUser?.uid || '' }); } catch {}
    try {
      let u = null;
      try { u = await ensureAuthed(); } catch { u = auth.currentUser || null; }
      if (!u) throw new Error('auth-not-ready');
      const colRef = collection(db, 'events');
      let snap = null;
      try { snap = await getDocsFromServer(colRef); }
      catch { snap = await getDocs(colRef); }
      const evts = applyEventsSnapshotToState(snap);
      try { diagPush('timeline', { type: 'event.refreshEventsNow:success', reason, count: evts.length }); } catch {}
      return evts;
    } catch (e) {
      setEventsError(String(e?.message || e || 'events-load-failed'));
      setEventsLoading(false);
      try { diagMarkError('eventList', e, { type: 'event.refreshEventsNow:fail', reason }); } catch {}
      throw e;
    }
  }, [applyEventsSnapshotToState]);

  useEffect(() => {
    let unsub = null;
    let cancelled = false;
    let retryTimer = null;

    const clearRetry = () => {
      try { if (retryTimer) clearTimeout(retryTimer); } catch {}
      retryTimer = null;
    };

    const scheduleRetry = (delay = 900) => {
      if (cancelled) return;
      clearRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        startSubscribe();
      }, delay);
    };

    const startSubscribe = async () => {
      if (cancelled) return;
      try { diagPush('timeline', { type: 'event.eventsSubscribe:start', authStateTick, authUid: auth.currentUser?.uid || '' }); } catch {}
      setEventsLoading(true);
      try { if (unsub) { unsub(); unsub = null; } } catch {}

      let u = null;
      try { u = await ensureAuthed(); } catch { u = auth.currentUser || null; }
      if (cancelled) return;

      // Auth 복원이 아직 끝나지 않았거나 인증코드 익명 세션 생성이 늦는 경우,
      // 여기서 포기하지 않고 짧게 재시도합니다.
      if (!u) {
        setEventsError('auth-not-ready');
        try { diagPush('timeline', { type: 'event.eventsSubscribe:auth-not-ready', retryMs: 900 }); } catch {}
        scheduleRetry(900);
        return;
      }

      const colRef = collection(db, 'events');

      // onSnapshot 첫 수신 전 빈 화면이 오래 남지 않도록 서버 getDocs를 1회 보강합니다.
      try {
        const snap = await getDocsFromServer(colRef);
        if (!cancelled) {
          applyEventsSnapshotToState(snap);
          try { diagPush('timeline', { type: 'event.eventsSubscribe:firstServerGet:success', count: snap.docs.length }); } catch {}
        }
      } catch (firstErr) {
        try {
          const snap = await getDocs(colRef);
          if (!cancelled) {
            applyEventsSnapshotToState(snap);
            try { diagPush('timeline', { type: 'event.eventsSubscribe:firstCacheGet:success', count: snap.docs.length, serverError: String(firstErr?.message || firstErr || '') }); } catch {}
          }
        } catch (cacheErr) {
          if (!cancelled) {
            setEventsError(String(firstErr?.message || cacheErr?.message || firstErr || cacheErr || 'events-load-failed'));
            try { diagMarkError('eventList', firstErr || cacheErr, { type: 'event.eventsSubscribe:firstGet:fail', cacheError: String(cacheErr?.message || cacheErr || '') }); } catch {}
          }
        }
      }

      if (cancelled) return;
      unsub = onSnapshot(
        colRef,
        (snap) => {
          clearRetry();
          applyEventsSnapshotToState(snap);
          try { diagPush('timeline', { type: 'event.eventsSubscribe:onSnapshot', count: snap.docs.length, fromCache: !!snap.metadata?.fromCache, pending: !!snap.metadata?.hasPendingWrites }); } catch {}
        },
        (err) => {
          setEventsError(String(err?.message || err || 'events-snapshot-failed'));
          setEventsLoading(false);
          console.warn('[EventContext] allEvents snapshot failed; retrying:', err);
          try { diagMarkError('eventList', err, { type: 'event.eventsSubscribe:onSnapshot:fail', retryMs: 1200 }); } catch {}
          try { if (unsub) { unsub(); unsub = null; } } catch {}
          scheduleRetry(1200);
        }
      );
    };

    startSubscribe();

    return () => {
      cancelled = true;
      clearRetry();
      try { if (unsub) unsub(); } catch {}
    };
  }, [applyEventsSnapshotToState, authStateTick]);

  const applyIncomingEventData = useCallback((raw, sourceEventId = eventId) => {
    const eventKey = String(sourceEventId || eventId || '');
    const withPV = normalizePublicView(raw || {});
    const withGate = normalizePlayerGate(withPV);

    try {
      const modeNow = normalizeMode(withGate?.mode || 'stroke');
      const field = participantsFieldByMode(modeNow);
      const primaryArr = Array.isArray(withGate?.[field]) ? normalizeParticipantsRoomFields(withGate[field]) : [];
      const legacyArr = Array.isArray(withGate?.participants) ? normalizeParticipantsRoomFields(withGate.participants) : [];
      const mergedArr = primaryArr.length ? mergeParticipantsById(primaryArr, legacyArr) : legacyArr;
      withGate[field] = mergedArr;
      withGate.participants = mergedArr;
    } catch {}

    try {
      const rootInputs = (withGate?.eventInputs && typeof withGate.eventInputs === 'object') ? { ...withGate.eventInputs } : {};
      const subInputs = eventInputsSubRef.current || {};
      // ★ SSOT: STEP3 입력 원본은 항상 root eventInputs 만 사용한다.
      // legacy subcollection(eventInputs)은 참고용 별도 필드로만 노출하여,
      // root 삭제 후 오래된 subcollection 값이 다시 합쳐져 되살아나는 현상을 막는다.
      withGate.eventInputs = rootInputs;
      withGate.eventInputsRoot = rootInputs;
      withGate.eventInputsSub = { ...subInputs };
    } catch {}

    const tagged = { ...withGate, __eventId: eventKey, id: withGate?.id || eventKey };
    setEventData(tagged);
    lastEventDataRef.current = tagged;
    try {
      diagMerge('eventContext', {
        lastApplyIncomingAt: Date.now(),
        eventId: eventKey || '',
        event: diagSummaryEvent(eventKey, tagged),
      });
      diagPush('timeline', {
        type: 'event.applyIncomingEventData',
        eventId: eventKey || '',
        participantsCount: Array.isArray(tagged?.participants) ? tagged.participants.length : 0,
        eventInputsCount: (tagged?.eventInputs && typeof tagged.eventInputs === 'object') ? Object.keys(tagged.eventInputs).length : 0,
      });
    } catch {}
    return tagged;
  }, [eventId]);

  const refreshEventNow = useCallback(async (opts = {}) => {
    if (!eventId) return;
    if (isDeletedEventId(eventId)) {
      clearCurrentEventSelection(eventId);
      return;
    }
    try { diagPush('timeline', { type: 'event.refreshEventNow:start', eventId, force: !!opts?.force }); } catch {}
    const force = !!opts?.force;
    const now = Date.now();
    if (!force) {
      if (now - (lastEventSnapshotAtRef.current || 0) < MANUAL_REFRESH_COOLDOWN_MS) return;
      if (now - (lastEventRefreshAtRef.current || 0) < MANUAL_REFRESH_COOLDOWN_MS) return;
    }
    lastEventRefreshAtRef.current = now;
    try {
      await ensureAuthed();
      const snap = await getDocFromServer(doc(db, 'events', eventId));
      if (snap.exists()) {
        lastEventSnapshotAtRef.current = Date.now();
        applyIncomingEventData(snap.data() || {}, eventId);
      }
    } catch (e) {
      try {
        const snap = await getDoc(doc(db, 'events', eventId));
        if (snap.exists()) {
          lastEventSnapshotAtRef.current = Date.now();
          const nextData = snap.data() || {};
          applyIncomingEventData(nextData, eventId);
          try {
            diagMerge('eventContext', { lastRefreshEventAt: Date.now(), eventId, event: diagSummaryEvent(eventId, nextData) });
            diagPush('timeline', { type: 'event.refreshEventNow:success', eventId, source: 'server' });
          } catch {}
        }
      } catch {}
    }
  }, [eventId, applyIncomingEventData, clearCurrentEventSelection, isDeletedEventId]);

  const refreshScoresNow = useCallback(async (opts = {}) => {
    if (!eventId) return;
    if (isDeletedEventId(eventId)) return;
    try { diagPush('timeline', { type: 'event.refreshScoresNow:start', eventId, force: !!opts?.force }); } catch {}
    if (document?.hidden) return;
    const force = !!opts?.force;
    const now = Date.now();
    if (!force) {
      if (now - (lastScoresSnapshotAtRef.current || 0) < MANUAL_REFRESH_COOLDOWN_MS) return;
      if (now - (lastScoresRefreshAtRef.current || 0) < MANUAL_REFRESH_COOLDOWN_MS) return;
    }
    lastScoresRefreshAtRef.current = now;
    try {
      await ensureAuthed();
      let snap = null;
      try {
        snap = await getDocsFromServer(collection(db, 'events', eventId, 'scores'));
      } catch {
        snap = await getDocs(collection(db, 'events', eventId, 'scores'));
      }
      const nextMap = {};
      snap.forEach((d) => {
        const data = d.data() || {};
        if (Object.prototype.hasOwnProperty.call(data, 'score')) nextMap[String(d.id)] = data.score ?? null;
      });
      if (!deepEqual(scoresMapRef.current || {}, nextMap || {})) {
        scoresMapRef.current = nextMap;
        setScoresMap(nextMap);
      }
      lastScoresSnapshotAtRef.current = Date.now();
      if (!scoresReadyRef.current) {
        scoresReadyRef.current = true;
        setScoresReady(true);
      }
    } catch {}
  }, [eventId, isDeletedEventId]);

  // 선택 이벤트 구독
  useEffect(() => {
    if (!eventId) {
      setEventData(null);
      lastEventDataRef.current = null;
      return;
    }
    if (isDeletedEventId(eventId)) {
      clearCurrentEventSelection(eventId);
      return;
    }
    let unsub = null;
    let cancelled = false;
    let retryTimer = null;

    const clearRetry = () => {
      try { if (retryTimer) clearTimeout(retryTimer); } catch {}
      retryTimer = null;
    };
    const scheduleRetry = (delay = 900) => {
      if (cancelled) return;
      clearRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        startSubscribe();
      }, delay);
    };

    const startSubscribe = async () => {
      if (cancelled) return;
      try { if (unsub) { unsub(); unsub = null; } } catch {}
      let u = null;
      try { u = await ensureAuthed(); } catch { u = auth.currentUser || null; }
      if (cancelled) return;
      if (!u) {
        scheduleRetry(900);
        return;
      }

      const docRef = doc(db, 'events', eventId);

      try {
        const snap = await getDocFromServer(docRef);
        if (!cancelled && snap.exists()) {
          lastEventSnapshotAtRef.current = Date.now();
          applyIncomingEventData(snap.data() || {}, eventId);
        }
      } catch {}

      if (cancelled) return;
      unsub = onSnapshot(
        docRef,
        { includeMetadataChanges: true },
        (snap) => {
          clearRetry();
          if (!snap.exists()) {
            clearCurrentEventSelection(eventId);
            return;
          }
          lastEventSnapshotAtRef.current = Date.now();
          applyIncomingEventData(snap.data(), eventId);
        },
        (err) => {
          console.warn('[EventContext] event snapshot failed; retrying:', err);
          try { if (unsub) { unsub(); unsub = null; } } catch {}
          scheduleRetry(1200);
        }
      );
    };

    startSubscribe();

    return () => {
      cancelled = true;
      clearRetry();
      try { if (unsub) unsub(); } catch {}
    };
  }, [eventId, applyIncomingEventData, clearCurrentEventSelection, isDeletedEventId, authStateTick]);
  useEffect(() => {
    if (!eventId) {
      eventInputsSubRef.current = {};
      return;
    }
    if (isPlayerRoute) {
      if (Object.keys(eventInputsSubRef.current || {}).length) {
        eventInputsSubRef.current = {};
        if (lastEventDataRef.current) applyIncomingEventData(lastEventDataRef.current, eventId);
      }
      return;
    }
    let unsub = null, cancelled = false;
    ensureAuthed().then((u) => {
      if (cancelled || !u) return;
      const colRef = collection(db, 'events', eventId, 'eventInputs');
      unsub = onSnapshot(colRef, (snap) => {
        const next = {};
        snap.forEach((d) => {
          const row = d.data() || {};
          const key = String(row?.evId || d.id || '').trim();
          if (!key) return;
          next[key] = row;
        });
        eventInputsSubRef.current = next;
        if (lastEventDataRef.current) {
          applyIncomingEventData(lastEventDataRef.current, eventId);
        }
      });
    });
    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, [eventId, isPlayerRoute, applyIncomingEventData]);


  useEffect(() => {
    if (!eventId) return;
    if (isPlayerRoute) return;

    let raf = 0;
    let lastScheduleAt = 0;
    const scheduleRefresh = (plan = { event: true, scores: true, force: false }) => {
      const now = Date.now();
      if (!plan?.force && now - lastScheduleAt < MANUAL_SYNC_RAF_MS) return;
      lastScheduleAt = now;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (plan?.event) refreshEventNow({ force: !!plan?.force });
        if (plan?.scores) refreshScoresNow({ force: !!plan?.force });
      });
    };

    const onFocus = () => scheduleRefresh({ event: true, scores: true });
    const onPageShow = () => scheduleRefresh({ event: true, scores: true });
    const onVisible = () => {
      try {
        if (document.visibilityState === 'visible') scheduleRefresh({ event: true, scores: true });
      } catch {
        scheduleRefresh({ event: true, scores: true });
      }
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisible);
    const unsubSync = subscribeEventSync(eventId, (payload = {}) => {
      const reason = String(payload?.reason || '');
      if (reason === 'upsertScores' || reason === 'resetScores') {
        scheduleRefresh({ event: false, scores: true, force: true });
        return;
      }
      scheduleRefresh({ event: true, scores: false, force: true });
    });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisible);
      try { unsubSync(); } catch {}
    };
  }, [eventId, isPlayerRoute, refreshEventNow, refreshScoresNow]);

  // ★ Player route 보강: direct-entry 직후에는 실시간 onSnapshot을 우선 믿고,
  // 스냅샷이 오래 멈췄을 때만 보강 refresh를 걸어 hydrate/refresh 중복을 줄인다.
  useEffect(() => {
    if (!eventId) return;
    if (!isPlayerRoute) return;

    let raf = 0;
    let intervalId = 0;
    let initialTimer = 0;
    let lastScheduleAt = 0;

    const isVisibleNow = () => {
      try { return document.visibilityState === 'visible'; } catch { return true; }
    };
    const isOnlineNow = () => {
      try { return navigator.onLine !== false; } catch { return true; }
    };
    const isPlanStale = (plan = { event: true, scores: true }) => {
      const now = Date.now();
      if (plan?.event) {
        const lastEventAt = Number(lastEventSnapshotAtRef.current || 0);
        if (!lastEventAt || (now - lastEventAt) >= PLAYER_ROUTE_REFRESH_STALE_MS) return true;
      }
      if (plan?.scores) {
        const lastScoresAt = Number(lastScoresSnapshotAtRef.current || 0);
        if (!lastScoresAt || (now - lastScoresAt) >= PLAYER_ROUTE_REFRESH_STALE_MS) return true;
      }
      return false;
    };

    const scheduleRefresh = (plan = { event: true, scores: true, force: false }) => {
      if (!isVisibleNow() || !isOnlineNow()) return;
      const now = Date.now();
      if (!plan?.force && now - lastScheduleAt < MANUAL_SYNC_RAF_MS) return;
      if (!isPlanStale(plan)) return;
      lastScheduleAt = now;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (plan?.event) refreshEventNow({ force: !!plan?.force });
        if (plan?.scores) refreshScoresNow({ force: !!plan?.force });
      });
    };

    const onFocus = () => scheduleRefresh({ event: true, scores: true, force: false });
    const onPageShow = () => scheduleRefresh({ event: true, scores: true, force: false });
    const onVisible = () => {
      if (isVisibleNow()) scheduleRefresh({ event: true, scores: true, force: false });
    };

    initialTimer = window.setTimeout(() => {
      scheduleRefresh({ event: true, scores: true, force: true });
    }, PLAYER_ROUTE_INITIAL_REFRESH_DELAY_MS);

    intervalId = window.setInterval(() => {
      scheduleRefresh({ event: true, scores: true, force: false });
    }, PLAYER_ROUTE_REFRESH_INTERVAL_MS);

    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (initialTimer) clearTimeout(initialTimer);
      if (intervalId) clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [eventId, isPlayerRoute, refreshEventNow, refreshScoresNow]);

  const loadEvent = useCallback(async (id) => {
    if (!id) return null;
    const targetId = String(id);

    const writeSelectedEventStorage = () => {
      try {
        // ✅ Player 라우트는 Admin 선택 대회(localStorage.eventId)를 절대 덮어쓰지 않습니다.
        if (isPlayerRoute) localStorage.setItem('player.eventId', targetId);
        else localStorage.setItem('eventId', targetId);
      } catch {}
    };

    // ✅ 이미 같은 대회 데이터가 로딩되어 있으면 eventData를 null로 비우지 않습니다.
    // - PlayerApp/각 STEP 화면에서 loadEvent가 여러 번 호출되어도 화면이 사라지지 않게 하는 핵심 가드입니다.
    const loadedId = String(lastEventDataRef.current?.__eventId || lastEventDataRef.current?.id || '');
    if (String(eventId || '') === targetId && loadedId === targetId && lastEventDataRef.current) {
      writeSelectedEventStorage();
      return targetId;
    }

    // ✅ 같은 eventId에 대한 prefetch가 진행 중이면 중복 실행하지 않습니다.
    if (loadEventInFlightRef.current?.[targetId]) {
      return loadEventInFlightRef.current[targetId];
    }

    const task = (async () => {
      if (isDeletedEventId(targetId)) {
        try {
          await ensureAuthed();
          const snap = await getDocFromServer(doc(db, 'events', targetId));
          if (!snap.exists()) {
            clearCurrentEventSelection(targetId);
            return null;
          }
          unmarkDeletedEventId(targetId);
        } catch {
          clearCurrentEventSelection(targetId);
          return null;
        }
      }

      const isSwitchingEvent = String(eventId || '') !== targetId;

      if (isSwitchingEvent) {
        await flushPendingEventWrite('loadEvent:switch');
      }

      // ✅ [EVENT-SSOT] 실제로 다른 대회로 전환할 때만 현재 데이터를 비웁니다.
      // 같은 대회를 다시 loadEvent 하는 경우까지 비우면 Player STEP3/STEP6가 깜박이거나 사라집니다.
      if (isSwitchingEvent) {
        setEventData(null);
        lastEventDataRef.current = null;
        setScoresMap({});
        scoresMapRef.current = {};
        setScoresReady(false);
        scoresReadyRef.current = false;
      }

      setEventId((prev) => (String(prev || '') === targetId ? prev : targetId));
      writeSelectedEventStorage();

      try {
        await ensureAuthed();
        let snap = null;
        try { snap = await getDocFromServer(doc(db, 'events', targetId)); }
        catch { snap = await getDoc(doc(db, 'events', targetId)); }
        if (snap && snap.exists()) applyIncomingEventData(snap.data() || {}, targetId);
      } catch (e) {
        console.warn('[EventContext] loadEvent prefetch failed:', e);
      }
      return targetId;
    })();

    loadEventInFlightRef.current = { ...(loadEventInFlightRef.current || {}), [targetId]: task };
    try {
      return await task;
    } finally {
      try {
        const next = { ...(loadEventInFlightRef.current || {}) };
        delete next[targetId];
        loadEventInFlightRef.current = next;
      } catch {}
    }
  }, [eventId, isPlayerRoute, isDeletedEventId, clearCurrentEventSelection, unmarkDeletedEventId, applyIncomingEventData, flushPendingEventWrite]);

  // 공용 업데이트(디바운스)
  const updateEvent = async (updates, opts = {}) => {
    if (!eventId || !updates || typeof updates !== 'object') return;
    const targetEventId = String(eventId);
    if (!isCurrentLoadedEventSafeForWrite(targetEventId)) {
      console.warn('[EventContext] skip updateEvent: loaded eventData does not match target eventId', { targetEventId, loadedEventId: lastEventDataRef.current?.__eventId || lastEventDataRef.current?.id });
      return;
    }
    if (isDeletedEventId(targetEventId)) {
      clearCurrentEventSelection(targetEventId);
      return;
    }
    await ensureAuthed();
    const { debounceMs = 400, ifChanged = true } = opts;

    const guardedUpdates = appendModeChangeAudit(guardEventModeUpdate({ ...updates }, lastEventDataRef.current || {}), lastEventDataRef.current || {});
    const enriched = enrichParticipantsDerived(guardedUpdates);
    // ✅ participants 저장 시, 모드별 필드(participantsStroke/participantsFourball)에도 같이 저장
    ensureModeSplitParticipants(enriched, lastEventDataRef.current?.mode || 'stroke');

    const before = lastEventDataRef.current || {};
    const pendingBefore = queuedUpdatesRef.current;
    const pendingBeforeEventId = String(pendingBefore?.eventId || '');
    if (pendingBefore && pendingBeforeEventId && pendingBeforeEventId !== targetEventId) {
      await flushPendingEventWrite('updateEvent:before-new-event');
    }
    if (ifChanged) {
      let changed = false;
      for (const k of Object.keys(enriched)) {
        if (!deepEqual(before?.[k], enriched[k])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
    }
    const prevPending = queuedUpdatesRef.current;
    const prevPayload = (prevPending && String(prevPending.eventId || '') === targetEventId && prevPending.payload && typeof prevPending.payload === 'object')
      ? prevPending.payload
      : {};
    queuedUpdatesRef.current = { eventId: targetEventId, payload: { ...prevPayload, ...enriched } };
    clearTimeout(debounceTimerRef.current);
    await new Promise((resolve) => {
      debounceTimerRef.current = setTimeout(async () => {
        const pending = queuedUpdatesRef.current;
        if (!pending || String(pending.eventId || '') !== targetEventId) { resolve(); return; }
        const toWrite = pending.payload || {};
        queuedUpdatesRef.current = null;
        try {
          if (isDeletedEventId(targetEventId)) return;
          const ref = doc(db, 'events', targetEventId);
          await updateDoc(ref, sanitizeUndefinedDeep(toWrite));
          lastEventDataRef.current = { ...(lastEventDataRef.current || {}), ...toWrite };
          setEventData((prev) => (prev ? { ...prev, ...toWrite } : toWrite));
          try { broadcastEventSync(targetEventId, { reason: 'updateEvent' }); } catch {}
        } catch (e) {
          if (isMissingDocError(e)) {
            markDeletedEventId(targetEventId);
            clearCurrentEventSelection(targetEventId);
          }
          console.warn('[EventContext] updateEvent (debounced) failed:', e, 'payload:', toWrite);
        } finally {
          resolve();
        }
      }, debounceMs);
    });
  };

  // 즉시 업데이트
  const updateEventImmediate = async (updates, ifChanged = true) => {
    if (!eventId || !updates || typeof updates !== 'object') return;
    const targetEventId = String(eventId);
    if (!isCurrentLoadedEventSafeForWrite(targetEventId)) {
      console.warn('[EventContext] skip updateEventImmediate: loaded eventData does not match target eventId', { targetEventId, loadedEventId: lastEventDataRef.current?.__eventId || lastEventDataRef.current?.id });
      return;
    }
    if (isDeletedEventId(targetEventId)) {
      clearCurrentEventSelection(targetEventId);
      return;
    }
    try { diagPush('timeline', { type: 'event.updateEventImmediate:start', eventId: targetEventId, keys: Object.keys(updates || {}) }); } catch {}
    await ensureAuthed();

    const guardedUpdates = appendModeChangeAudit(guardEventModeUpdate({ ...updates }, lastEventDataRef.current || {}), lastEventDataRef.current || {});
    const enriched = enrichParticipantsDerived(guardedUpdates);
    // ✅ participants 저장 시, 모드별 필드(participantsStroke/participantsFourball)에도 같이 저장
    ensureModeSplitParticipants(enriched, lastEventDataRef.current?.mode || 'stroke');

    const before = lastEventDataRef.current || {};
    const pendingBefore = queuedUpdatesRef.current;
    const pendingBeforeEventId = String(pendingBefore?.eventId || '');
    if (pendingBefore && pendingBeforeEventId && pendingBeforeEventId !== targetEventId) {
      await flushPendingEventWrite('updateEventImmediate:before-new-event');
    }
    if (ifChanged) {
      let changed = false;
      for (const k of Object.keys(enriched)) {
        if (!deepEqual(before?.[k], enriched[k])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
    }
    try {
      if (isDeletedEventId(targetEventId)) return;
      const ref = doc(db, 'events', targetEventId);
      await updateDoc(ref, sanitizeUndefinedDeep(enriched));

      // 즉시 저장 후 같은 대회 디바운스 큐/타이머만 정리
      try {
        const pendingAfter = queuedUpdatesRef.current;
        if (pendingAfter && String(pendingAfter.eventId || '') === targetEventId) {
          if (debounceTimerRef.current) {
            clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          queuedUpdatesRef.current = null;
        }
      } catch {}

      lastEventDataRef.current = { ...(lastEventDataRef.current || {}), ...enriched };
      setEventData((prev) => (prev ? { ...prev, ...enriched } : enriched));
      try {
        diagMerge('eventContext', { lastUpdateEventAt: Date.now(), eventId: targetEventId, lastUpdateKeys: Object.keys(enriched || {}) });
        diagPush('timeline', { type: 'event.updateEventImmediate:success', eventId: targetEventId, keys: Object.keys(enriched || {}) });
      } catch {}
      try { broadcastEventSync(targetEventId, { reason: 'updateEventImmediate' }); } catch {}
    } catch (e) {
      if (isMissingDocError(e)) {
        markDeletedEventId(targetEventId);
        clearCurrentEventSelection(targetEventId);
        console.warn('[EventContext] updateEventImmediate skipped: target event was already deleted.', e);
        return;
      }
      console.warn('[EventContext] updateEventImmediate failed:', e);
      try { diagPush('timeline', { type: 'event.updateEventImmediate:fail', eventId, error: String(e?.message || e || '') }); } catch {}
      throw e;
    }
  };

  const updateEventById = async (id, updates) => {
    if (!id || isDeletedEventId(id)) return;
    await ensureAuthed();
    let safeUpdates = updates || {};
    try {
      if (safeUpdates && typeof safeUpdates === 'object' && Object.prototype.hasOwnProperty.call(safeUpdates, 'mode')) {
        const snap = await getDocFromServer(doc(db, 'events', id));
        const current = snap.exists() ? (snap.data() || {}) : {};
        safeUpdates = appendModeChangeAudit(guardEventModeUpdate({ ...safeUpdates }, current), current);
      }
    } catch (e) {
      console.warn('[EventContext] updateEventById mode audit failed:', e);
    }
    await updateDoc(doc(db, 'events', id), sanitizeUndefinedDeep(safeUpdates));
    try { broadcastEventSync(id, { reason: 'updateEventById' }); } catch {}
  };

  const deleteEvent = async (id) => {
    if (!id) return;
    const targetEventId = String(id);
    // 대회 삭제는 Firestore Rules와 동일하게 a@a.com 이메일 기준으로 먼저 확인합니다.
    // Auth 계정 삭제/재생성으로 UID가 바뀌어도 이메일이 관리자이면 삭제를 허용합니다.
    await assertAdminForEventDelete();

    // 삭제 도중 다른 탭/화면의 늦은 저장(updateDoc)이 삭제 문서를 다시 살리거나
    // 하위 컬렉션만 남기는 것을 막기 위해 먼저 삭제 tombstone을 세웁니다.
    markDeletedEventId(targetEventId);
    cancelPendingEventWrites(targetEventId);

    try {
      await deleteKnownEventSubcollections(targetEventId);
      await verifyKnownEventSubcollectionsDeleted(targetEventId);
      await deleteDoc(doc(db, 'events', targetEventId));
      clearCurrentEventSelection(targetEventId);
      try { broadcastEventSync(targetEventId, { reason: 'deleteEvent' }); } catch {}
    } catch (e) {
      // 실제 삭제가 실패했다면 tombstone을 되돌려 목록/수정이 막히지 않게 합니다.
      unmarkDeletedEventId(targetEventId);
      console.warn('[EventContext] deleteEvent failed:', e);
      throw e;
    }
  };

  // 탭 이탈/가려짐 시 강제 플러시
  useEffect(() => {
    // ✅ 운영자 로그인 상태에서 참가자 화면(/player/*)도 동시에 사용할 수 있도록,
    //    참가자 라우트에서는 Admin 쪽 디바운스 큐 플러시를 막아
    //    (iOS/Safari에서 pagehide/visibilitychange가 자주 발생할 때)
    //    stale 데이터가 덮어쓰는 현상을 방지합니다.
    if (isPlayerRoute) return;

    const flush = () => {
      try {
        if (isPlayerRoute) return;
        const pending = queuedUpdatesRef.current;
        const pendingEventId = String(pending?.eventId || '');
        const pendingPayload = pending?.payload || null;
        if (!pendingEventId || !pendingPayload) return;
        if (isDeletedEventId(pendingEventId)) return;
        queuedUpdatesRef.current = null;
        try {
          if (debounceTimerRef.current) {
            clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
        } catch {}
        updateDoc(doc(db, 'events', pendingEventId), sanitizeUndefinedDeep(pendingPayload)).catch(() => {});
      } catch {}
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, [eventId, isPlayerRoute, isDeletedEventId]);

  // 언마운트 플러시 + stale 필드 필터링
  useEffect(() => {
    return () => {
      try {
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        const pending = queuedUpdatesRef.current;
        const pendingEventId = String(pending?.eventId || '');
        if (pending && pendingEventId && !isDeletedEventId(pendingEventId)) {
          queuedUpdatesRef.current = null;

          // 최신값과 다른 구버전 participants/roomTable은 저장에서 제외
          let toWrite = { ...(pending.payload || {}) };
          try {
            const current = lastEventDataRef.current || {};
            if (String(pendingEventId) === String(eventId || '')) {
              if ('participants' in toWrite && !deepEqual(toWrite.participants, current.participants)) {
                const { participants, ...rest } = toWrite;
                toWrite = rest;
              }
              if ('roomTable' in toWrite && !deepEqual(toWrite.roomTable, current.roomTable)) {
                const { roomTable, ...rest2 } = toWrite;
                toWrite = rest2;
              }
            }
          } catch {}

          if (Object.keys(toWrite).length > 0) {
            updateDoc(doc(db, 'events', pendingEventId), sanitizeUndefinedDeep(toWrite)).catch(() => {});
          }
        }
      } catch (e) {
        console.warn('[EventContext] unmount flush error:', e);
      }
    };
  }, [eventId, isDeletedEventId]);

  // eventInputs 저장은 Player/운영자 여러 화면에서 동시에 발생할 수 있으므로
  // 루트 eventInputs 전체 덮어쓰기 대신, 항상 서버 최신값을 기준으로 병합하는 공용 트랜잭션으로 통일합니다.
  const updateEventInputsTransaction = useCallback(async (targetEventId, buildNext, extra = {}) => {
    const eid = String(targetEventId || eventId || '');
    if (!eid || typeof buildNext !== 'function') return null;
    try { diagPush('timeline', { type: 'event.updateEventInputsTransaction:start', eventId: eid, extraKeys: Object.keys(extra || {}) }); } catch {}
    await ensureAuthed();
    // ✅ [히든이벤트 모바일 안정화] 이전 디바운스 큐에 저장된 eventInputs가
    // 현재 트랜잭션의 결과를 뒤늦게 덮는 순서 역전을 방지합니다.
    // 새 입력 변경은 반드시 이 동기화가 끝난 뒤 최신 서버 문서를 읽어 계산합니다.
    const pending = queuedUpdatesRef.current;
    if (pending && String(pending.eventId || '') === eid &&
        pending.payload && Object.prototype.hasOwnProperty.call(pending.payload, 'eventInputs')) {
      const flushed = await flushPendingEventWrite('before-eventInputs-transaction');
      if (!flushed) throw new Error('이전 이벤트 입력 저장이 아직 완료되지 않았습니다. 저장 상태를 확인한 후 다시 시도해주세요.');
    }
    let nextInputs = null;
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'events', eid);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('event-not-found');
      const current = snap.data() || {};
      const base = (current.eventInputs && typeof current.eventInputs === 'object') ? current.eventInputs : {};
      const built = buildNext(base, current);
      nextInputs = (built && typeof built === 'object') ? built : {};
      // extra가 함수이면 동일 트랜잭션에서 읽은 최신 문서를 기준으로 메타데이터를 구성합니다.
      // 이전의 객체형 extra 인자는 그대로 지원합니다.
      const resolvedExtra = typeof extra === 'function' ? extra(current) : extra;
      try {
        diagPush('timeline', {
          type: 'event.updateEventInputsTransaction:built',
          eventId: eid,
          beforeEventKeys: Object.keys(base || {}).length,
          afterEventKeys: Object.keys(nextInputs || {}).length,
        });
      } catch {}
      tx.update(ref, sanitizeUndefinedDeep({
        eventInputs: nextInputs,
        inputsUpdatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        ...(resolvedExtra && typeof resolvedExtra === 'object' ? resolvedExtra : {}),
      }));
    });
    if (String(eid) === String(eventId || '')) {
      lastEventDataRef.current = { ...(lastEventDataRef.current || {}), eventInputs: nextInputs };
      setEventData((prev) => (prev ? { ...prev, eventInputs: nextInputs } : { eventInputs: nextInputs }));
    }
    try {
      diagMerge('eventContext', { lastEventInputsTxAt: Date.now(), lastEventInputsTxEventId: eid, lastEventInputsTxCount: Object.keys(nextInputs || {}).length });
      diagPush('timeline', { type: 'event.updateEventInputsTransaction:success', eventId: eid, eventInputsCount: Object.keys(nextInputs || {}).length });
    } catch {}
    try { broadcastEventSync(eid, { reason: 'updateEventInputsTransaction' }); } catch {}
    return nextInputs;
  }, [eventId, flushPendingEventWrite]);

  // ✅ [히든 이벤트 모바일 단일 슬롯 트랜잭션]
  // 전체 eventInputs 객체를 재기록하지 않고 해당 이벤트 ID 한 칸만 갱신합니다.
  // 값 삭제는 Firestore FieldPath + deleteField로 처리하므로 다른 이벤트의 입력은 보존합니다.
  const updateEventInputSlotTransaction = useCallback(async (targetEventId, inputEventId, buildSlot, options = {}) => {
    const eid = String(targetEventId || eventId || '');
    const slotId = String(inputEventId || '');
    if (!eid || !slotId || typeof buildSlot !== 'function') throw new Error('이벤트 입력 저장 정보가 올바르지 않습니다.');
    await ensureAuthed();
    const pending = queuedUpdatesRef.current;
    if (pending && String(pending.eventId || '') === eid &&
        pending.payload && Object.prototype.hasOwnProperty.call(pending.payload, 'eventInputs')) {
      const flushed = await flushPendingEventWrite('before-eventInput-slot-transaction');
      if (!flushed) throw new Error('이전 이벤트 입력 저장을 완료하지 못했습니다.');
    }
    let resultSlot = null;
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'events', eid);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('event-not-found');
      const current = snap.data() || {};
      const base = current.eventInputs && typeof current.eventInputs === 'object' ? current.eventInputs : {};
      const oldSlot = base[slotId] && typeof base[slotId] === 'object' ? base[slotId] : {};
      const built = buildSlot(oldSlot, current);
      // null: 해당 슬롯 삭제, 객체: 해당 슬롯만 교체
      resultSlot = built === null ? null : sanitizeUndefinedDeep(built);
      const args = [
        new FieldPath('eventInputs', slotId),
        resultSlot === null ? deleteField() : resultSlot,
        'inputsUpdatedAt', serverTimestamp(),
        'updatedAt', serverTimestamp(),
      ];
      if (options?.resetToken != null) {
        args.push(new FieldPath('eventInputResets', slotId), options.resetToken);
      }
      tx.update(ref, ...args);
    });
    if (String(eventId || '') === eid) {
      const applySlot = (base) => {
        const next = { ...((base && typeof base === 'object') ? base : {}) };
        if (resultSlot === null) delete next[slotId];
        else next[slotId] = resultSlot;
        return next;
      };
      lastEventDataRef.current = {
        ...(lastEventDataRef.current || {}),
        eventInputs: applySlot(lastEventDataRef.current?.eventInputs),
      };
      setEventData((prev) => prev
        ? { ...prev, eventInputs: applySlot(prev.eventInputs) }
        : prev);
    }
    try { diagPush('timeline', {
      type: 'event.updateEventInputSlotTransaction:committed', eventId: eid,
      evId: slotId, deleted: resultSlot === null,
    }); } catch {}
    try { broadcastEventSync(eid, { reason: 'updateEventInputSlotTransaction' }); } catch {}
    return resultSlot;
  }, [eventId, flushPendingEventWrite]);

  // publicView 저장/로드 (로컬 미러 포함)
  const publicViewStorageKey = (id) => `roomTableSel:${id || eventId || ''}`;
  const savePublicViewToLocal = (pv) => {
    try {
      localStorage.setItem(publicViewStorageKey(), JSON.stringify(pv || {}));
    } catch {}
  };
  const loadPublicViewFromLocal = () => {
    try {
      const raw = localStorage.getItem(publicViewStorageKey());
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const updatePublicView = async (partial, opts = {}) => {
    const { viewKey } = opts || {};
    const currAll = (lastEventDataRef.current && lastEventDataRef.current.publicView) || {};

    if (viewKey === 'stroke' || viewKey === 'fourball') {
      await ensureAuthed();
      const currOne = currAll[viewKey] && typeof currAll[viewKey] === 'object' ? currAll[viewKey] : {};
      const hasMetrics = partial && (partial.visibleMetrics || partial.metrics);
      const nextOne = hasMetrics
        ? {
            ...currOne,
            visibleMetrics: { ...(currOne.visibleMetrics || {}), ...(partial.visibleMetrics || partial.metrics || {}) },
          }
        : { ...currOne, ...partial };
      const nextAll = { ...currAll, [viewKey]: nextOne };
      if (deepEqual(currAll, nextAll)) return;
      await updateEvent({ publicView: nextAll }, opts);
      try {
        savePublicViewToLocal(nextAll);
      } catch {}
      return;
    }

    const nextRoot = { ...currAll, ...partial };
    if (deepEqual(currAll, nextRoot)) return;
    await updateEvent({ publicView: nextRoot }, opts);
    try {
      savePublicViewToLocal(nextRoot);
    } catch {}
  };

  // 미니 이벤트 정의/입력(원본 유지)
  const addEventDef = async (def) => {
    await ensureAuthed();
    const base = lastEventDataRef.current || {};
    const list = Array.isArray(base.events) ? [...base.events] : [];
    list.push(def);
    await updateEventImmediate({ events: list });
  };
  const updateEventDef = async (eventDefId, partial) => {
    await ensureAuthed();
    const base = lastEventDataRef.current || {};
    const list = Array.isArray(base.events) ? [...base.events] : [];
    const next = list.map((d) => (d.id === eventDefId ? { ...d, ...partial } : d));
    await updateEventImmediate({ events: next });
  };
  const removeEventDef = async (eventDefId) => {
    await ensureAuthed();
    const base = lastEventDataRef.current || {};
    const list = Array.isArray(base.events) ? [...base.events] : [];
    const next = list.filter((d) => d.id !== eventDefId);
    const inputs = { ...(base.eventInputs || {}) };
    delete inputs[eventDefId];
    await updateEventImmediate({ events: next, eventInputs: inputs });
  };
  const setEventInput = async ({ eventDefId, target, key, value }) => {
    // ✅ [히든이벤트 모바일 안정화] 이벤트 입력은 화면 캐시 기반 전체 덮어쓰기를
    // 사용하지 않고, 다른 관리자/Player 입력과 동일하게 최신 문서 트랜잭션으로 병합합니다.
    await updateEventInputsTransaction(eventId, (freshBase) => {
      const all = { ...(freshBase || {}) };
      const slot = { ...(all[eventDefId] || {}) };
      const bucket = { ...(slot[target] || {}) };
      if (value === '' || value == null) {
        delete bucket[key];
      } else {
        bucket[key] = Number(value);
      }
      slot[target] = bucket;
      all[eventDefId] = slot;
      return all;
    });
  };

  // playerGate 저장 시 서버 타임스탬프도 함께 저장
  const gateStorageKey = (id) => `playerGate:${id || eventId || ''}`;
  const saveGateToLocal = (gate) => {
    try {
      localStorage.setItem(gateStorageKey(), JSON.stringify(gate || {}));
    } catch {}
  };
  const updatePlayerGate = async (partialGate) => {
    await ensureAuthed();
    const before = lastEventDataRef.current?.playerGate || defaultPlayerGate;
    const next = {
      steps: { ...(before.steps || {}), ...(partialGate?.steps || {}) },
      step1: { ...(before.step1 || {}), ...(partialGate?.step1 || {}) },
    };
    if (deepEqual(before, next)) return;
    saveGateToLocal(next);
    await updateEventImmediate({ playerGate: next, gateUpdatedAt: serverTimestamp() }, false);
  };

  // 이메일 화이트리스트(preMembers) 자동 클레임
  useEffect(() => {
    const uidRaw = auth?.currentUser?.uid || null;
    const emailRaw = auth?.currentUser?.email || null;
    const uid = uidRaw || null;
    const email = emailRaw ? String(emailRaw).toLowerCase() : null;
    const eid = eventId || null;
    if (!uid || !eid) return;

    (async () => {
      try {
        if (email) {
          const preRef = doc(db, 'events', eid, 'preMembers', email);
          const preSnap = await getDoc(preRef);
          if (preSnap.exists()) {
            const pre = preSnap.data();
            await setDoc(
              doc(db, 'events', eid, 'memberships', uid),
              {
                email,
                name: pre?.name ?? auth?.currentUser?.displayName ?? null,
                nickname: pre?.nickname ?? null,
                verified: true,
                claimedAt: serverTimestamp(),
              },
              { merge: true },
            );
            return;
          }
        }
        await setDoc(
          doc(db, 'events', eid, 'memberships', uid),
          {
            email: email || null,
            name: auth?.currentUser?.displayName ?? null,
          },
          { merge: true },
        );
      } catch (e) {
        console.warn('[EventContext] preMembers claim failed', e);
      }
    })();
  }, [eventId, auth?.currentUser?.uid, auth?.currentUser?.email]);

  // ───────────────────────────────────────────────
  // Admin↔Player 브리지
  // 1) Admin → Player : scores 서브컬렉션 업서트
  // 2) Player → Admin : scores 구독 → participants에 score만 즉시 머지(room은 제외)
  // ───────────────────────────────────────────────
  const upsertScores = async (payload = []) => {
    if (!eventId || !Array.isArray(payload) || payload.length === 0) return;
    await ensureAuthed();
    try {
      await Promise.all(
        payload.map((item) => {
          const it = item || {};
          const hasScore = Object.prototype.hasOwnProperty.call(it, 'score');
          const hasRoom = Object.prototype.hasOwnProperty.call(it, 'room') || Object.prototype.hasOwnProperty.call(it, 'roomNumber');
          if (!hasScore && !hasRoom) return Promise.resolve();

          const ref = doc(db, 'events', eventId, 'scores', String(it.id));
          const body = { updatedAt: serverTimestamp() };
          if (hasScore) body.score = it.score ?? null;
          if (hasRoom) {
            const roomValue = (it.room !== undefined && it.room !== null && it.room !== '') ? it.room : (it.roomNumber ?? null);
            body.room = roomValue ?? null;
            body.roomNumber = roomValue ?? null;
          }
          return setDoc(ref, body, { merge: true });
        }),
      );

      // 로컬 scoresMap도 즉시 반영(깜박임 최소화)
      try {
        const curr = scoresMapRef.current || {};
        let changed = false;
        const next = { ...curr };
        (payload || []).forEach((it) => {
          if (!it) return;
          const pid = String(it.id ?? '');
          if (!pid) return;
          if (Object.prototype.hasOwnProperty.call(it, 'score')) {
            next[pid] = it.score ?? null;
            changed = true;
          }
        });
        if (changed && !deepEqual(curr, next)) {
          scoresMapRef.current = next;
          setScoresMap(next);
        }
        if (!scoresReadyRef.current) {
          scoresReadyRef.current = true;
          setScoresReady(true);
        }
      } catch {}
    } catch (e) {
      console.warn('[EventContext] upsertScores failed:', e);
    }
    try { broadcastEventSync(eventId, { reason: 'upsertScores' }); } catch {}
  };


  // scores 구독: 쌍방향 실시간을 위해 scoresMap만 갱신 (participants에 미러링/루트 write 금지)
  useEffect(() => {
    if (!eventId) {
      scoresMapRef.current = {};
      setScoresMap({});
      scoresReadyRef.current = false;
      setScoresReady(false);
      return;
    }
    let unsub = null;
    let cancelled = false;

    // 새 이벤트로 바뀌면, 최초 스냅샷 도착 전까지는 기존 participants.score를 유지(깜박임 방지)
    scoresReadyRef.current = false;
    setScoresReady(false);

    ensureAuthed().then((u) => {
      if (cancelled || !u) return;
      const colRef = collection(db, 'events', eventId, 'scores');
      unsub = onSnapshot(colRef, (snap) => {
        const nextMap = {};
        snap.forEach((d) => {
          const s = d.data() || {};
          // key가 존재하면(null 포함) 그대로 반영
          if (Object.prototype.hasOwnProperty.call(s, 'score')) nextMap[String(d.id)] = s.score ?? null;
        });

        // 불필요한 리렌더 방지
        lastScoresSnapshotAtRef.current = Date.now();
        if (!deepEqual(scoresMapRef.current || {}, nextMap || {})) {
          scoresMapRef.current = nextMap;
          setScoresMap(nextMap);
        }
        if (!scoresReadyRef.current) {
          scoresReadyRef.current = true;
          setScoresReady(true);
        }
      });
    });

    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, [eventId]);

  // 참가자/관리자 공용: participants에 scoresMap을 overlay (화면 계산용)
  // - scores 스냅샷이 오기 전에는 participants.score 유지(깜박임 방지)
  // - 스냅샷 이후에는 scores가 SSOT: 문서가 없으면 null로 간주
  const overlayScoresToParticipants = (list = []) => {
    const base = Array.isArray(list) ? list : [];
    if (!base.length) return base;
    if (!scoresReadyRef.current) return base;

    const map = scoresMapRef.current || {};
    let changed = false;
    const next = base.map((p) => {
      const pid = String(p?.id ?? '');
      if (!pid) return p;

      const sc = Object.prototype.hasOwnProperty.call(map, pid) ? map[pid] : null;
      if ((p?.score ?? null) === (sc ?? null)) return p;
      changed = true;
      return { ...p, score: sc ?? null };
    });
    return changed ? next : base;
  };


  // 모드별 업로드 파일명 저장/조회(문서 + 로컬 미러)
  const uploadNameKey = (mode, id = eventId) => `uploadFileName:${id || ''}:${mode || 'stroke'}`;
  const getUploadFilename = (mode = lastEventDataRef.current?.mode || 'stroke') => {
    const ed = lastEventDataRef.current || {};
    const fromDoc = mode === 'fourball' ? ed.uploadFileNameFourball : ed.uploadFileNameStroke;
    if (fromDoc) return fromDoc;
    try {
      const raw = localStorage.getItem(uploadNameKey(mode));
      return raw || '';
    } catch {
      return '';
    }
  };
  const rememberUploadFilename = async (mode = lastEventDataRef.current?.mode || 'stroke', fileName = '') => {
    await ensureAuthed();
    try {
      localStorage.setItem(uploadNameKey(mode), fileName || '');
    } catch {}
    const partial =
      mode === 'fourball' ? { uploadFileNameFourball: fileName || '' } : { uploadFileNameStroke: fileName || '' };
    await updateEventImmediate(partial, false);
  };

  // 점수 초기화(서브컬렉션 삭제) — 초기화 정책: delete
  const resetScores = async () => {
    if (!eventId) return;
    await ensureAuthed();
    try {
      const snap = await getDocs(collection(db, 'events', eventId, 'scores'));
      const jobs = snap.docs.map((d) => deleteDoc(d.ref));
      if (jobs.length) await Promise.all(jobs);

      // 로컬 캐시도 즉시 비움
      scoresMapRef.current = {};
      setScoresMap({});
      scoresReadyRef.current = true; // 삭제 완료: 이제 scores가 SSOT
      setScoresReady(true);
    } catch (e) {
      console.warn('[EventContext] resetScores failed:', e);
    }
    try { broadcastEventSync(eventId, { reason: 'resetScores' }); } catch {}
  };


  // 업로드 명단 적용(점수 초기화 → participants 저장 → 파일명 기억)
  const applyNewRoster = async ({
    participants: roster = [],
    mode = lastEventDataRef.current?.mode || 'stroke',
    uploadFileName = '',
    clearScores = true,
  } = {}) => {
    try {
      if (clearScores) await resetScores();
      // ✅ 업로드 명단은 모드별 리스트로 완전 분리 저장
      await updateEventImmediate(
        {
          participants: roster || [],
          ...(mode === 'fourball' ? { participantsFourball: roster || [] } : { participantsStroke: roster || [] }),
        },
        false,
      );
      if (uploadFileName) await rememberUploadFilename(mode, uploadFileName);
    } catch (e) {
      console.warn('[EventContext] applyNewRoster failed:', e);
    }
  };

  // ✅ participants → rooms 스냅샷 저장 (/events/{eventId}/rooms + event.roomTable)
  async function persistRoomsFromParticipants(listOverride) {
    try {
      const eid = eventId;
      if (!eid) return;
      const list = Array.isArray(listOverride)
        ? normalizeParticipantsRoomFields(listOverride)
        : normalizeParticipantsRoomFields(lastEventDataRef.current?.participants || []);
      if (!Array.isArray(list)) return;

      // 1) participants 배열에서 방별 멤버 맵 구성
      const roomsById = {};
      for (const p of list) {
        const rm = resolveParticipantRoom(p);
        if (rm === undefined || rm === null || rm === '') continue;
        const key = String(rm);
        if (!roomsById[key]) roomsById[key] = [];
        roomsById[key].push({
          id: String(p?.id ?? ''),
          nickname: String(p?.nickname ?? ''),
          group: Number(p?.group ?? 0),
          handicap: Number(p?.handicap ?? 0),
          room: rm,
          roomNumber: rm,
          partner: p?.partner ?? p?.teammateId ?? p?.teammate ?? null,
        });
      }

      // 2) 하위 컬렉션 재구성
      const root = collection(db, 'events', eid, 'rooms');
      const existing = await getDocs(root);
      const delJobs = existing.docs.map((d) => deleteDoc(d.ref));
      if (delJobs.length) await Promise.all(delJobs);

      const setJobs = Object.entries(roomsById).map(([rid, members]) =>
        setDoc(doc(root, rid), { members, updatedAt: serverTimestamp() }),
      );
      if (setJobs.length) await Promise.all(setJobs);

      // 3) 이벤트 루트에도 roomTable 저장(경량 미러)
      await updateEventImmediate({ roomTable: roomsById }, false);
    } catch (err) {
      console.warn('[EventContext] persistRoomsFromParticipants error', err);
    }
  }

  return (
    <EventContext.Provider
      value={{
        allEvents,
        eventsLoading,
        eventsError,
        eventsHydratedAt,
        refreshEventsNow,
        eventId,
        eventData,
        setEventId,
        loadEvent,
        createEvent: async ({
          title,
          mode,
          id,
          dateStart = '',
          dateEnd = '',
          allowDuringPeriodOnly = false,
          accessStartAt = null,
          accessEndAt = null,
          accessUpdatedAt = null,
          timeStart = null,
          timeEnd = null,
        }) => {
          await ensureAuthed();
          const colRef = collection(db, 'events');
          const docRef = id ? doc(db, 'events', id) : doc(colRef);
          await setDoc(docRef, {
            title,
            mode,
            roomCount: 4,
            roomNames: Array(4).fill(''),
            roomCapacities: Array(4).fill(4),
            uploadMethod: '',
            uploadFileNameStroke: '',
            uploadFileNameFourball: '',
            participants: [],
            // ✅ 모드별 명단 분리 저장용(스트로크/포볼)
            participantsStroke: [],
            participantsFourball: [],
            dateStart,
            dateEnd,
            allowDuringPeriodOnly,
            accessStartAt,
            accessEndAt,
            accessUpdatedAt,
            timeStart: timeStart ?? null,
            timeEnd: timeEnd ?? null,
            publicView: {
              hiddenRooms: [],
              score: true,
              banddang: true,
              resultSort: 'room',
              finalResultSort: 'room',
              resultSortShared: false,
              finalResultSortShared: false,
              fourballTeamSort: 'room',
              teamSort: 'room',
              fourballTeamSortShared: false,
              teamSortShared: false,
              stroke: { hiddenRooms: [], visibleMetrics: { score: true, banddang: true } },
              fourball: { hiddenRooms: [], visibleMetrics: { score: true, banddang: true } },
            },
            playerGate: defaultPlayerGate,
            events: [],
            eventInputs: {},
          });
          unmarkDeletedEventId(docRef.id);
          return docRef.id;
        },
        updateEvent,
        updateEventImmediate,
        updateEventById,
        deleteEvent,
        updatePublicView,
        savePublicViewToLocal,
        loadPublicViewFromLocal,
        addEventDef,
        updateEventDef,
        removeEventDef,
        setEventInput,
        updateEventInputsTransaction,
        updateEventInputSlotTransaction,
        updatePlayerGate,
        scoresMap,
        scoresReady,
        overlayScoresToParticipants,
        upsertScores,
        getUploadFilename,
        rememberUploadFilename,
        applyNewRoster,
        resetScores,
        persistRoomsFromParticipants,
      }}
    >
      {children}
    </EventContext.Provider>
  );
}
