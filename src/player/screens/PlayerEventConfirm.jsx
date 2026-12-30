// /src/player/screens/PlayerEventConfirm.jsx
// 3×3 미니빙고의 방 순위에서 존빅과 빅빙고를 함께 표시합니다.
// 카드 폭 조정은 CSS에서 처리합니다.

import React, { useMemo, useContext, useEffect } from 'react';
import EventAttemptRanking, { isAttemptTemplate } from '../../components/EventAttemptRanking';
import { useNavigate, useParams } from 'react-router-dom';

import { PlayerContext } from '../../contexts/PlayerContext';
import { EventContext }   from '../../contexts/EventContext';
import useEffectivePlayerEventData from '../hooks/useEffectivePlayerEventData';
import { readPlayerAuthCode, readPlayerParticipant, readPlayerRoom, writePlayerParticipant, writePlayerRoom } from '../utils/playerState';
import StickyNavBar       from '../components/StickyNavBar';

import baseCss from './PlayerRoomTable.module.css';
import styles  from './PlayerRoomSelect.module.css';
import tCss    from './PlayerEventConfirm.module.css';

import { buildTeamsByRoom } from '../../events/utils';
import { computeGroupBattle } from '../../events/groupBattle';
import { computePickLineup, getPickLineupConfig } from '../../events/pickLineup';
import PickLineupPreview from '../../eventTemplates/pickLineup/PickLineupPreview';
import RankScoreGamePreview from '../../eventTemplates/rankScoreGame/RankScoreGamePreview';
import { computeHoleRankForce, defaultHoleRankForceParams, normalizeSelectedHoles as normalizeHoleRankSelectedHoles, normalizeSelectedSlots, normalizeForcedRanks } from '../../events/holeRankForce';
import { computeGroupRoomHoleBattle, defaultGroupRoomHoleBattleParams, normalizeGroupRoomHoleBattleParams } from '../../events/groupRoomHoleBattle';
import { computeBingo, defaultBingoParams, normalizeBingoSelectedHoles, normalizeBingoSpecialZones, normalizeBingoScoreHoleCount } from '../../events/bingo';
import { computeRankScoreGame, getRankScoreGameTarget, normalizeRankScoreGameParams } from '../../events/rankScoreGame';
import { computeHiddenEvent, normalizeHiddenEventParams } from '../../events/hiddenEvent';
import { filterSkillRoomEventParticipants } from '../../utils/skillRoom';


function normalizeResultEventParams(template, params, eventDef = null) {
  const src = (params && typeof params === 'object') ? params : {};
  if (template === 'hole-rank-force') {
    const base = { ...defaultHoleRankForceParams(), ...src };
    return {
      ...base,
      selectedHoles: normalizeHoleRankSelectedHoles(base.selectedHoles),
      selectedSlots: normalizeSelectedSlots(base.selectedSlots),
      forcedRanks: normalizeForcedRanks(base.forcedRanks),
    };
  }
  if (template === 'bingo') {
    const base = { ...defaultBingoParams(), ...src };
    return {
      ...base,
      selectedHoles: normalizeBingoSelectedHoles(base.selectedHoles),
      specialZones: normalizeBingoSpecialZones(base.specialZones),
      scoreHoleCount: normalizeBingoScoreHoleCount(base.scoreHoleCount),
    };
  }
  if (template === 'group-room-hole-battle') {
    const base = { ...defaultGroupRoomHoleBattleParams(), ...src };
    return normalizeGroupRoomHoleBattleParams(base);
  }
  if (template === 'pick-lineup') {
    const cfg = getPickLineupConfig(eventDef || { template, params: src });
    return { ...src, ...cfg };
  }
  if (template === 'group-battle') {
    return {
      ...src,
      mode: src?.mode || (Array.isArray(src?.groups) && src.groups.length ? 'group' : 'normal'),
      metric: src?.metric || 'result',
    };
  }
  if (template === 'rank-score-game') {
    return normalizeRankScoreGameParams(src);
  }
  if (template === 'hidden-event') {
    return normalizeHiddenEventParams(src);
  }
  return src;
}

function normalizeResultEventDef(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  const hiddenCfg = ev?.template === 'hidden-event' ? normalizeHiddenEventParams(ev?.params) : null;
  return {
    ...ev,
    enabled: ev?.enabled !== false,
    target: ev?.target || (ev?.template === 'hidden-event' ? (hiddenCfg.mode === 'fourball' ? 'team' : 'person') : (ev?.template === 'rank-score-game' ? getRankScoreGameTarget(ev?.params) : (ev?.template === 'group-battle' ? ((ev?.params?.mode || 'group') === 'group' ? 'group' : 'person') : 'person'))),
    rankOrder: ev?.rankOrder || (ev?.template === 'hidden-event' ? (hiddenCfg.mode === 'fourball' ? 'asc' : 'desc') : (ev?.template === 'rank-score-game' ? normalizeRankScoreGameParams(ev?.params).winnerOrder : 'asc')),
    params: normalizeResultEventParams(ev?.template, ev?.params, ev),
  };
}

function resolveConfirmParticipant(participants = [], eventId = '', seed = null, authCode = '') {
  const list = Array.isArray(participants) ? participants : [];
  const byId = (id) => list.find((p) => String(p?.id ?? '') === String(id ?? '')) || null;
  const byCode = (code) => list.find((p) => String(p?.authCode || '').trim() === String(code || '').trim()) || null;
  const byNick = (nickname) => list.find((p) => String(p?.nickname || '').trim() === String(nickname || '').trim()) || null;
  const cached = readPlayerParticipant(eventId, true);
  const cachedCode = readPlayerAuthCode(eventId, true);
  return (
    byId(seed?.id) ||
    byCode(seed?.authCode) ||
    byNick(seed?.nickname) ||
    byId(cached?.id) ||
    byCode(cached?.authCode) ||
    byNick(cached?.nickname) ||
    byCode(authCode) ||
    byCode(cachedCode) ||
    seed || cached || null
  );
}

function resolveConfirmRoom(participant, eventData, eventId, currentRoom) {
  const candidates = [
    participant?.room,
    participant?.roomNumber,
    currentRoom,
    eventData?.myRoom,
    eventData?.player?.room,
    eventData?.auth?.room,
    eventData?.currentRoom,
    readPlayerParticipant(eventId, true)?.room,
    readPlayerParticipant(eventId, true)?.roomNumber,
    readPlayerRoom(eventId, true),
  ];
  return candidates.map((v) => Number(v)).find((n) => Number.isFinite(n) && n >= 1) || null;
}

function getPreviewGroupNo(p) {
  const cand = p?.group ?? p?.groupNo ?? p?.groupNumber ?? p?.jo ?? p?.joNo ?? p?.groupIndex;
  const n = Number(cand);
  return Number.isFinite(n) ? n : NaN;
}

function buildJoRoomRows(personRowsBase = [], participants = [], roomCount = 0, roomNames = [], rankOrder = 'desc') {
  const byId = new Map((participants || []).map((p) => [String(p?.id), p]));
  const groupBuckets = new Map();

  (personRowsBase || []).forEach((row) => {
    const src = byId.get(String(row?.id)) || {};
    const groupNo = getPreviewGroupNo(src);
    const roomNo = Number(src?.room ?? row?.room ?? NaN);
    if (!Number.isFinite(groupNo) || !Number.isFinite(roomNo) || roomNo < 1) return;
    const safe = {
      id: row?.id,
      name: String(row?.name ?? src?.nickname ?? ''),
      room: roomNo,
      group: groupNo,
      score: Number(row?.score ?? 0),
      handicap: Number(src?.handicap ?? 0),
    };
    if (!groupBuckets.has(groupNo)) groupBuckets.set(groupNo, []);
    groupBuckets.get(groupNo).push(safe);
  });

  const roomMap = new Map(
    Array.from({ length: Math.max(0, Number(roomCount) || 0) }, (_, i) => {
      const roomNo = i + 1;
      return [roomNo, {
        room: roomNo,
        name: roomNames[roomNo - 1]?.trim() || `${roomNo}번방`,
        score: 0,
        detail: [],
      }];
    })
  );

  const sortDir = rankOrder === 'asc' ? 1 : -1;

  Array.from(groupBuckets.entries())
    .sort((a, b) => a[0] - b[0])
    .forEach(([groupNo, rows]) => {
      const ordered = [...rows].sort((a, b) => {
        if (a.score !== b.score) return sortDir * (a.score - b.score);
        if (a.handicap !== b.handicap) return a.handicap - b.handicap;
        if (a.room !== b.room) return a.room - b.room;
        return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
      });

      const maxPoint = ordered.length;
      let prevScore = null;
      let currentRank = 0;
      ordered.forEach((row, idx) => {
        if (idx === 0) {
          currentRank = 1;
          prevScore = row.score;
        } else if (row.score !== prevScore) {
          currentRank = idx + 1;
          prevScore = row.score;
        }
        const converted = Math.max(1, maxPoint - currentRank + 1);
        const bucket = roomMap.get(row.room);
        if (!bucket) return;
        bucket.score += converted;
        bucket.detail.push({
          id: row.id,
          name: row.name,
          group: groupNo,
          rawScore: row.score,
          rank: currentRank,
          converted,
        });
      });
    });

  const rows = Array.from(roomMap.values());
  rows.forEach((row) => {
    row.detail.sort((a, b) => {
      if (a.group !== b.group) return a.group - b.group;
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (b.converted !== a.converted) return b.converted - a.converted;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });
  });
  rows.sort((a, b) => b.score - a.score || a.room - b.room);
  return rows;
}

const asNum = (v) => (v === '' || v == null ? NaN : Number(v));
const isFiniteNum = (n) => Number.isFinite(n);

// 소수점 1자리 표시(정수면 소수점 생략)
const fmtScore = (n) => {
  if (!isFiniteNum(n)) return '-';
  const r = Math.round(n * 10) / 10;
  return (r % 1 === 0) ? String(r) : r.toFixed(1);
};

function evaluateValue(template, params, rawValue){
  const v = asNum(rawValue);
  if (!isFiniteNum(v)) return NaN;
  switch (template) {
    case 'number-convert': {
      const factor = asNum(params?.factor);
      return Number.isFinite(factor) ? v * factor : v;
    }
    case 'range-convert':
    case 'range-convert-bonus': {
      const table = Array.isArray(params?.table) ? params.table : [];
      for (const item of table) {
        const min = asNum(item?.min), max = asNum(item?.max);
        if (Number.isFinite(min) && Number.isFinite(max) && v >= min && v <= max) {
          return asNum(item?.score);
        }
      }
      return NaN;
    }
    case 'raw-number':
    default:
      return v;
  }
}
function aggregate(values, aggregator='sum'){
  const arr = (Array.isArray(values) ? values : []).map(asNum).filter(isFiniteNum);
  if (!arr.length) return NaN;
  switch (aggregator) {
    case 'avg':  return Math.round(arr.reduce((a,b)=>a+b,0) / arr.length);
    case 'best': return Math.min(...arr);
    case 'count':return arr.length;
    case 'sum':
    default:     return arr.reduce((a,b)=>a+b,0);
  }
}

function bonusMapFromParams(params){
  const rows = Array.isArray(params?.bonus) ? params.bonus : [];
  const map = {};
  rows.forEach(r => { if (r && r.label != null) map[String(r.label)] = Number(r.score||0); });
  return map;
}



function getEffectiveParticipants(eventData){
  const safeArr = (v) => (Array.isArray(v) ? v : []);
  const mode = (eventData?.mode === 'fourball' || eventData?.mode === 'agm') ? 'fourball' : 'stroke';
  const field = (mode === 'fourball') ? 'participantsFourball' : 'participantsStroke';
  const primary = safeArr(eventData?.[field]);
  const legacy = safeArr(eventData?.participants);
  if (!primary.length) {
    return legacy.map((p, i) => {
      const obj = (p && typeof p === 'object') ? p : {};
      const room = (obj?.room ?? obj?.roomNumber ?? null);
      return { ...obj, id: obj?.id ?? i, room, roomNumber: room };
    });
  }
  const map = new Map();
  legacy.forEach((p, i) => {
    const obj = (p && typeof p === 'object') ? p : {};
    const id = String(obj?.id ?? i);
    map.set(id, { ...(map.get(id) || {}), ...obj });
  });
  primary.forEach((p, i) => {
    const obj = (p && typeof p === 'object') ? p : {};
    const id = String(obj?.id ?? i);
    map.set(id, { ...(map.get(id) || {}), ...obj });
  });
  return Array.from(map.values()).map((p, i) => {
    const obj = (p && typeof p === 'object') ? p : {};
    const room = (obj?.room ?? obj?.roomNumber ?? null);
    return { ...obj, id: obj?.id ?? i, room, roomNumber: room };
  });
}

function foldAccum(obj, aggregator='sum'){
  const vals = Array.isArray(obj?.values) ? obj.values : [];
  return aggregate(vals, aggregator);
}

function buildPersonRowsForJoPreview(ev, participants = [], inputsByEvent = {}, roomNames = [], roomCount = 0) {
  if (!ev) return [];
  const evId = ev?.id;
  const template = ev?.template || 'raw-number';
  const params = ev?.params || {};
  const agg = params?.aggregator || 'sum';

  if (template === 'hole-rank-force') {
    const data = computeHoleRankForce(ev, participants, inputsByEvent, { roomNames, roomCount });
    return Array.isArray(data?.personRows)
      ? data.personRows.map((r) => ({ id: r.id, name: r.name, room: r.room, score: r.value }))
      : [];
  }

  if (template === 'bingo') {
    const data = computeBingo(ev, participants, inputsByEvent, { roomNames, roomCount });
    return Array.isArray(data?.personRows)
      ? data.personRows.map((r) => ({ id: r.id, name: r.name, room: r.room, score: r.value }))
      : [];
  }

  const scoreOfParticipant = (participant) => {
    const slot = inputsByEvent?.[evId]?.person?.[participant?.id];
    if (template === 'group-battle') {
      const data = computeGroupBattle(ev, participants, { roomNames });
      if (data?.kind !== 'person') return NaN;
      const hit = (data?.rows || []).find((row) => String(row?.id) === String(participant?.id));
      return Number(hit?.value);
    }

    if (template === 'group-room-hole-battle') {
      const data = computeGroupRoomHoleBattle(ev, participants, inputsByEvent?.[evId] || {}, { roomNames, roomCount });
      if (data?.kind !== 'person') return NaN;
      const hit = (data?.rows || []).find((row) => String(row?.participantId || row?.id) === String(participant?.id));
      return Number(hit?.value);
    }

    let val;
    if (typeof slot === 'object' && slot && Array.isArray(slot.values)) {
      if (template === 'range-convert-bonus' || (template === 'raw-number' && Array.isArray(params?.bonus) && params.bonus.length)) {
        const map = bonusMapFromParams(params);
        const vals = Array.isArray(slot.values) ? slot.values : [];
        const bons = Array.isArray(slot.bonus) ? slot.bonus : [];
        let total = 0;
        for (let i = 0; i < vals.length; i += 1) {
          const base = evaluateValue(template === 'raw-number' ? 'raw-number' : 'range-convert', params, vals[i]);
          total += (Number.isFinite(base) ? base : 0) + (map[String(bons[i] || '')] || 0);
        }
        val = total;
      } else {
        const folded = foldAccum(slot, agg);
        val = evaluateValue(template === 'range-convert-bonus' ? 'raw-number' : template, params, folded);
      }
    } else if ((template === 'range-convert-bonus' || template === 'raw-number') && typeof slot === 'object' && slot) {
      const base = evaluateValue(template === 'raw-number' ? 'raw-number' : 'range-convert', params, slot?.values ? slot.values[0] : slot);
      const map = bonusMapFromParams(params);
      const b = (Array.isArray(slot.bonus) ? slot.bonus[0] : slot.bonus);
      val = (Number.isFinite(base) ? base : 0) + (map[String(b || '')] || 0);
    } else {
      val = evaluateValue(template, params, slot);
    }
    return asNum(val);
  };

  return (participants || [])
    .map((p) => ({ id: p.id, name: p.nickname, room: p.room, score: scoreOfParticipant(p) }))
    .filter((row) => isFiniteNum(row.score));
}

export default function PlayerEventConfirm() {
  const nav = useNavigate();
  const { eventId: urlEventId } = useParams();

  const { roomCount, roomNames, participant: ctxParticipant, currentRoom: ctxCurrentRoom = null, participantReady = false, authCode = '' } = useContext(PlayerContext) || {};
  const { eventId, loadEvent, overlayScoresToParticipants } = useContext(EventContext) || {};
  const eventData = useEffectivePlayerEventData();

  useEffect(() => {
    if (urlEventId && urlEventId !== eventId && typeof loadEvent === 'function') {
      loadEvent(urlEventId);
    }
  }, [urlEventId, eventId, loadEvent]);
  const participantsBase = useMemo(
    () => getEffectiveParticipants(eventData),
    [eventData?.mode, eventData?.participants, eventData?.participantsStroke, eventData?.participantsFourball]
  );
  const participantsAll = useMemo(
    () => (typeof overlayScoresToParticipants === 'function' ? overlayScoresToParticipants(participantsBase) : participantsBase),
    [participantsBase, overlayScoresToParticipants]
  );
const events = useMemo(
    () => Array.isArray(eventData?.events) ? eventData.events.map(normalizeResultEventDef).filter(e => e?.enabled !== false) : [],
    [eventData?.events]
  );
  const inputsByEvent = eventData?.eventInputs || {};

  const effectiveRoomNames = useMemo(() => (Array.isArray(roomNames) && roomNames.length ? roomNames : (Array.isArray(eventData?.roomNames) ? eventData.roomNames : [])), [roomNames, eventData?.roomNames]);
  const effectiveRoomCount = useMemo(() => {
    const direct = Number(roomCount);
    if (Number.isFinite(direct) && direct > 0) return direct;
    const fromNames = Array.isArray(effectiveRoomNames) ? effectiveRoomNames.length : 0;
    const fromEvent = Number(eventData?.roomCount);
    return (Number.isFinite(fromEvent) && fromEvent > 0) ? fromEvent : fromNames;
  }, [roomCount, effectiveRoomNames, eventData?.roomCount]);

  // 본인/방 식별은 전체 참가자 기준으로 유지
  const viewParticipant = useMemo(() => resolveConfirmParticipant(participantsAll, eventId || urlEventId || '', ctxParticipant, authCode), [participantsAll, eventId, urlEventId, ctxParticipant, authCode]);
  const resolvedCurrentRoom = useMemo(() => resolveConfirmRoom(viewParticipant, eventData, eventId || urlEventId || '', ctxCurrentRoom), [viewParticipant, eventData, eventId, urlEventId, ctxCurrentRoom]);

  // ★ 실력방의 이벤트 미참여는 이벤트 결과 계산에만 적용
  const participants = useMemo(() => filterSkillRoomEventParticipants(
    eventData?.skillRoomConfig,
    participantsAll,
    { roomCount: effectiveRoomCount, participants: participantsAll }
  ), [eventData?.skillRoomConfig, effectiveRoomCount, participantsAll]);

  useEffect(() => {
    const eid = eventId || urlEventId || '';
    if (!eid) return;
    if (viewParticipant && participantReady) {
      try { writePlayerParticipant(eid, viewParticipant); } catch {}
    }
    if (Number.isFinite(Number(resolvedCurrentRoom)) && Number(resolvedCurrentRoom) >= 1) {
      try { writePlayerRoom(eid, resolvedCurrentRoom); } catch {}
    }
  }, [eventId, urlEventId, viewParticipant, participantReady, resolvedCurrentRoom]);

  const getRoomLabel = (idx1) => {
    const i = Number(idx1) - 1;
    if (Array.isArray(effectiveRoomNames) && effectiveRoomNames[i] && String(effectiveRoomNames[i]).trim()) {
      return String(effectiveRoomNames[i]).trim();
    }
    return `${idx1}번방`;
  };

  function buildScores(ev){
    const { id: evId, target = 'person', template='raw-number', params={}, rankOrder='asc' } = ev || {};
    const agg = params?.aggregator || 'sum';

    if (target === 'jo') {
      const baseRows = buildPersonRowsForJoPreview(ev, participants, inputsByEvent, effectiveRoomNames, effectiveRoomCount);
      const rows = buildJoRoomRows(baseRows, participants, effectiveRoomCount, effectiveRoomNames, rankOrder).map((row, i) => ({
        key: String(row?.room || i),
        rank: i + 1,
        label: row.name,
        value: row.score,
        detailText: Array.isArray(row.detail)
          ? row.detail.map((item) => `${item.group}조:${fmtScore(item.converted)}점(${item.rank}위/${fmtScore(item.rawScore)}개)`).join(' · ')
          : '',
      }));
      return { kind: 'jo', metricLabel: '배점', rows };
    }

    // ── hole-rank-force(홀별 강제 순위 점수) ─────────────────────
    if (template === 'hole-rank-force') {
      const data = computeHoleRankForce(ev, participants, inputsByEvent, { roomNames: effectiveRoomNames, roomCount: effectiveRoomCount });
      if (target === 'room') {
        const rows = (data.roomRows || []).map((r, i) => ({
          key: r.key || String(i),
          rank: i + 1,
          label: r.name,
          value: r.value,
        }));
        return { kind: 'room', metricLabel: '합계', rows };
      }
      if (target === 'team') {
        const rows = (data.teamRows || []).map((r, i) => ({
          key: r.key || String(i),
          rank: i + 1,
          label: r.label,
          value: r.value,
        }));
        return { kind: 'team', metricLabel: '합계', rows };
      }
      const rows = (data.personRows || []).map((r, i) => ({
        key: r.key || String(i),
        rank: i + 1,
        label: r.name,
        room: r.roomLabel || (r.room ? `${r.room}번방` : ''),
        value: r.value,
      }));
      return { kind: 'person', metricLabel: '합계', rows };
    }

    // ── pick-lineup(개인/조/투표 선택 대결) ─────────────────────
    if (template === 'pick-lineup') {
      const cfg = getPickLineupConfig(ev);
      if (cfg.mode === 'vote1' || cfg.mode === 'vote2') {
        return { kind: 'vote', metricLabel: '결과', rows: [], isPickLineupVote: true };
      }
      const data = computePickLineup(ev, participants, inputsByEvent?.[evId] || {}, { roomNames: effectiveRoomNames });
      const rows = (data?.rows || []).map((r, i) => ({
        key: r.key || String(i),
        rank: i + 1,
        label: r.name,
        room: r.roomLabel || (r.room ? `${r.room}번방` : ''),
        value: r.value,
      }));
      return { kind: 'person', metricLabel: '합계', rows };
    }

    // ── bingo(빙고) ───────────────────────────────────────────────
    if (template === 'bingo') {
      const data = computeBingo(ev, participants, inputsByEvent, { roomNames: effectiveRoomNames, roomCount: effectiveRoomCount });
      if (target === 'team') {
        const rows = (data.teamRows || []).map((r, i) => ({
          key: r.key || String(i),
          rank: i + 1,
          label: r.label,
          value: r.value,
        }));
        return { kind: 'team', metricLabel: '빙고', rows };
      }
      if (target === 'person') {
        const rows = (data.personRows || []).map((r, i) => ({
          key: r.key || String(i),
          rank: i + 1,
          label: r.name,
          room: r.roomLabel || (r.room ? `${r.room}번방` : ''),
          value: r.value,
        }));
        return { kind: 'person', metricLabel: '빙고', rows };
      }
      const bigMap = new Map((data.largeRoomRows || []).map((r) => [String(r?.key || r?.room || ''), r]));
      const rows = (data.roomRows || []).map((r, i) => ({
        key: r.key || String(i),
        rank: i + 1,
        label: r.name,
        value: r.value,
        bigValue: bigMap.get(String(r.key || r.room || ''))?.value ?? 0,
        zoneBigValue: bigMap.get(String(r.key || r.room || ''))?.zoneBigTotal ?? 0,
      }));
      return { kind: 'room', metricLabel: '빙고', showZoneBig: data.boardCellCount === 9, extraMetricLabel: data.boardCellCount === 9 ? '빅빙고' : '', rows };
    }

    // ── group-room-hole-battle(그룹/방 홀별 지목전) ───────────────
    if (template === 'group-room-hole-battle') {
      const data = computeGroupRoomHoleBattle(ev, participants, inputsByEvent?.[evId] || {}, { roomNames: effectiveRoomNames, roomCount: effectiveRoomCount });
      const metricLabel = data?.metric === 'match' ? '결과' : '합계';
      const rows = (data.rows || []).map((row, i) => ({
        key: row.key || String(i),
        rank: i + 1,
        label: row.name,
        value: data?.metric === 'match' ? NaN : row.value,
        displayText: data?.metric === 'match' ? String(row.displayValue || row.resultText || 'AS') : '',
      }));
      return { kind: data?.kind === 'group' ? 'group' : data?.kind === 'person' ? 'person' : 'room', metricLabel, rows };
    }


    // ── hidden-event(히든 이벤트) ─────────────────────────────
    if (template === 'hidden-event') {
      const hiddenParams = normalizeHiddenEventParams(params);
      const data = computeHiddenEvent(ev, participants, inputsByEvent?.[evId] || {}, { roomNames: effectiveRoomNames, roomCount: effectiveRoomCount });
      if (!hiddenParams.revealed) {
        return { kind: hiddenParams.mode === 'fourball' ? 'team' : 'person', metricLabel: '상태', rows: [] };
      }
      if (hiddenParams.mode === 'fourball') {
        const metricLabel = hiddenParams.pointType === 'converted' ? '환산점수' : '순위점수';
        if (target === 'room') {
          const rows = [...(data.roomRows || [])].sort((a, b) => {
            const diff = rankOrder === 'desc' ? (Number(b?.value || 0) - Number(a?.value || 0)) : (Number(a?.value || 0) - Number(b?.value || 0));
            if (diff) return diff;
            return Number(a?.room || 0) - Number(b?.room || 0);
          }).map((row, i) => ({
            key: row.key || String(i),
            rank: i + 1,
            label: row.label,
            value: row.value,
          }));
          return { kind: 'room', metricLabel, rows, isHiddenFourball: true };
        }
        // ★ hidden-fourball rank sync
        // 운영자 '히든/배정/방식'에서 사용하는 computeHiddenEvent()의 teamRows를
        // 그대로 사용한다. teamRows는 이미
        // ① 최종결과값(value) → ② G핸디 합계 낮은 팀 → ③ 팀명 순으로 정렬되고,
        // 같은 최종결과값 + 같은 G합은 공동순위(row.rank)까지 계산되어 있다.
        // Player STEP6에서 다시 정렬/순위계산하지 않아 운영자 기준과 100% 동일하게 유지한다.
        const rows = (data.teamRows || []).map((row, i) => ({
          key: row.key || String(i),
          rank: row.rank || i + 1,
          label: row.label,
          value: row.eventScore ?? row.value,
          bigValue: row.value,
        }));
        return { kind: 'team', metricLabel, extraMetricLabel: '최종결과', rows, isHiddenFourball: true };
      }
      if (target === 'room') {
        const map = new Map();
        for (let r = 1; r <= effectiveRoomCount; r += 1) {
          map.set(r, { key: String(r), room: r, label: getRoomLabel(r), value: 0 });
        }
        (data.matchRows || []).forEach((row) => {
          const roomNo = Number(row?.room ?? 0);
          if (!Number.isFinite(roomNo) || roomNo < 1) return;
          if (!map.has(roomNo)) map.set(roomNo, { key: String(roomNo), room: roomNo, label: getRoomLabel(roomNo), value: 0 });
          const bucket = map.get(roomNo);
          bucket.value += Number(row?.point ?? 0) || 0;
        });
        const rows = Array.from(map.values()).sort((a, b) => {
          const diff = rankOrder === 'desc' ? (b.value - a.value) : (a.value - b.value);
          if (diff) return diff;
          return a.room - b.room;
        }).map((row, i) => ({ ...row, rank: i + 1 }));
        return { kind: 'room', metricLabel: '합산점수', rows };
      }
      const rows = [...(data.matchRows || [])].sort((a, b) => {
        const diff = rankOrder === 'desc' ? (Number(b?.point || 0) - Number(a?.point || 0)) : (Number(a?.point || 0) - Number(b?.point || 0));
        if (diff) return diff;
        return String(a?.name || '').localeCompare(String(b?.name || ''), 'ko');
      }).map((row, i) => ({
        key: row.key || String(i),
        rank: i + 1,
        label: row.name,
        room: row.opponentName,
        value: row.point,
        status: row.status,
        displayText: row.resultText,
        bigDisplayText: `${fmtScore(row.value)}:${fmtScore(row.opponentValue)}${row.mutual ? ` / 맞지목 ${row.mutualPoint > 0 ? '+' : ''}${fmtScore(row.mutualPoint)}` : ''}${row.selectionPoint ? ` / ${row.selectionPointKind === 'upward' ? '상향' : '하향'} ${row.selectionPoint > 0 ? '+' : ''}${fmtScore(row.selectionPoint)}` : ''}`,
      }));
      return { kind: 'person', metricLabel: '승패', extraMetricLabel: '결과', personHeader: '선택자', roomHeader: '상대방', rows, isHiddenPersonal: true };
    }

    // ── rank-score-game(대회 순위 점수 게임) ─────────────────────
    if (template === 'rank-score-game') {
      const rankParams = normalizeRankScoreGameParams({ ...(params || {}), winnerOrder: rankOrder || params?.winnerOrder });
      const rankEvent = { ...ev, params: rankParams, rankOrder: rankOrder || rankParams.winnerOrder };
      const data = computeRankScoreGame(rankEvent, participants, inputsByEvent?.[evId] || {}, { roomNames: effectiveRoomNames, roomCount: effectiveRoomCount });
      const metricLabel = rankParams.pointType === 'rank' ? '순위점수' : '환산점수';

      if (target === 'team') {
        const rows = (data.teamRows || []).map((r, i) => ({
          key: r.key || String(i),
          rank: r.displayRank || i + 1,
          label: rankParams.revealed === false && (rankParams.gameType === 'randomPair' || rankParams.gameType === 'directPair') ? '비공개' : (r.label || r.name),
          value: rankParams.revealed === false && (rankParams.gameType === 'randomPair' || rankParams.gameType === 'directPair') ? '-' : r.value,
        }));
        return { kind: 'team', metricLabel, rows };
      }

      if (target === 'room') {
        const rows = (data.roomRows || []).map((r, i) => ({
          key: r.key || String(i),
          rank: r.displayRank || i + 1,
          label: r.label || r.name,
          value: r.value,
        }));
        return { kind: 'room', metricLabel, rows };
      }

      const rows = (data.personRows || []).map((r, i) => ({
        key: r.key || String(i),
        rank: r.displayRank || i + 1,
        label: r.name,
        room: r.roomLabel || (r.room ? `${r.room}번방` : ''),
        value: r.value,
      }));
      return { kind: 'person', metricLabel, rows };
    }

    // ── group-battle(그룹/개인 대결) ───────────────────────────────
    // - 입력 이벤트가 아니므로 inputsByEvent를 사용하지 않음
    // - metric=result 인 경우: (점수 - (이벤트 전용 오버라이드 G핸디)) 합산
    if (template === 'group-battle') {
      const data = computeGroupBattle(ev, participants, { roomNames: effectiveRoomNames });
      const metricLabel = (data?.metric === 'score') ? '점수' : '결과';

      if (data?.kind === 'group') {
        const rows = (data.rows || []).map((g, i) => ({
          key: g.key || g.name || String(i),
          rank: i + 1,
          label: g.name,
          value: g.value,
        }));
        return { kind: 'group', metricLabel, rows };
      }

      // 일반모드(개인선택)도 Player STEP6에서는 개인 순위로 출력
      const rows = (data?.rows || []).map((r, i) => ({
        key: r.id || String(i),
        rank: i + 1,
        label: r.name,
        room: r.roomLabel || (r.room ? `${r.room}번방` : ''),
        value: r.value,
      }));
      return { kind: 'person', metricLabel, rows };
    }
    if (target === 'person') {
      const rows = participants.map(p => {
        const slot = inputsByEvent?.[evId]?.person?.[p.id];
        let val;
        if (typeof slot === 'object' && slot && Array.isArray(slot.values)) {
          let folded;
          if (template === 'range-convert-bonus' || (template === 'raw-number' && Array.isArray(params?.bonus) && params.bonus.length)) {
            const map = bonusMapFromParams(params);
            const vals = Array.isArray(slot.values) ? slot.values : [];
            const bons = Array.isArray(slot.bonus) ? slot.bonus : [];
            let total = 0;
            for (let i=0;i<vals.length;i++){
              const base = evaluateValue(template === 'raw-number' ? 'raw-number' : 'range-convert', params, vals[i]);
              total += (Number.isFinite(base)? base : 0) + (map[String(bons[i]||'')] || 0);
            }
            folded = total;
          } else {
            folded = foldAccum(slot, agg);
          }
          val = evaluateValue(template === 'range-convert-bonus' ? 'raw-number' : template, params, folded);
        } else {
          if ((template === 'range-convert-bonus' || template === 'raw-number') && typeof slot === 'object' && slot){
          const base = evaluateValue(template === 'raw-number' ? 'raw-number' : 'range-convert', params, slot?.values ? slot.values[0] : slot);
          const map = bonusMapFromParams(params);
          const b = (Array.isArray(slot.bonus) ? slot.bonus[0] : slot.bonus);
          val = (Number.isFinite(base)? base:0) + (map[String(b||'')]||0);
        } else {
          val = evaluateValue(template, params, slot);
        }
        }
        return { key: String(p.id), label: String(p.nickname || ''), room: p.room ? getRoomLabel(p.room) : '-', value: asNum(val) };
      }).filter(r => isFiniteNum(r.value));

      rows.sort((a,b)=> rankOrder==='desc' ? b.value - a.value : a.value - b.value);
      rows.forEach((r,i)=> r.rank = i+1);
      return { kind:'person', rows };
    }

    if (target === 'room') {
      const roomTotal = Number(effectiveRoomCount || 0);
      const byRoom = Array.from({ length: roomTotal }, (_,i)=>i+1).map(idx1 => {
        const inRoom = participants.filter(p => Number(p?.room) === idx1);
        const vals = inRoom.map(p => {
          const slot = inputsByEvent?.[evId]?.person?.[p.id];
          let per;
          if (typeof slot === 'object' && slot && Array.isArray(slot.values)){
            if (template === 'range-convert-bonus' || (template === 'raw-number' && Array.isArray(params?.bonus) && params.bonus.length)){
              const map = bonusMapFromParams(params);
              let total=0; const vals=slot.values||[]; const bons=slot.bonus||[];
              for (let i=0;i<vals.length;i++){
                const base = evaluateValue(template === 'raw-number' ? 'raw-number' : 'range-convert', params, vals[i]);
                total += (Number.isFinite(base)?base:0) + (map[String(bons[i]||'')]||0);
              }
              per = total;
            } else per = foldAccum(slot, agg);
          } else per = asNum(slot);
          return evaluateValue((template==='range-convert-bonus' || (template==='raw-number' && Array.isArray(params?.bonus) && params.bonus.length)) ? 'raw-number' : template, params, per);
        }).filter(isFiniteNum);
        const value = aggregate(vals, agg);
        return { key: String(idx1), label: getRoomLabel(idx1), value: asNum(value) };
      }).filter(r => isFiniteNum(r.value));

      byRoom.sort((a,b)=> rankOrder==='desc' ? b.value - a.value : a.value - b.value);
      byRoom.forEach((r,i)=> r.rank = i+1);
      return { kind:'room', rows: byRoom };
    }

    if (target === 'team') {
      let teamsByRoom = [];
      try {
        const built = buildTeamsByRoom(participants, Number(roomCount || 0));
        teamsByRoom = Array.isArray(built?.teamsByRoom) ? built.teamsByRoom : [];
      } catch { teamsByRoom = []; }

      const rows = [];
      teamsByRoom.forEach(team => {
        const members = Array.isArray(team?.members) ? team.members : [];
        const vals = members
          .map(m => {
            const slot = inputsByEvent?.[evId]?.person?.[m?.id];
            let per;
            if (typeof slot === 'object' && slot && Array.isArray(slot.values)){
              if (template === 'range-convert-bonus' || (template === 'raw-number' && Array.isArray(params?.bonus) && params.bonus.length)){
                const map = bonusMapFromParams(params);
                let total=0; const vals=slot.values||[]; const bons=slot.bonus||[];
                for (let i=0;i<vals.length;i++){
                  const base = evaluateValue(template === 'raw-number' ? 'raw-number' : 'range-convert', params, vals[i]);
                  total += (Number.isFinite(base)?base:0) + (map[String(bons[i]||'')]||0);
                }
                per = total;
              } else per = foldAccum(slot, agg);
            } else per = asNum(slot);
            return evaluateValue((template==='range-convert-bonus' || (template==='raw-number' && Array.isArray(params?.bonus) && params.bonus.length)) ? 'raw-number' : template, params, per);
          })
          .filter(isFiniteNum);

        const value = aggregate(vals, agg);
        const roomNo = Number(team?.roomIdx) + 1;
        const teamName = (team?.key && String(team.key).includes('-')) ? String(team.key).split('-')[1] : 'A';

        rows.push({ key: String(team?.key ?? `room${roomNo}-A`), label: `${getRoomLabel(roomNo)} ${teamName}팀`, value: asNum(value) });
      });

      const filtered = rows.filter(r => isFiniteNum(r.value));
      filtered.sort((a,b)=> rankOrder==='desc' ? b.value - a.value : a.value - b.value);
      filtered.forEach((r,i)=> r.rank = i+1);
      return { kind:'team', rows: filtered };
    }

    return { kind:'person', rows: [] };
  }

  const results = useMemo(() => {
    return events.map(ev => ({ ev, res: buildScores(ev) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(events), JSON.stringify(inputsByEvent), JSON.stringify(participants), effectiveRoomCount, JSON.stringify(effectiveRoomNames)]);

  return (
    <div className={styles.container} style={{ paddingBottom: 160 }}>
      {false && (
        <div className={styles.notice} style={{ marginTop: 12 }}>
          최종 확인을 마치셨다면 ‘홈’으로 이동해 주세요.
        </div>
      )}

      <div className={baseCss.page}>
        <div className={baseCss.content}>

          {results.map(({ ev, res }) => {
            const title = ev?.title || '이벤트';
            const isPickLineup = ev?.template === 'pick-lineup';
            const pickLineupCfg = isPickLineup ? getPickLineupConfig(ev) : null;
            const isPickLineupRevealed = !isPickLineup || !!pickLineupCfg?.selectionRevealed;
            const isPickLineupVote = isPickLineup && ['vote1', 'vote2'].includes(pickLineupCfg?.mode);

            // 개인/조 선택 대결(투표1/투표2 포함)은 운영자의 공개/비공개 상태를
            // Player STEP3뿐 아니라 STEP6 결과 화면에도 동일하게 적용합니다.
            if (isPickLineup && !isPickLineupRevealed) {
              return (
                <div key={ev.id} className={`${baseCss.card} ${tCss.eventCard}`}>
                  <div className={baseCss.cardHeader}>
                    <div className={`${baseCss.cardTitle} ${tCss.eventTitle}`}>
                      {title} <span style={{ color:'#9aa3ad', fontWeight:400, marginLeft:6 }}>· 비공개</span>
                    </div>
                  </div>
                  <div style={{ padding: '18px 12px', textAlign: 'center', color: '#98a2b3', fontWeight: 700 }}>
                    운영자가 공개하면 결과가 표시됩니다.
                  </div>
                </div>
              );
            }

            if (isPickLineupVote) {
              return (
                <div key={ev.id} className={`${baseCss.card} ${tCss.eventCard}`}>
                  <div className={baseCss.cardHeader}>
                    <div className={`${baseCss.cardTitle} ${tCss.eventTitle}`}>
                      {title} <span style={{ color:'#9aa3ad', fontWeight:400, marginLeft:6 }}>· 투표 결과</span>
                    </div>
                  </div>
                  <div style={{ padding: '10px 12px 14px' }}>
                    <PickLineupPreview
                      eventDef={ev}
                      participants={participants}
                      inputs={inputsByEvent?.[ev.id] || {}}
                      roomNames={effectiveRoomNames}
                      roomCount={effectiveRoomCount}
                      viewTab="vote"
                    />
                  </div>
                </div>
              );
            }

            // 대회 순위 점수 게임은 운영자 미리보기와 동일한 컴포넌트를 사용하여
            // 방/팀별 순위와 각 참가자의 순위점수·산정순위를 함께 표시합니다.
            if (ev?.template === 'rank-score-game') {
              const rankCfg = normalizeRankScoreGameParams(ev?.params);

              // 관리자 '히든/배정/취소'의 공개/비공개 상태를 Player STEP6에도 동일하게 적용합니다.
              if (rankCfg.revealed === false) {
                return (
                  <div key={ev.id} className={`${baseCss.card} ${tCss.eventCard}`}>
                    <div className={baseCss.cardHeader}>
                      <div className={`${baseCss.cardTitle} ${tCss.eventTitle}`}>
                        {title} <span style={{ color:'#9aa3ad', fontWeight:400, marginLeft:6 }}>· 비공개</span>
                      </div>
                    </div>
                    <div style={{ padding: '18px 12px', textAlign: 'center', color: '#98a2b3', fontWeight: 700 }}>
                      운영자가 공개하면 결과가 표시됩니다.
                    </div>
                  </div>
                );
              }

              const rankTarget = ev?.target || getRankScoreGameTarget(rankCfg);
              const rankViewTab = rankTarget === 'team' ? 'team' : (rankTarget === 'room' ? 'room' : 'person');
              const rankUnit = rankViewTab === 'team' ? '팀' : (rankViewTab === 'room' ? '방' : '개인');
              return (
                <div key={ev.id} className={`${baseCss.card} ${tCss.eventCard}`}>
                  <div className={baseCss.cardHeader}>
                    <div className={`${baseCss.cardTitle} ${tCss.eventTitle}`}>
                      {title} <span style={{ color:'#9aa3ad', fontWeight:400, marginLeft:6 }}>· {rankUnit} 순위</span>
                    </div>
                  </div>
                  <div style={{ padding: '10px 12px 14px' }}>
                    <RankScoreGamePreview
                      eventDef={ev}
                      participants={participants}
                      inputs={inputsByEvent?.[ev.id] || {}}
                      roomNames={effectiveRoomNames}
                      roomCount={effectiveRoomCount}
                      viewTab={rankViewTab}
                    />
                  </div>
                </div>
              );
            }

            const unit  = res.kind === 'person' ? '개인' : (res.kind === 'team' ? '팀' : (res.kind === 'group' ? '그룹' : (res.kind === 'jo' ? '조' : '방')));
            const hasExtraMetric = !!res.extraMetricLabel;
            return (
              <div key={ev.id} className={`${baseCss.card} ${tCss.eventCard}`}>
                <div className={baseCss.cardHeader}>
                  <div className={`${baseCss.cardTitle} ${tCss.eventTitle}`}>
                    {title} <span style={{ color:'#9aa3ad', fontWeight:400, marginLeft:6 }}>· {unit} 순위</span>
                  </div>
                </div>

                {isAttemptTemplate(ev) && ev.attemptRankVisible === true && (
                  <EventAttemptRanking key={ev.id} eventDef={ev} participants={participants}
                    inputs={inputsByEvent?.[ev.id] || {}} roomNames={effectiveRoomNames} />
                )}
                <div className={`${baseCss.tableWrap} ${tCss.noOverflow} ${res.showZoneBig ? tCss.miniBingoWrap : ''}`}>
                  <table className={`${tCss.table} ${tCss['kind-' + res.kind]} ${res.isHiddenPersonal ? tCss.hiddenPersonalTable : ''}`}>
                    <colgroup>
                      <col style={{ width: res.showZoneBig ? '15%' : (res.isHiddenPersonal ? 44 : (res.isHiddenFourball ? 46 : 56)) }} />
                      {res.kind === 'person' && <col style={{ width: res.isHiddenPersonal ? '27%' : '50%' }} />}
                      <col style={res.isHiddenPersonal ? { width: '27%' } : (res.isHiddenFourball ? { width: '54%' } : undefined)} />
                      {res.showZoneBig && <col style={{ width: '16%' }} />}
                      {hasExtraMetric && <col style={{ width: res.showZoneBig ? '19%' : (res.isHiddenPersonal ? 48 : 58) }} />}
                      <col style={{ width: res.showZoneBig ? '16%' : (res.isHiddenPersonal ? 48 : (res.isHiddenFourball ? 78 : 80)) }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th className={tCss.cell}>순위</th>
                        {res.kind === 'person' && <th className={tCss.cell}>{res.personHeader || '닉네임'}</th>}
                        <th className={tCss.cell}>{res.roomHeader || (res.kind === 'room' ? '방' : res.kind === 'team' ? '팀' : (res.kind === 'group' ? '그룹' : (res.kind === 'jo' ? '방' : '방')))}</th>
                        {res.showZoneBig && <th className={tCss.cell} style={{ color: '#dc2626' }}>존빅</th>}
                        {hasExtraMetric && <th className={tCss.cell} style={{ color: '#2563eb' }}>{res.extraMetricLabel}</th>}
                        <th className={tCss.cell}>{res.metricLabel || '점수'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {res.rows.length === 0 && (
                        <tr>
                          <td className={tCss.cell} colSpan={(res.kind==='person' ? 4 : 3) + (hasExtraMetric ? 1 : 0) + (res.showZoneBig ? 1 : 0)} style={{ color:'#999' }}>
                            입력된 데이터가 없습니다.
                          </td>
                        </tr>
                      )}
                      {res.rows.map(row => (
                        <tr key={row.key}>
                          <td className={tCss.cell}>{row.rank}</td>
                          {res.kind === 'person' && <td className={tCss.cell}>{row.label}</td>}
                          <td className={tCss.cell}>
                            {res.kind === 'person' ? (row.room || '-') : row.label}
                          </td>
                          {res.showZoneBig && <td className={tCss.cell} style={{ color: '#dc2626' }}>{fmtScore(row.zoneBigValue)}</td>}
                          {hasExtraMetric && <td className={tCss.cell} style={{ color: '#2563eb', fontWeight: res.isHiddenFourball ? 900 : undefined }}>{row.bigDisplayText ? row.bigDisplayText : (row.bigValue == null ? '' : fmtScore(row.bigValue))}</td>}
                          <td className={tCss.cell} style={{ color: res.isHiddenFourball ? '#be123c' : (res.isHiddenPersonal && row.status === 'win' ? '#1d4ed8' : (res.isHiddenPersonal && row.status === 'lose' ? '#be123c' : undefined)), fontWeight: res.isHiddenFourball || res.isHiddenPersonal ? 900 : undefined }}>{row.displayText ? row.displayText : fmtScore(row.value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}

          <div className={baseCss.footerNav}>
            <button
              className={`${baseCss.navBtn} ${baseCss.navPrev}`}
              onClick={() => nav(`/player/home/${eventId || urlEventId}/5`)}
            >
              ← 이전
            </button>
            <button
              className={`${baseCss.navBtn} ${baseCss.navNext}`}
              onClick={() => nav(`/player/home/${eventId || urlEventId}`)}
            >
              홈
            </button>
          </div>
        </div>
      </div>

      {false && (
        <StickyNavBar
          left={{ label: '← 이전', to: `/player/home/${eventId || urlEventId}/5`, variant: 'gray' }}
          right={{ label: '홈',     to: `/player/home/${eventId || urlEventId}`,     variant: 'blue' }}
        />
      )}
    </div>
  );
}
