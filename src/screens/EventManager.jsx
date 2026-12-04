// /src/screens/EventManager.jsx
// - 햄버거 메뉴 flip(하단 아이템은 위로 열기) + 카드 overflow 보정
// - 누적 칸수 2~20 허용(5~N 가능) + 4칸 기준 폭 고정, 5칸↑ 가로 스크롤
// - '입력 초기화', '빠른 입력(관리자)' 메뉴 추가
// - 새 템플릿 range-convert-bonus(보너스) 추가 + 편집/집계 지원
// - 미리보기 점수 표시는 소수점 '두 자리까지만' 포맷

import React, { useContext, useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { EventContext } from '../contexts/EventContext';
import { db } from '../firebase';
import { doc, getDoc, getDocFromServer, collection, getDocs, deleteDoc, runTransaction } from 'firebase/firestore';
import { broadcastEventSync } from '../utils/crossTabEventSync';
import { diagMerge, diagPush } from '../utils/agmDiag';
import { filterSkillRoomEventParticipants } from '../utils/skillRoom';
import css from './EventManager.module.css';
import { TEMPLATE_REGISTRY, getTemplateByType, getTemplateHelp, templateUi } from '../eventTemplates/registry';
import EventAttemptRanking, { isAttemptTemplate } from '../components/EventAttemptRanking';
import { getAttemptColumnTitle } from '../utils/attemptColumnLabels';
import GroupBattleEditor from '../eventTemplates/groupBattle/GroupBattleEditor';
import GroupBattlePreview from '../eventTemplates/groupBattle/GroupBattlePreview';
import GroupBattleHandicapEditor from '../eventTemplates/groupBattle/GroupBattleHandicapEditor';
import HoleRankForceEditor from '../eventTemplates/holeRankForce/HoleRankForceEditor';
import HoleRankForcePreview from '../eventTemplates/holeRankForce/HoleRankForcePreview';
import BingoEditor from '../eventTemplates/bingo/BingoEditor';
import BingoSelectionMonitor from '../eventTemplates/bingo/BingoSelectionMonitor';
import GroupRoomHoleBattleEditor from '../eventTemplates/groupRoomHoleBattle/GroupRoomHoleBattleEditor';
import GroupRoomHoleBattlePreview from '../eventTemplates/groupRoomHoleBattle/GroupRoomHoleBattlePreview';
import GroupRoomHoleBattleMonitor from '../eventTemplates/groupRoomHoleBattle/GroupRoomHoleBattleMonitor';
import PickLineupEditor from '../eventTemplates/pickLineup/PickLineupEditor';
import PickLineupPreview from '../eventTemplates/pickLineup/PickLineupPreview';
import PickLineupSelectionMonitor from '../eventTemplates/pickLineup/PickLineupSelectionMonitor';
import RankScoreGameEditor from '../eventTemplates/rankScoreGame/RankScoreGameEditor';
import RankScoreGamePreview from '../eventTemplates/rankScoreGame/RankScoreGamePreview';
import RankScoreGameMonitor from '../eventTemplates/rankScoreGame/RankScoreGameMonitor';
import HiddenEventEditor from '../eventTemplates/hiddenEvent/HiddenEventEditor';
import HiddenEventPreview from '../eventTemplates/hiddenEvent/HiddenEventPreview';
import HiddenEventMonitor from '../eventTemplates/hiddenEvent/HiddenEventMonitor';
import { computeHoleRankForce, defaultHoleRankForceParams, normalizeSelectedHoles as normalizeHoleRankSelectedHoles, normalizeSelectedSlots, normalizeForcedRanks } from '../events/holeRankForce';
import { computeBingo, defaultBingoParams, normalizeBingoBoardCellCount, normalizeBingoSelectedHoles, normalizeBingoSpecialZones, normalizeBingoScoreHoleCount } from '../events/bingo';
import { defaultGroupRoomHoleBattleParams, normalizeBattleType, normalizeGroupRoomHoleBattleParams } from '../events/groupRoomHoleBattle';
import { getPickLineupConfig, getPickLineupRequiredCount } from '../events/pickLineup';
import { computeRankScoreGame, getRankScoreGameMetaText, getRankScoreGameTarget, getRankScoreGroupSide, normalizeRankScoreDirectPairs, normalizeRankScoreGameParams, normalizeRankScorePairs } from '../events/rankScoreGame';
import { assignHiddenFourballPairs, computeHiddenEvent, getHiddenEventMetaText, getHiddenFourballGroupStatus, getHiddenFourballPairsFromPerson, getHiddenFourballSide, normalizeHiddenEventParams, normalizeHiddenFourballPairs, normalizeHiddenForbiddenPairs, isHiddenForbiddenPair, findHiddenForbiddenSameSidePair, normalizeHiddenPersonalPoints } from '../events/hiddenEvent';


const uid = () => Math.random().toString(36).slice(2, 10);

// 숫자입력(그대로 점수) 누적 방식에만 표시하는 제목/폭 편집 메뉴.
// 제목은 params에 저장되며 입력값의 인덱스와 기존 점수 계산은 변경하지 않습니다.
function AccumulateColumnTitleEditor({ attempts, params, onChange }) {
  const [expanded, setExpanded] = useState(false);
  const count = Math.max(2, Math.min(20, Number(attempts) || 4));
  const titles = Array.isArray(params?.attemptTitles) ? params.attemptTitles : [];
  const widths = Array.isArray(params?.attemptColumnWidths) ? params.attemptColumnWidths : [];
  const widthMode = ['fit', 'manual'].includes(params?.attemptColumnWidth) ? params.attemptColumnWidth : 'fixed';
  const setTitle = (index, text) => {
    const next = Array.from({length:count}, (_,i) => String(titles[i] ?? ''));
    next[index] = text.replace(/\r\n?/g, '\n').split('\n').slice(0, 2).join('\n').slice(0, 60);
    onChange({ ...params, attemptTitles: next });
  };
  const setWidth = (index, value) => {
    const next = Array.from({length:count}, (_,i) => {
      const n = Number(widths[i]);
      return Number.isFinite(n) && n >= 65 ? n : 90;
    });
    // 숫자를 지우고 다시 입력할 수 있도록 편집 도중의 공백도 허용합니다.
    next[index] = value;
    onChange({ ...params, attemptColumnWidths: next });
  };
  const widthButton = (label, mode) => (
    <button key={mode} type="button" onClick={() => { if (mode === 'manual') setExpanded(true); onChange({...params, attemptColumnWidth: mode}); }}
      aria-pressed={widthMode === mode}
      style={{fontSize:11, border:`1px solid ${widthMode===mode?'#93b9ff':'#cbd5e1'}`, borderRadius:6, padding:'5px 7px', background:widthMode===mode?'#eaf2ff':'#fff', color:widthMode===mode?'#1d4ed8':'#334155', whiteSpace:'nowrap', fontWeight:widthMode===mode?700:400}}>
      {label}
    </button>
  );
  return (
    <div style={{border:'1px solid #e2e8f0', borderRadius:9, padding:10, margin:'8px 0', minWidth:0}}>
      <div style={{display:'flex', gap:6, alignItems:'center', justifyContent:'space-between', flexWrap:'wrap'}}>
        <strong style={{fontSize:13}}>입력칸 타이틀</strong>
        <button type="button" onClick={() => setExpanded(v => !v)}
          style={{fontSize:12, border:'1px solid #d1d5db', borderRadius:6, padding:'5px 8px', background:'#fff'}}>
          타이틀 수정 {expanded ? '▲' : '▼'}
        </button>
      </div>
      <div style={{display:'flex', gap:4, flexWrap:'wrap', marginTop:8}}>
        {widthButton('고정폭', 'fixed')}
        {widthButton('글자맞춤', 'fit')}
        {widthButton('폭(수정)', 'manual')}
      </div>
      {expanded && (
        <div style={{marginTop:10, maxHeight:260, overflowY:'auto', WebkitOverflowScrolling:'touch'}}>
          {Array.from({length:count}, (_,i) => (
            <label key={i} style={{display:'flex', gap:6, alignItems:'center', marginBottom:7, fontSize:12}}>
              <span style={{width:43, flexShrink:0}}>입력{i+1}</span>
              <textarea rows={2} maxLength={60} value={titles[i] ?? ''} placeholder={`입력${i+1}`}
                onChange={e => setTitle(i, e.target.value)}
                onFocus={e => { e.currentTarget.style.borderColor='#2563eb'; e.currentTarget.style.boxShadow='0 0 0 2px rgba(37,99,235,.15)'; }}
                onBlur={e => { e.currentTarget.style.borderColor='#cbd5e1'; e.currentTarget.style.boxShadow='none'; }}
                style={{minWidth:0, flex:1, minHeight:48, resize:'vertical', padding:'5px 8px', border:'1px solid #cbd5e1', borderRadius:6, outline:'none', fontFamily:'inherit', fontSize:12, lineHeight:1.5, boxSizing:'border-box'}} />
              {widthMode === 'manual' && (
                <div style={{display:'flex', alignItems:'center', gap:3, flexShrink:0}}>
                  <input type="number" min="65" max="320" step="5" aria-label={`입력${i+1} 너비(px)`}
                    value={widths[i] ?? 90}
                    onChange={e => setWidth(i,e.target.value)}
                    onFocus={e => { e.currentTarget.style.borderColor='#2563eb'; e.currentTarget.style.boxShadow='0 0 0 2px rgba(37,99,235,.15)'; }}
                    onBlur={e => { const n = Number(e.target.value); setWidth(i, String(e.target.value.trim() === '' || !Number.isFinite(n) ? 90 : Math.max(65, Math.min(320, Math.round(n))))); e.currentTarget.style.borderColor='#cbd5e1'; e.currentTarget.style.boxShadow='none'; }}
                    style={{width:51, height:32, padding:'3px', border:'1px solid #cbd5e1', borderRadius:6, outline:'none', fontSize:12, boxSizing:'border-box', textAlign:'center'}} />
                  <span style={{fontSize:11, color:'#64748b'}}>px</span>
                </div>
              )}
            </label>
          ))}
          <button type="button" onClick={() => onChange({...params, attemptTitles: []})}
            style={{fontSize:12, padding:'5px 10px', border:'1px solid #cbd5e1', background:'#fff', borderRadius:6}}>타이틀 기본값</button>
          {widthMode === 'manual' && <div style={{fontSize:11, color:'#64748b', marginTop:6}}>칸폭(65~320px), 미입력(90px 복원)</div>}
        </div>
      )}
    </div>
  );
}

// 참가자 객체에서 '조' 값을 폭넓게 추출(팀 계산용)
function getPairNo(p){
  const cand = p?.pair ?? p?.pairNo ?? p?.pairNumber ?? p?.jo ?? p?.groupNo ?? p?.teamPair ?? p?.pairIndex;
  const n = Number(cand);
  if (Number.isFinite(n)) return n;               // 1 또는 2 예상
  const ord = Number(p?.order ?? p?.orderInRoom ?? p?.seat ?? p?.index);
  if (Number.isFinite(ord)) return ord % 2 === 1 ? 1 : 2; // 홀=1조, 짝=2조 추정
  return NaN;
}

function getPreviewGroupNo(p) {
  const cand = p?.group ?? p?.groupNo ?? p?.groupNumber ?? p?.jo ?? p?.joNo ?? p?.groupIndex;
  const n = Number(cand);
  return Number.isFinite(n) ? n : NaN;
}

function getMonitorOpponentId(slot) {
  if (!slot) return '';
  if (typeof slot === 'string' || typeof slot === 'number') return String(slot || '');
  if (slot.opponentId != null) return String(slot.opponentId || '');
  if (slot.partnerId != null) return String(slot.partnerId || '');
  if (slot.targetId != null) return String(slot.targetId || '');
  return '';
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

  const sortDir = rankOrder === 'asc' ? 1 : -1; // asc=조↓(낮은 점수 우선), desc=조↑(높은 점수 우선)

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

// ★ 전역 confirm을 직접 쓰지 않는 안전 래퍼(ESLint 경고 대응)
function askConfirm(message){
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm(message);
  }
  return true;
}

// 소수점 2자리까지만 표기(불필요한 0/점 제거)
const fmt2 = (x) => {
  const n = Number(x ?? 0);
  if (!Number.isFinite(n)) return '0';
  const s = n.toFixed(2);
  return s.replace(/\.00$/,'').replace(/(\.\d)0$/,'$1');
};

function isValidBingoParams(params) {
  const boardCellCount = normalizeBingoBoardCellCount(params?.boardCellCount);
  return normalizeBingoSelectedHoles(params?.selectedHoles, boardCellCount).length === boardCellCount;
}

function getBingoCountText(params) {
  const boardCellCount = normalizeBingoBoardCellCount(params?.boardCellCount);
  const holeCount = normalizeBingoSelectedHoles(params?.selectedHoles, boardCellCount).length;
  const zoneCount = Array.isArray(params?.specialZones) ? params.specialZones.length : 0;
  const boardText = boardCellCount === 9 ? '3×3' : '4×4';
  return zoneCount ? `${boardText} · ${holeCount}홀 · SZ ${zoneCount}` : `${boardText} · ${holeCount}홀`;
}



function isValidGroupRoomHoleBattleParams(params) {
  const safe = normalizeGroupRoomHoleBattleParams(params);
  if (!Array.isArray(safe.selectedHoles) || safe.selectedHoles.length < 1) return false;
  if (!Number.isFinite(Number(safe.pickCount)) || Number(safe.pickCount) < 1) return false;
  if (!Number.isFinite(Number(safe.maxPerParticipant)) || Number(safe.maxPerParticipant) < 1) return false;
  if (safe.mode === 'group') {
    return Array.isArray(safe.groups) && safe.groups.some((g) => Array.isArray(g.memberIds) && g.memberIds.length > 0);
  }
  if (safe.mode === 'person') {
    return Array.isArray(safe.personIds) && safe.personIds.length > 0;
  }
  return true;
}



function getGroupRoomHoleBattleMetaText(params) {
  const safe = normalizeGroupRoomHoleBattleParams(params);
  const holeCount = Array.isArray(safe.selectedHoles) ? safe.selectedHoles.length : 0;
  const pickCount = Number.isFinite(Number(safe.pickCount)) ? `${Number(safe.pickCount)}명` : '미설정';
  const maxCount = Number.isFinite(Number(safe.maxPerParticipant)) ? `최대 ${Number(safe.maxPerParticipant)}회` : '미설정';
  const battleType = normalizeBattleType(safe.battleType);
  const battleText = battleType === 'matchplay' ? '매치플레이' : battleType === 'fourball' ? '매치(포볼)' : '스트로크';
  const modeText = safe.mode === 'room' ? '방' : safe.mode === 'person' ? '개인' : '그룹';
  const extra = safe.mode === 'person'
    ? ` · ${Array.isArray(safe.personIds) ? safe.personIds.length : 0}명`
    : safe.mode === 'group'
      ? ` · ${Array.isArray(safe.groups) ? safe.groups.length : 0}개 그룹`
      : '';
  return `${battleText} · ${modeText}${extra} · ${holeCount}홀 · ${pickCount} · ${maxCount}`;
}



function normalizeEventParamsForAdmin(template, params) {
  const raw = (params && typeof params === 'object') ? params : {};
  if (template === 'hole-rank-force') {
    const base = defaultHoleRankForceParams();
    return {
      ...base,
      ...raw,
      selectedHoles: normalizeHoleRankSelectedHoles(raw.selectedHoles),
      selectedSlots: normalizeSelectedSlots(raw.selectedSlots),
      forcedRanks: normalizeForcedRanks(raw.forcedRanks),
    };
  }
  if (template === 'bingo') {
    const base = defaultBingoParams();
    return {
      ...base,
      ...raw,
      boardCellCount: normalizeBingoBoardCellCount(raw.boardCellCount),
      selectedHoles: normalizeBingoSelectedHoles(raw.selectedHoles, normalizeBingoBoardCellCount(raw.boardCellCount)),
      specialZones: normalizeBingoSpecialZones(raw.specialZones, normalizeBingoBoardCellCount(raw.boardCellCount)),
      scoreHoleCount: normalizeBingoScoreHoleCount(raw.scoreHoleCount),
      inputLocked: !!raw.inputLocked,
    };
  }
  if (template === 'group-room-hole-battle') {
    return normalizeGroupRoomHoleBattleParams({
      ...defaultGroupRoomHoleBattleParams(),
      ...raw,
    });
  }
  if (template === 'pick-lineup') {
    const cfg = getPickLineupConfig({ template, params: raw });
    return { ...raw, ...cfg };
  }
  if (template === 'rank-score-game') {
    return normalizeRankScoreGameParams(raw);
  }
  if (template === 'hidden-event') {
    return normalizeHiddenEventParams(raw);
  }
  return raw;
}

function isValidPickLineupParams(params) {
  const cfg = getPickLineupConfig({ template: 'pick-lineup', params });
  if (cfg.mode !== 'vote1' && cfg.mode !== 'vote2') return true;
  return cfg.voteSlots.length === cfg.voteCount
    && cfg.voteSlots.every((slot) => Array.isArray(slot?.candidateIds) && slot.candidateIds.length > 0);
}


function normalizeEventDefForAdmin(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  return {
    ...ev,
    params: normalizeEventParamsForAdmin(ev.template, ev.params),
  };
}

function normalizeHiddenPreviewTarget(params, currentTarget = '') {
  const cfg = normalizeHiddenEventParams(params || {});
  const target = String(currentTarget || '');
  if (cfg.mode === 'fourball') return (target === 'room' || target === 'team') ? target : 'team';
  return (target === 'room' || target === 'person') ? target : 'person';
}

function normalizeHiddenPreviewOrder(params, currentOrder = '') {
  const cfg = normalizeHiddenEventParams(params || {});
  const order = String(currentOrder || '');
  if (order === 'asc' || order === 'desc') return order;
  return cfg.mode === 'fourball' ? 'asc' : 'desc';
}

function getClientPoint(evt){
  const touch = evt?.touches?.[0] || evt?.changedTouches?.[0] || null;
  if (touch) return { clientX: Number(touch.clientX || 0), clientY: Number(touch.clientY || 0) };
  return { clientX: Number(evt?.clientX || 0), clientY: Number(evt?.clientY || 0) };
}

const TOUCH_LONG_PRESS_MS = 420;
const MOUSE_LONG_PRESS_MS = 280;
const TOUCH_CANCEL_PX = 24;
const MOUSE_CANCEL_PX = 12;



// /src/screens/EventManager.jsx — 숫자 템플릿 홀 선택 (전체홀 기본)
const normalizedInputHoles = (value) => {
  if (!Array.isArray(value)) return Array.from({length:18},(_,i)=>i+1);
  return [...new Set(value.map(Number).filter(h=>Number.isInteger(h)&&h>=1&&h<=18))].sort((a,b)=>a-b);
};
function HoleInputSelector({ holes, onChange }) {
  const selected = normalizedInputHoles(holes);
  const [expanded, setExpanded] = React.useState(true);
  const allHoles = Array.from({ length: 18 }, (_, i) => i + 1);
  const toggle = h => onChange(selected.includes(h) ? selected.filter(n => n !== h) : [...selected, h].sort((a,b)=>a-b));
  const summary = selected.length === 18 ? '1홀, 2홀, 3홀, 4홀, 5홀, 6홀, 7홀, 8홀, 9홀...' : (selected.map(h => `${h}홀`).join(', ') || '선택된 홀 없음');
  return (
    <div style={{ border:'1px solid #e5e7eb', borderRadius:12, padding:12, margin:'8px 0', boxSizing:'border-box', background:'#fff' }}>
      <button type="button" onClick={()=>setExpanded(v=>!v)} style={{width:'100%',display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,border:0,background:'#fff',textAlign:'left',padding:'2px 0 10px',cursor:'pointer'}}>
        <span style={{minWidth:0}}><strong style={{fontSize:14}}>사용 홀 선택</strong><span style={{display:'block',fontSize:12,color:'#667085',overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}}>{summary}</span></span>
        <span style={{color:'#64748b',fontSize:12}}>{expanded ? '▲' : '▼'}</span>
      </button>
      {expanded && <>
        <div style={{display:'flex',justifyContent:'flex-end',marginBottom:10}}><button type="button" onClick={()=>onChange(allHoles)} style={{padding:'8px 12px',background:'#fff',border:'1px solid #d0d7de',borderRadius:10,fontSize:13,fontWeight:700}}>기본값</button></div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:8}}>
          {allHoles.map(h=><button key={h} type="button" onClick={()=>toggle(h)} style={{width:'100%',padding:'10px 4px',borderRadius:10,border:'1px solid '+(selected.includes(h)?'#8bb6ff':'#d5deea'),background:selected.includes(h)?'#edf5ff':'#fff',color:selected.includes(h)?'#1d4ed8':'#1f2937',fontWeight:700,fontSize:13}}>{h}홀</button>)}
        </div>
      </>}
      {!selected.length && <div style={{fontSize:11,color:'#dc2626',marginTop:6}}>최소 1개 홀을 선택해주세요.</div>}
    </div>
  );
}

export default function EventManager() {
  const { allEvents = [], eventId, eventData, loadEvent, updateEventImmediate, updateEventInputsTransaction, updateEventInputSlotTransaction, overlayScoresToParticipants } = useContext(EventContext) || {};

  /* ── 대회 연동 ───────────────────────────────────────── */
  const [selectedEvId, setSelectedEvId] = useState(eventId || '');
  const onLinkTournament = async () => {
    if (!selectedEvId) { alert('대회를 선택하세요.'); return; }
    await loadEvent(selectedEvId);
  };

  /* ── 새 이벤트 만들기 ─────────────────────────────────── */
  const eventsOfSelected = useMemo(() => Array.isArray(eventData?.events) ? eventData.events : [], [eventData?.events]);
  const normalizedEventsOfSelected = useMemo(() => eventsOfSelected.map(normalizeEventDefForAdmin), [eventsOfSelected]);
  // ✅ [4/5] 이벤트 정의 저장 경로 단일화
  // 여러 메뉴(생성/수정/삭제/정렬/마감)가 events 배열을 직접 저장하더라도
  // 최종 저장 직전에는 히든 이벤트 호환 필드까지 동일하게 정규화합니다.
  const normalizeEventForSave = useCallback((ev) => {
    if (!ev || typeof ev !== 'object') return ev;
    if (ev.template !== 'hidden-event') return ev;
    const params = normalizeHiddenEventParams(ev.params || {});
    return {
      ...ev,
      params,
      target: normalizeHiddenPreviewTarget(params, ev.target),
      rankOrder: normalizeHiddenPreviewOrder(params, ev.rankOrder),
      sameGroupOnly: !!params.sameGroupOnly,
      sameGroupTargetOnly: !!params.sameGroupOnly,
      targetScope: params.targetScope || (params.sameGroupOnly ? 'sameGroup' : 'all'),
      opponentScope: params.opponentScope || (params.sameGroupOnly ? 'sameGroup' : 'all'),
    };
  }, []);

  // ✅ 라이브 안정화 2단계: EventManager 저장 직전 대회 ID 검증
  // - EventManager는 이벤트 생성/수정/삭제/마감/입력초기화 등 저장 작업이 많기 때문에,
  //   대회 전환 직후 예전 eventData가 남아 있으면 다른 대회에 저장될 위험이 있습니다.
  // - Admin STEP3/STEP4 흐름은 건드리지 않고, EventManager 내부 저장 직전에만 차단합니다.
  const ensureEventWriteReady = useCallback((actionName = '저장') => {
    const targetId = String(eventId || '').trim();
    if (!targetId) {
      alert('대회를 먼저 선택해 주세요.');
      return false;
    }
    if (!eventData) {
      alert('대회 데이터를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.');
      return false;
    }
    const loadedId = String(eventData?.__eventId || eventData?.id || targetId || '').trim();
    if (loadedId && loadedId !== targetId) {
      console.warn('[EventManager] skip write: event mismatch', { actionName, targetId, loadedId });
      alert('대회 전환 중입니다. 잠시 후 다시 시도해 주세요.');
      return false;
    }
    return true;
  }, [eventId, eventData]);

  const safeUpdateEventImmediate = useCallback(async (updates, ifChanged = false, actionName = '저장') => {
    if (!ensureEventWriteReady(actionName)) return false;
    if (typeof updateEventImmediate !== 'function') return false;
    await updateEventImmediate(updates, ifChanged);
    return true;
  }, [ensureEventWriteReady, updateEventImmediate]);

  const commitEventsList = useCallback(async (nextEvents, reason = 'events') => {
    const list = Array.isArray(nextEvents) ? nextEvents.map(normalizeEventForSave) : [];
    return safeUpdateEventImmediate({ events: list, eventsUpdatedAt: Date.now(), eventsUpdatedReason: reason }, false, reason);
  }, [normalizeEventForSave, safeUpdateEventImmediate]);


  const [dragEvents, setDragEvents] = useState(null);
  const [dragEventId, setDragEventId] = useState('');
  const [monitorId, setMonitorId] = useState(null);
  const [bingoMonitorId, setBingoMonitorId] = useState(null);
  const [groupRoomHoleMonitorId, setGroupRoomHoleMonitorId] = useState(null);
  const [hiddenMonitorId, setHiddenMonitorId] = useState(null);
  // ✅ 모바일 연속 탭/네트워크 지연 중 같은 히든 작업이 겹치지 않도록 보호
  const hiddenAssignLockRef = useRef(false);
  const [hiddenAssignBusy, setHiddenAssignBusy] = useState(false);
  const clearInputsLockRef = useRef(new Set());
  // ✅ [2026-12-04] iOS Safari: 동기 window.confirm()이
  // Firestore 호출 직전에 JavaScript 실행을 중단하지 않도록 화면 내 확인창으로 분리.
  // 다른 메뉴에서 사용하는 기존 askConfirm()은 변경하지 않습니다.
  const hiddenConfirmResolveRef = useRef(null);
  const [hiddenConfirmText, setHiddenConfirmText] = useState('');
  const askHiddenActionConfirm = useCallback((message) => {
    if (hiddenConfirmResolveRef.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      hiddenConfirmResolveRef.current = resolve;
      setHiddenConfirmText(String(message || '진행하시겠습니까?'));
    });
  }, []);
  const closeHiddenActionConfirm = useCallback((confirmed) => {
    const resolve = hiddenConfirmResolveRef.current;
    hiddenConfirmResolveRef.current = null;
    setHiddenConfirmText('');
    if (typeof resolve === 'function') resolve(!!confirmed);
  }, []);
  useEffect(() => () => {
    if (hiddenConfirmResolveRef.current) {
      const resolve = hiddenConfirmResolveRef.current;
      hiddenConfirmResolveRef.current = null;
      resolve(false);
    }
  }, []);
  const [clearingInputsId, setClearingInputsId] = useState('');
  const [bingoMonitorMode, setBingoMonitorMode] = useState('status');
  const listItemRefs = useRef({});
  const reorderPressRef = useRef({ timer:null, active:false, eventId:'', startX:0, startY:0, mode:'' });
  const reorderTouchCleanupRef = useRef(null);
  const reorderMouseCleanupRef = useRef(null);
  const suppressMenuClickRef = useRef(false);
  const dragEventIdRef = useRef('');
  const dragEventsRef = useRef(null);
  const dragOverIdRef = useRef('');
  const dragStartYRef = useRef(0);
  const dragTranslateRafRef = useRef(null);
  const dragIndexRef = useRef(-1);
  const [dragLiftOn, setDragLiftOn] = useState(false);
  const [dragTranslateY, setDragTranslateY] = useState(0);
  const orderedEvents = dragEvents || eventsOfSelected;

  const [form, setForm] = useState({
    title: '',
    template: 'raw-number',
    inputMode: 'refresh',     // refresh | accumulate
    attempts: 4,
    paramsJson: JSON.stringify(getTemplateByType('raw-number').defaultParams, null, 2),
  });
  const [paramOpen, setParamOpen] = useState(false);
  const uiCreate = templateUi(form.template);

  useEffect(() => {
    dragEventIdRef.current = String(dragEventId || '');
  }, [dragEventId]);

  useEffect(() => {
    dragEventsRef.current = Array.isArray(dragEvents) ? dragEvents : null;
  }, [dragEvents]);


// ────────────────────────────────────────────────────────────────
// 그룹/개인 대결(template: group-battle) 전용 폼 상태
const GB_DEFAULT = {
  mode: 'group',        // group | single
  metric: 'result',     // score | result
  groups: [
    { name: '그룹1', memberIds: [] },
    { name: '그룹2', memberIds: [] },
  ],
  memberIds: [],
};
const [gbMode, setGbMode] = useState(GB_DEFAULT.mode);
const [gbMetric, setGbMetric] = useState(GB_DEFAULT.metric);
const [gbGroups, setGbGroups] = useState(GB_DEFAULT.groups);
const [gbMemberIds, setGbMemberIds] = useState(GB_DEFAULT.memberIds);

const resetGroupBattleForm = () => {
  setGbMode(GB_DEFAULT.mode);
  setGbMetric(GB_DEFAULT.metric);
  setGbGroups(GB_DEFAULT.groups);
  setGbMemberIds(GB_DEFAULT.memberIds);
}; // 기본 닫힘

  // ★ patch: 칸수 삭제-재입력 가능하도록 텍스트 상태 병행
  const [attemptsText, setAttemptsText] = useState('');

  const onTemplateChange = (t) => {
    const def = getTemplateByType(t);


// group-battle 선택 시 전용 폼을 기본값으로 초기화
if (t === 'group-battle') {
  resetGroupBattleForm();
}
    setForm(s => ({ ...s, template: t, paramsJson: JSON.stringify(def?.defaultParams || {}, null, 2) }));
  };

  const getParams = () => { try { return JSON.parse(form.paramsJson || '{}'); } catch { return {}; } };
  const params = getParams();
  // ★ patch: attemptsText 초기화
  useEffect(()=>{ setAttemptsText(String(form.attempts||4)); }, [form.attempts]);
  const setParams = (updater) => {
    const next = typeof updater === 'function' ? updater(getParams()) : updater;
    setForm(s => ({ ...s, paramsJson: JSON.stringify(next, null, 2) }));
  };

  // 숫자×계수
  const onFactorChange = (v) => setParams(p => ({ ...p, factor: Number(v || 0), aggregator: p.aggregator || 'sum' }));

  // 숫자 범위→점수
  const onRangeChange = (idx, key, v) => {
    const table = Array.isArray(params.table) ? [...params.table] : [];
    const row = { ...(table[idx] || { min: '', max: '', score: 0 }) };
    if (key === 'min' || key === 'max') row[key] = v === '' ? '' : Number(v);
    if (key === 'score') row[key] = v === '' ? '' : v;
    table[idx] = row;
    setParams({ ...params, table, aggregator: params.aggregator || 'sum' });
  };
  const addRangeRow    = () => setParams(p => ({ ...p, table: [ ...(Array.isArray(p.table) ? p.table : []), { min: '', max: '', score: 0 } ], aggregator: p.aggregator || 'sum' }));
  const removeRangeRow = (idx) => setParams(p => { const t = [ ...(Array.isArray(p.table) ? p.table : []) ]; t.splice(idx, 1); return { ...p, table: t }; });

  // 모바일 숫자 키패드에 '-' 키가 없는 경우: 보너스 점수를 길게 눌러 음수로 전환.
  const bonusMinusTimersRef = useRef({});
  const cancelBonusMinus = (key) => {
    if (bonusMinusTimersRef.current[key]) clearTimeout(bonusMinusTimersRef.current[key]);
    delete bonusMinusTimersRef.current[key];
  };
  const startBonusMinus = (key, value, change) => {
    cancelBonusMinus(key);
    bonusMinusTimersRef.current[key] = setTimeout(() => {
      const current = String(value ?? '').trim();
      change(current.startsWith('-') ? current : `-${current}`);
      delete bonusMinusTimersRef.current[key];
    }, 450);
  };
  useEffect(() => () => {
    Object.values(bonusMinusTimersRef.current).forEach(clearTimeout);
  }, []);

  // 보너스 편집(UI 간단 버전: 라벨/점수 리스트)
  const onBonusChange = (idx, key, v) => {
    const bonus = Array.isArray(params.bonus) ? [...params.bonus] : [];
    const row = { ...(bonus[idx] || { label:'', score:0 }) };
    row[key] = key === 'score' ? (v === '' ? '' : v) : String(v || '');
    bonus[idx] = row;
    setParams({ ...params, bonus, aggregator: params.aggregator || 'sum' });
  };
  const addBonusRow    = () => setParams(p => ({ ...p, bonus: [ ...(Array.isArray(p.bonus) ? p.bonus : []), { label:'파', score:1 } ] }));
  const removeBonusRow = (idx) => setParams(p => { const t = [ ...(Array.isArray(p.bonus) ? p.bonus : []) ]; t.splice(idx,1); return { ...p, bonus:t }; });

  const addEvent = async () => {
    try {

// ── group-battle 전용 생성(전용 폼 상태 → params) ───────────
if (form.template === 'group-battle') {
  const params = {
    mode: gbMode === 'single' ? 'single' : 'group',
    metric: gbMetric === 'score' ? 'score' : 'result',
  };
  if (params.mode === 'group') {
    params.groups = (Array.isArray(gbGroups) ? gbGroups : []).map((g, gi) => ({
      name: String(g?.name ?? `그룹${gi + 1}`).trim() || `그룹${gi + 1}`,
      memberIds: Array.isArray(g?.memberIds) ? g.memberIds.map(String) : [],
    }));
  } else {
    params.memberIds = Array.isArray(gbMemberIds) ? gbMemberIds.map(String) : [];
  }

  const item = {
    id: uid(),
    title: form.title.trim() || '이벤트',
    template: 'group-battle',
    params,
    enabled: true,
    // 기본 오름차순(낮은 점수 승)
    rankOrder: 'asc',
    target: 'group',
  };

  const list = [...eventsOfSelected, item];
  await commitEventsList(list);

  // 폼 리셋(기존 톤 유지)
  setForm({
    title: '',
    template: 'raw-number',
    inputMode: 'refresh',
    attempts: 4,
    paramsJson: JSON.stringify(getTemplateByType('raw-number').defaultParams, null, 2),
  });
  resetGroupBattleForm();
  setParamOpen(false);
  alert('이벤트가 생성되었습니다.');
  return;
}
      const parsed = JSON.parse(form.paramsJson || '{}');
      if (form.inputMode === 'hole' && isAttemptTemplate({template:form.template}) && normalizedInputHoles(parsed.selectedHoles).length === 0) { alert('홀을 1개 이상 선택해주세요.'); return; }
      if (form.template === 'bingo' && !isValidBingoParams(parsed)) {
        alert('빙고 이벤트는 빙고판 칸 수와 동일한 홀 수를 선택해야 합니다.');
        return;
      }
      if (form.template === 'group-room-hole-battle' && !isValidGroupRoomHoleBattleParams(parsed)) {
        alert('그룹/방/개인 홀별 지목전은 사용 홀, 참가자 조건을 모두 설정하고, 그룹 모드는 그룹 멤버, 개인 모드는 참가자를 1명 이상 선택해야 합니다.');
        return;
      }
      if (form.template === 'pick-lineup' && !isValidPickLineupParams(parsed)) {
        alert('투표1/투표2 모드는 각 투표별로 참가자를 1명 이상 선택해야 합니다.');
        return;
      }
      const isBingo = form.template === 'bingo';
      const isGroupRoomHoleBattle = form.template === 'group-room-hole-battle';
      const isPickLineup = form.template === 'pick-lineup';
      const isRankScoreGame = form.template === 'rank-score-game';
      const isHiddenEvent = form.template === 'hidden-event';
      const battleMode = isGroupRoomHoleBattle ? normalizeGroupRoomHoleBattleParams(parsed).mode : 'group';
      const pickLineupParams = isPickLineup ? normalizeEventParamsForAdmin('pick-lineup', parsed) : null;
      const rankScoreParams = isRankScoreGame ? normalizeRankScoreGameParams(parsed) : null;
      const hiddenParams = isHiddenEvent ? normalizeHiddenEventParams(parsed) : null;
      const item = {
        id: uid(),
        title: form.title.trim() || '이벤트',
        template: form.template,
        params: hiddenParams || rankScoreParams || pickLineupParams || (form.inputMode === 'hole' && isAttemptTemplate({template:form.template}) ? { ...parsed, selectedHoles: normalizedInputHoles(parsed.selectedHoles) } : parsed),
        ...(isHiddenEvent ? { sameGroupOnly: !!hiddenParams.sameGroupOnly, sameGroupTargetOnly: !!hiddenParams.sameGroupOnly, targetScope: hiddenParams.targetScope || 'all', opponentScope: hiddenParams.opponentScope || 'all' } : {}),
        target: isHiddenEvent ? normalizeHiddenPreviewTarget(hiddenParams) : (isRankScoreGame ? getRankScoreGameTarget(rankScoreParams) : (isPickLineup && (pickLineupParams?.mode === 'vote1' || pickLineupParams?.mode === 'vote2') ? 'vote' : (isBingo ? 'room' : (isGroupRoomHoleBattle ? (battleMode === 'room' ? 'room' : battleMode === 'person' ? 'person' : 'group') : 'person')))),
        rankOrder: isHiddenEvent ? normalizeHiddenPreviewOrder(hiddenParams) : (isRankScoreGame ? rankScoreParams.winnerOrder : (isPickLineup && (pickLineupParams?.mode === 'vote1' || pickLineupParams?.mode === 'vote2') ? 'asc' : (isBingo ? 'desc' : 'asc'))),
        inputMode: (form.template === 'hole-rank-force' || form.template === 'bingo') ? 'accumulate' : form.inputMode,                // refresh | accumulate
        attempts: (form.template === 'hole-rank-force' || form.template === 'bingo') ? 18 : (form.inputMode === 'hole' ? 18 : Number(form.attempts || 4)),     // 누적 칸수
        enabled: true,
      };
      const list = [...eventsOfSelected, item];
      await commitEventsList(list);
      setForm({
        title: '',
        template: 'raw-number',
        inputMode: 'refresh',
        attempts: 4,
        paramsJson: JSON.stringify(getTemplateByType('raw-number').defaultParams, null, 2),
      });
      setParamOpen(false);
      alert('이벤트가 생성되었습니다.');
    } catch {
      alert('파라미터(JSON)가 올바르지 않습니다.');
    }
  };

  /* ── 목록 햄버거 메뉴 ─────────────────────────────────── */
  const [openMenuId, setOpenMenuId] = useState(null);
  const [rankScoreMonitorId, setRankScoreMonitorId] = useState(null);
  const [menuUpId, setMenuUpId] = useState(null); // ★ 아래 공간 부족시 위로 열기
  const menuRef = useRef(null);
  useEffect(() => {
    const onClick = (e) => {
      if (!menuRef.current) { setOpenMenuId(null); setMenuUpId(null); return; }
      if (!menuRef.current.contains(e.target)) { setOpenMenuId(null); setMenuUpId(null); }
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  const openMenuFromButton = (ev, btnEl) => {
    const id = (openMenuId === ev.id) ? null : ev.id;
    setOpenMenuId(id);
    setTimeout(() => {
      try {
        const btnRect = btnEl?.getBoundingClientRect?.();
        const spaceBelow = window.innerHeight - (btnRect?.bottom || 0);
        const NEED = 200; // 메뉴 높이 대략치
        setMenuUpId(spaceBelow < NEED ? ev.id : null);
      } catch {
        setMenuUpId(null);
      }
    }, 0);
  };

  function detachTouchReorderListeners() {
    const cleanup = reorderTouchCleanupRef.current;
    if (typeof cleanup === 'function') cleanup();
    reorderTouchCleanupRef.current = null;
  }

  function detachMouseReorderListeners() {
    const cleanup = reorderMouseCleanupRef.current;
    if (typeof cleanup === 'function') cleanup();
    reorderMouseCleanupRef.current = null;
  }

  function clearReorderSession() {
    const state = reorderPressRef.current || {};
    if (state.timer) {
      clearTimeout(state.timer);
    }
    detachTouchReorderListeners();
    detachMouseReorderListeners();
    reorderPressRef.current = { timer:null, active:false, eventId:'', startX:0, startY:0, mode:'' };
    dragEventIdRef.current = '';
    dragEventsRef.current = null;
    dragOverIdRef.current = '';
    dragIndexRef.current = -1;
    if (dragTranslateRafRef.current) {
      cancelAnimationFrame(dragTranslateRafRef.current);
      dragTranslateRafRef.current = null;
    }
    setDragEventId('');
    setDragEvents(null);
    setDragLiftOn(false);
    setDragTranslateY(0);
    try {
      document.body.style.userSelect = '';
      document.body.style.touchAction = '';
      document.body.style.webkitUserSelect = '';
      document.body.style.overflow = '';
      document.body.style.overscrollBehavior = '';
      document.documentElement.style.overflow = '';
      document.documentElement.style.overscrollBehavior = '';
    } catch {}
  }

  const finalizeReorder = useCallback(async () => {
    const nextList = Array.isArray(dragEventsRef.current) ? dragEventsRef.current : null;
    const changed = !!nextList && nextList.length === eventsOfSelected.length
      && nextList.some((item, idx) => String(item?.id) !== String(eventsOfSelected[idx]?.id));

    clearReorderSession();

    if (changed) {
      await commitEventsList(nextList);
    }
  }, [eventsOfSelected, commitEventsList]);

  const updateDragOrderByPoint = (clientY) => {
    const activeEventId = String(dragEventIdRef.current || reorderPressRef.current?.eventId || '');
    if (!activeEventId) return;
    const currentList = Array.isArray(dragEventsRef.current) ? dragEventsRef.current : eventsOfSelected;
    const activeItem = currentList.find((item) => String(item?.id) === activeEventId);
    if (!activeItem) return;

    const passiveList = currentList.filter((item) => String(item?.id) !== activeEventId);
    let nextIndex = passiveList.length;

    for (let i = 0; i < passiveList.length; i += 1) {
      const passiveId = String(passiveList[i]?.id || '');
      const el = listItemRefs.current?.[passiveId];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const pivotY = rect.top + (rect.height / 2);
      if (Number(clientY || 0) < pivotY) {
        nextIndex = i;
        break;
      }
    }

    if (dragIndexRef.current === nextIndex) return;

    const next = [...passiveList];
    next.splice(nextIndex, 0, activeItem);
    const changed = next.length === currentList.length
      && next.some((item, idx) => String(item?.id) !== String(currentList[idx]?.id));
    if (!changed) {
      dragIndexRef.current = nextIndex;
      return;
    }

    dragIndexRef.current = nextIndex;
    dragOverIdRef.current = String(passiveList[nextIndex]?.id || passiveList[nextIndex - 1]?.id || '');
    dragEventsRef.current = next;
    setDragEvents(next);
  };

  const applyDragTranslate = (clientY) => {
    const nextY = Number(clientY || 0) - Number(dragStartYRef.current || 0);
    if (dragTranslateRafRef.current) cancelAnimationFrame(dragTranslateRafRef.current);
    dragTranslateRafRef.current = requestAnimationFrame(() => {
      setDragTranslateY(nextY);
      dragTranslateRafRef.current = null;
    });
  };

  const activateReorder = useCallback((ev) => {
    suppressMenuClickRef.current = true;
    const currentState = reorderPressRef.current || {};
    dragStartYRef.current = Number(currentState.startY || 0);
    reorderPressRef.current = {
      ...(currentState || {}),
      timer: null,
      active: true,
      eventId: ev.id,
    };
    dragEventIdRef.current = String(ev.id || '');
    dragOverIdRef.current = '';
    setDragEventId(ev.id);
    setDragLiftOn(true);
    setDragTranslateY(0);
    const seeded = eventsOfSelected.slice();
    dragIndexRef.current = seeded.findIndex((item) => String(item?.id) === String(ev.id));
    dragEventsRef.current = seeded;
    setDragEvents(seeded);
    try {
      document.body.style.userSelect = 'none';
      document.body.style.touchAction = 'none';
      document.body.style.webkitUserSelect = 'none';
      document.body.style.overflow = 'hidden';
      document.body.style.overscrollBehavior = 'contain';
      document.documentElement.style.overflow = 'hidden';
      document.documentElement.style.overscrollBehavior = 'contain';
    } catch {}
  }, [eventsOfSelected]);

  const startTouchReorder = useCallback((ev, rawEvent) => {
    rawEvent.stopPropagation();
    if (typeof rawEvent.preventDefault === 'function' && rawEvent.cancelable !== false) rawEvent.preventDefault();
    const touch = rawEvent.touches?.[0];
    if (!touch) return;
    clearReorderSession();
    suppressMenuClickRef.current = false;
    setOpenMenuId(null);
    setMenuUpId(null);

    const touchId = touch.identifier;
    reorderPressRef.current = {
      timer: setTimeout(() => activateReorder(ev), TOUCH_LONG_PRESS_MS),
      active: false,
      eventId: ev.id,
      startX: Number(touch.clientX || 0),
      startY: Number(touch.clientY || 0),
      mode: 'touch',
      touchId,
    };

    const readTouch = (evt) => {
      const allTouches = [...Array.from(evt.touches || []), ...Array.from(evt.changedTouches || [])];
      return allTouches.find((item) => item.identifier === touchId) || allTouches[0] || null;
    };

    const handleTouchMove = (moveEvt) => {
      const state = reorderPressRef.current || {};
      const currentTouch = readTouch(moveEvt);
      if (!currentTouch) return;
      const dx = Math.abs(Number(currentTouch.clientX || 0) - Number(state.startX || 0));
      const dy = Math.abs(Number(currentTouch.clientY || 0) - Number(state.startY || 0));

      if (!state.active) {
        if (dx > TOUCH_CANCEL_PX || dy > TOUCH_CANCEL_PX) {
          if (state.timer) {
            clearTimeout(state.timer);
            reorderPressRef.current = { ...(state || {}), timer: null };
          }
        }
        return;
      }

      if (typeof moveEvt.preventDefault === 'function' && moveEvt.cancelable !== false) moveEvt.preventDefault();
      setDragLiftOn(true);
      applyDragTranslate(Number(currentTouch.clientY || 0));
      updateDragOrderByPoint(Number(currentTouch.clientY || 0));
    };

    const handleTouchEnd = async () => {
      const state = reorderPressRef.current || {};
      if (state.timer) {
        clearTimeout(state.timer);
        reorderPressRef.current = { ...(state || {}), timer: null };
      }
      if (state.active) {
        suppressMenuClickRef.current = true;
        await finalizeReorder();
      } else {
        clearReorderSession();
      }
    };

    window.addEventListener('touchmove', handleTouchMove, { passive: false, capture: true });
    window.addEventListener('touchend', handleTouchEnd, { passive: false, capture: true });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: false, capture: true });
    reorderTouchCleanupRef.current = () => {
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [activateReorder, applyDragTranslate, finalizeReorder]);

  const startMouseReorder = useCallback((ev, rawEvent) => {
    rawEvent.stopPropagation();
    if (typeof rawEvent.button === 'number' && rawEvent.button !== 0) return;
    clearReorderSession();
    suppressMenuClickRef.current = false;
    setOpenMenuId(null);
    setMenuUpId(null);

    reorderPressRef.current = {
      timer: setTimeout(() => activateReorder(ev), MOUSE_LONG_PRESS_MS),
      active: false,
      eventId: ev.id,
      startX: Number(rawEvent.clientX || 0),
      startY: Number(rawEvent.clientY || 0),
      mode: 'mouse',
    };

    const handleMouseMove = (moveEvt) => {
      const state = reorderPressRef.current || {};
      const dx = Math.abs(Number(moveEvt.clientX || 0) - Number(state.startX || 0));
      const dy = Math.abs(Number(moveEvt.clientY || 0) - Number(state.startY || 0));
      if (!state.active) {
        if (dx > MOUSE_CANCEL_PX || dy > MOUSE_CANCEL_PX) {
          if (state.timer) {
            clearTimeout(state.timer);
            reorderPressRef.current = { ...(state || {}), timer: null };
          }
        }
        return;
      }
      if (typeof moveEvt.preventDefault === 'function') moveEvt.preventDefault();
      setDragLiftOn(true);
      applyDragTranslate(Number(moveEvt.clientY || 0));
      updateDragOrderByPoint(Number(moveEvt.clientY || 0));
    };

    const handleMouseEnd = async () => {
      const state = reorderPressRef.current || {};
      if (state.timer) {
        clearTimeout(state.timer);
        reorderPressRef.current = { ...(state || {}), timer: null };
      }
      if (state.active) {
        suppressMenuClickRef.current = true;
        await finalizeReorder();
      } else {
        clearReorderSession();
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseEnd);
    reorderMouseCleanupRef.current = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseEnd);
    };
  }, [activateReorder, applyDragTranslate, finalizeReorder]);

  const onMoreTouchStart = (ev, e) => {
    startTouchReorder(ev, e);
  };

  const onMoreMouseDown = (ev, e) => {
    startMouseReorder(ev, e);
  };

  useEffect(() => () => {
    clearReorderSession();
  }, []);


  const toggleEnable = async (ev) => {
    const next = eventsOfSelected.map(e => e.id === ev.id ? { ...e, enabled: !e.enabled } : e);
    await commitEventsList(next);
    setOpenMenuId(null); setMenuUpId(null);
    setEditAttemptsText(String(Number(ev.attempts||4)));
  };

  const removeEvent = async (ev) => {
    if (!askConfirm('삭제하시겠어요?')) return;
    const next = eventsOfSelected.filter(e => e.id !== ev.id);
    await commitEventsList(next);
    setOpenMenuId(null); setMenuUpId(null);
    setEditAttemptsText(String(Number(ev.attempts||4)));
  };

  // ★ 입력 초기화(해당 이벤트의 person/room/team 입력을 비움)
  const clearInputs = async (ev) => {
    if (!ensureEventWriteReady('입력 초기화')) return;
    const targetEvId = String(ev?.id || '');
    if (!targetEvId || clearInputsLockRef.current.has(targetEvId)) return;
    if (!(ev?.template === 'hidden-event'
      ? await askHiddenActionConfirm('이 이벤트의 입력값을 모두 초기화할까요?')
      : askConfirm('이 이벤트의 입력값을 모두 초기화할까요?'))) return;
    clearInputsLockRef.current.add(targetEvId);
    setClearingInputsId(targetEvId);
    try {
      try { diagPush('timeline', { type: 'adminEventManager.clearInputs:start', eventId: eventId || '', evId: targetEvId, existingEventInputsCount: Object.keys(inputsAll || {}).length }); } catch {}
      const nextResetToken = Date.now();
      const opStartedAt = Date.now();
      // Firestore 트랜잭션이 성공적으로 완료되면 루트 eventInputs 삭제는 이미 커밋되었습니다.
      // 직후 별도 서버 조회의 resetToken 비교는 다른 클라이언트의 메타데이터 갱신으로
      // 실제로 삭제됐어도 실패로 판단할 수 있어 사용하지 않습니다.
      if (typeof updateEventInputSlotTransaction === 'function') {
        const committedSlot = await updateEventInputSlotTransaction(
          eventId, targetEvId, () => null, { resetToken: nextResetToken }
        );
        if (committedSlot !== null) throw new Error('초기화 결과가 올바르지 않습니다.');
        try { diagPush('timeline', { type: 'adminEventManager.clearInputs:commit', eventId, evId: targetEvId, tookMs: Date.now() - opStartedAt }); } catch {}
      } else if (typeof updateEventInputsTransaction === 'function') {
        const committedInputs = await updateEventInputsTransaction(eventId, (freshBase) => {
          const next = { ...(freshBase || {}) };
          delete next[targetEvId];
          return next;
        }, (freshEvent) => ({
          eventInputResets: {
            ...((freshEvent?.eventInputResets && typeof freshEvent.eventInputResets === 'object') ? freshEvent.eventInputResets : {}),
            [targetEvId]: nextResetToken,
          },
        }));
        if (!committedInputs || Object.prototype.hasOwnProperty.call(committedInputs, targetEvId)) {
          throw new Error('초기화 트랜잭션 결과에 해당 이벤트 입력이 남아 있습니다.');
        }
      } else {
        const all = { ...(inputsAll || {}) };
        delete all[targetEvId];
        const nextResets = { ...((eventData?.eventInputResets && typeof eventData.eventInputResets === 'object') ? eventData.eventInputResets : {}) };
        nextResets[targetEvId] = nextResetToken;
        const success = await safeUpdateEventImmediate({ eventInputs: all, eventInputResets: nextResets }, false, '입력 초기화');
        if (!success) throw new Error('이벤트 입력 저장 경로를 사용할 수 없습니다.');
      }
      // ✅ [모바일 응답성] 루트 SSOT 초기화 커밋 완료 후 즉시 UI를 갱신합니다.
      // 이전에는 레거시 eventInputs 서브컬렉션 getDocs/deleteDocs가 끝날 때까지
      // 초기화 버튼을 붙잡아 모바일에서 첫 번째 탭이 무시된 것처럼 보일 수 있었습니다.
      // 레거시 정리는 별도 비차단 작업으로 수행하고, 오류는 진단에 남깁니다.
      if (eventId) {
        const legacyEventId = String(eventId);
        const cleanupLegacyInputs = async () => {
          try {
            const qs = await getDocs(collection(db, 'events', legacyEventId, 'eventInputs'));
            const jobs = [];
            qs.forEach((d) => {
              const row = d.data() || {};
              if (String(row?.evId || '').trim() === targetEvId) jobs.push(deleteDoc(d.ref));
            });
            if (jobs.length) await Promise.all(jobs);
          } catch (subErr) {
            console.warn('[clearInputs] legacy subcollection cleanup failed:', subErr);
            try { diagPush('timeline', { type: 'adminEventManager.clearInputs:legacyCleanupFail', eventId: legacyEventId, evId: targetEvId, error: String(subErr?.message || subErr || '') }); } catch {}
          }
        };
        void cleanupLegacyInputs();
      }
      try {
        diagMerge('adminEventManager', { lastClearInputsAt: Date.now(), eventId: eventId || '', evId: targetEvId, resetToken: nextResetToken });
        diagPush('timeline', { type: 'adminEventManager.clearInputs:success', eventId: eventId || '', evId: targetEvId, resetToken: nextResetToken });
      } catch {}
      try { broadcastEventSync(eventId, { reason: 'clearInputs' }); } catch {}
      setOpenMenuId(null); setMenuUpId(null);
      setEditAttemptsText(String(Number(ev.attempts||4)));
      alert('이벤트 입력이 초기화되었습니다.');
    } catch (err) {
      console.error('[EventManager] 입력 초기화 실패:', err);
      try { diagPush('timeline', { type: 'adminEventManager.clearInputs:error', eventId, evId: targetEvId, code: String(err?.code || ''), message: String(err?.message || err || '').slice(0, 240) }); } catch {}
      alert(`입력 초기화에 실패했습니다.\n${err?.message || err}${err?.code ? `\n오류 코드: ${err.code}` : ''}`);
    } finally {
      clearInputsLockRef.current.delete(targetEvId);
      setClearingInputsId('');
    }
  };

  /* ── 수정 인라인 폼 ───────────────────────────────────── */
  const [editId, setEditId] = useState(null);
  // ★ patch: 수정폼 칸수 텍스트 상태
  const [editAttemptsText, setEditAttemptsText] = useState('');
  const [editForm, setEditForm] = useState(null);

// ────────────────────────────────────────────────────────────────
// 그룹/개인 대결(template: group-battle) - 수정용 상태
const [editGbMode, setEditGbMode] = useState(GB_DEFAULT.mode);
const [editGbMetric, setEditGbMetric] = useState(GB_DEFAULT.metric);
const [editGbGroups, setEditGbGroups] = useState(GB_DEFAULT.groups);
const [editGbMemberIds, setEditGbMemberIds] = useState(GB_DEFAULT.memberIds);

const resetEditGroupBattle = (params) => {
  const p = params && typeof params === 'object' ? params : {};
  setEditGbMode(p.mode === 'single' ? 'single' : 'group');
  setEditGbMetric(p.metric === 'score' ? 'score' : 'result');
  setEditGbGroups(Array.isArray(p.groups) && p.groups.length
    ? p.groups.map((g, gi) => ({
        name: String(g?.name ?? `그룹${gi+1}`),
        memberIds: Array.isArray(g?.memberIds) ? g.memberIds.map(String) : [],
      }))
    : GB_DEFAULT.groups
  );
  setEditGbMemberIds(Array.isArray(p.memberIds) ? p.memberIds.map(String) : []);
};
  const [editParamOpen, setEditParamOpen] = useState(false); // 기본 닫힘

  const uiEdit = editForm ? templateUi(editForm.template) : {};


  const openEdit = (ev) => {
    setEditId(ev.id);
    setEditForm({
      id: ev.id,
      title: ev.title,
      template: ev.template,
      inputMode: ev.inputMode || 'refresh',
      attempts: Number(ev.attempts || 4),
      paramsJson: JSON.stringify(ev.params || {}, null, 2),
    });
    setEditParamOpen(false);

    if (ev?.template === 'group-battle') {
      resetEditGroupBattle(ev?.params || {});
    }
    setOpenMenuId(null); setMenuUpId(null);
    setEditAttemptsText(String(Number(ev.attempts||4)));
  };

  const editParams = useMemo(() => { try { return JSON.parse(editForm?.paramsJson || '{}'); } catch { return {}; } }, [editForm]);
  const setEditParams = (updater) => {
    setEditForm(s => {
      if (!s) return s;
      const next = typeof updater === 'function' ? updater(editParams) : updater;
      return { ...s, paramsJson: JSON.stringify(next || {},  null, 2) };
    });
  };
  const onEditFactorChange = (v) => setEditParams(p => ({ ...p, factor: Number(v || 0), aggregator: p.aggregator || 'sum' }));
  const onEditRangeChange  = (i, k, v) => {
    const t = Array.isArray(editParams.table) ? [...editParams.table] : [];
    const r = { ...(t[i] || { min: '', max: '', score: 0 }) };
    if (k === 'min' || k === 'max') r[k] = v === '' ? '' : Number(v);
    if (k === 'score') r[k] = v === '' ? '' : v;
    t[i] = r;
    setEditParams({ ...editParams, table: t, aggregator: editParams.aggregator || 'sum' });
  };
  const addEditRangeRow    = () => setEditParams(p => ({ ...p, table: [ ...(Array.isArray(p.table) ? p.table : []), { min: '', max: '', score: 0 } ], aggregator: p.aggregator || 'sum' }));
  const removeEditRangeRow = (i) => setEditParams(p => { const t = [ ...(Array.isArray(p.table) ? p.table : []) ]; t.splice(i, 1); return { ...p, table: t }; });

  const onEditBonusChange = (i, k, v) => {
    const b = Array.isArray(editParams.bonus) ? [...editParams.bonus] : [];
    const row = { ...(b[i] || { label:'', score:0 }) };
    row[k] = k === 'score' ? (v === '' ? '' : v) : String(v || '');
    b[i] = row;
    setEditParams({ ...editParams, bonus: b, aggregator: editParams.aggregator || 'sum' });
  };
  const addEditBonusRow = () => setEditParams(p => ({ ...p, bonus: [ ...(Array.isArray(p.bonus) ? p.bonus : []), { label:'파', score:1 } ] }));
  const removeEditBonusRow = (i) => setEditParams(p => { const b = [ ...(Array.isArray(p.bonus) ? p.bonus : []) ]; b.splice(i,1); return { ...p, bonus:b }; });

  const applyEdit = async () => {
    try {

// ── group-battle 전용 저장(전용 폼 상태 → params) ───────────
if (editForm?.template === 'group-battle') {
  const params = {
    mode: editGbMode === 'single' ? 'single' : 'group',
    metric: editGbMetric === 'score' ? 'score' : 'result',
  };
  if (params.mode === 'group') {
    params.groups = (Array.isArray(editGbGroups) ? editGbGroups : []).map((g, gi) => ({
      name: String(g?.name ?? `그룹${gi + 1}`).trim() || `그룹${gi + 1}`,
      memberIds: Array.isArray(g?.memberIds) ? g.memberIds.map(String) : [],
    }));
  } else {
    params.memberIds = Array.isArray(editGbMemberIds) ? editGbMemberIds.map(String) : [];
  }

  const next = eventsOfSelected.map(e =>
    e.id === editId ? { ...e, title: editForm.title.trim() || e.title, template: 'group-battle', params } : e
  );
  await commitEventsList(next);
  setEditId(null);
  setEditForm(null);
  setEditParamOpen(false);
  alert('저장되었습니다.');
  return;
}
      const parsed = JSON.parse(editForm.paramsJson || '{}');
      // 홀 입력을 이미 사용한 이벤트에서 홀 구성을 바꾸면 숨겨진 기존 값이 합계에 남을 수 있으므로 차단합니다.
      if (editForm.inputMode === 'hole' && isAttemptTemplate({template:editForm.template})) {
        const before = eventsOfSelected.find(e => e.id === editId);
        const previous = JSON.stringify(normalizedInputHoles(before?.params?.selectedHoles));
        const selected = JSON.stringify(normalizedInputHoles(parsed.selectedHoles));
        const data = inputsAll?.[editId]?.person || {};
        const hasInputs = Object.values(data).some(v => v !== null && v !== '' && (typeof v !== 'object' || (Array.isArray(v.values) && v.values.some(x => x !== '' && x != null))));
        if (hasInputs && (before?.inputMode !== 'hole' || previous !== selected)) {
          alert('입력 데이터가 있는 이벤트는 홀 구성을 변경할 수 없습니다. 기존 결과 보호를 위해 새 이벤트를 생성해주세요.');
          return;
        }
      }
      if (editForm.inputMode === 'hole' && isAttemptTemplate({template:editForm.template}) && normalizedInputHoles(parsed.selectedHoles).length === 0) { alert('홀을 1개 이상 선택해주세요.'); return; }
      if (editForm.template === 'bingo' && !isValidBingoParams(parsed)) {
        alert('빙고 이벤트는 빙고판 칸 수와 동일한 홀 수를 선택해야 합니다.');
        return;
      }
      if (editForm.template === 'group-room-hole-battle' && !isValidGroupRoomHoleBattleParams(parsed)) {
        alert('그룹/방/개인 홀별 지목전은 사용 홀, 참가자 조건을 모두 설정하고, 그룹 모드는 그룹 멤버, 개인 모드는 참가자를 1명 이상 선택해야 합니다.');
        return;
      }
      if (editForm.template === 'pick-lineup' && !isValidPickLineupParams(parsed)) {
        alert('투표1/투표2 모드는 각 투표별로 참가자를 1명 이상 선택해야 합니다.');
        return;
      }
      const isBingoEdit = editForm.template === 'bingo';
      const isGroupRoomHoleBattleEdit = editForm.template === 'group-room-hole-battle';
      const isPickLineupEdit = editForm.template === 'pick-lineup';
      const isRankScoreGameEdit = editForm.template === 'rank-score-game';
      const isHiddenEventEdit = editForm.template === 'hidden-event';
      const battleModeEdit = isGroupRoomHoleBattleEdit ? normalizeGroupRoomHoleBattleParams(parsed).mode : 'group';
      const pickLineupParamsEdit = isPickLineupEdit ? normalizeEventParamsForAdmin('pick-lineup', parsed) : null;
      const rankScoreParamsEdit = isRankScoreGameEdit ? normalizeRankScoreGameParams(parsed) : null;
      const hiddenParamsEdit = isHiddenEventEdit ? normalizeHiddenEventParams(parsed) : null;
      const next = eventsOfSelected.map(e => e.id === editId ? {
        ...e,
        title: editForm.title.trim() || e.title,
        template: editForm.template,
        params: hiddenParamsEdit || rankScoreParamsEdit || pickLineupParamsEdit || (editForm.inputMode === 'hole' && isAttemptTemplate({template:editForm.template}) ? { ...parsed, selectedHoles: normalizedInputHoles(parsed.selectedHoles) } : parsed),
        ...(isHiddenEventEdit ? { sameGroupOnly: !!hiddenParamsEdit.sameGroupOnly, sameGroupTargetOnly: !!hiddenParamsEdit.sameGroupOnly, targetScope: hiddenParamsEdit.targetScope || 'all', opponentScope: hiddenParamsEdit.opponentScope || 'all' } : {}),
        target: isHiddenEventEdit ? normalizeHiddenPreviewTarget(hiddenParamsEdit, e.target) : (isRankScoreGameEdit ? getRankScoreGameTarget(rankScoreParamsEdit) : (isPickLineupEdit ? ((pickLineupParamsEdit?.mode === 'vote1' || pickLineupParamsEdit?.mode === 'vote2') ? 'vote' : (e.target === 'vote' ? 'person' : e.target)) : (isBingoEdit ? 'room' : (isGroupRoomHoleBattleEdit ? (battleModeEdit === 'room' ? 'room' : battleModeEdit === 'person' ? 'person' : 'group') : e.target)))),
        rankOrder: isHiddenEventEdit ? normalizeHiddenPreviewOrder(hiddenParamsEdit, e.rankOrder) : (isRankScoreGameEdit ? rankScoreParamsEdit.winnerOrder : (isPickLineupEdit && (pickLineupParamsEdit?.mode === 'vote1' || pickLineupParamsEdit?.mode === 'vote2') ? ((e.rankOrder === 'desc' || e.rankOrder === 'asc') ? e.rankOrder : 'asc') : (isBingoEdit ? 'desc' : (isGroupRoomHoleBattleEdit ? 'asc' : e.rankOrder)))),
        inputMode: (editForm.template === 'hole-rank-force' || editForm.template === 'bingo') ? 'accumulate' : editForm.inputMode,
        attempts: (editForm.template === 'hole-rank-force' || editForm.template === 'bingo') ? 18 : (editForm.inputMode === 'hole' ? 18 : Number(editForm.attempts || 4)),
      } : e);
      await commitEventsList(next);
      setEditId(null);
      setEditForm(null);
      setEditParamOpen(false);
    } catch {
      alert('파라미터(JSON)가 올바르지 않습니다.');
    }
  };

  /* ── 미리보기(계산) ───────────────────────────────────── */
  const [viewTab, setViewTab] = useState('person'); // person | room | team | group | jo | vote
  const [viewOrder, setViewOrder] = useState('asc');
  const sign = viewOrder === 'desc' ? -1 : 1;

  const compute = (def, raw) => {
    const arr = Array.isArray(raw) ? raw
      : (raw && typeof raw === 'object' && Array.isArray(raw.values) ? raw.values : [raw]);
    const t = def?.template || 'raw-number';
    const p = def?.params || {};
    const bonusRows = Array.isArray(p.bonus) ? p.bonus : [];
    const bonusMap  = bonusRows.reduce((m, r) => (r?.label ? (m[r.label] = Number(r.score||0), m) : m), {});

    const scoreOfAt = (n, i) => {
      const v = Number(n ?? 0);
      let base = v;
      if (t === 'raw-number') base = v;
      else if (t === 'number-convert') base = Math.round(v * Number(p.factor ?? 1));
      else if (t === 'range-convert' || t === 'range-convert-bonus') {
        const tb = Array.isArray(p.table) ? p.table : [];
        let hit = 0;
        for (const r of tb) {
          const okMin = r.min === '' || r.min == null || v >= Number(r.min);
          const okMax = r.max === '' || r.max == null || v <= Number(r.max);
          if (okMin && okMax) { hit = Number(r.score ?? 0); break; }
        }
        base = hit;
      }
      if (t === 'range-convert-bonus' || t === 'raw-number') {
        const tag = (raw && typeof raw === 'object' && Array.isArray(raw.bonus)) ? raw.bonus[i] : (raw && typeof raw === 'object' ? raw.bonus : undefined);
        const bonus = bonusMap[String(tag || '')] || 0;
        return base + bonus;
      }
      return base;
    };

    return arr.map((n, i) => scoreOfAt(n, i)).reduce((a, b) => a + b, 0);
  };
  const aggregate = (arr = []) => arr.map(Number).filter(Number.isFinite).reduce((a, b) => a + b, 0);

  const participantsBase = Array.isArray(eventData?.participants) ? eventData.participants : [];
  const participantsScored = (typeof overlayScoresToParticipants === 'function') ? overlayScoresToParticipants(participantsBase) : participantsBase;
  const roomCount    = Number(eventData?.roomCount || 0);
  // ★ 실력방 이벤트 미참여 설정은 이벤트 계산/미리보기/모니터에만 적용
  //   원본 participants 및 일반 결과표에는 영향을 주지 않습니다.
  const participants = filterSkillRoomEventParticipants(
    eventData?.skillRoomConfig,
    participantsScored,
    { roomCount, participants: participantsScored }
  );
  const roomNames    = (Array.isArray(eventData?.roomNames) && eventData.roomNames.length)
    ? eventData.roomNames : Array.from({ length: roomCount }, (_, i) => `${i + 1}번방`);
  const inputsAll    = useMemo(() => ((eventData?.eventInputs && typeof eventData.eventInputs === 'object') ? eventData.eventInputs : {}), [eventData?.eventInputs]);
  const getInputsSlot = useCallback((evId) => ((inputsAll?.[evId] && typeof inputsAll[evId] === 'object') ? inputsAll[evId] : {}), [inputsAll]);

  const [previewId, setPreviewId] = useState(normalizedEventsOfSelected[0]?.id || '');
  useEffect(() => { if (normalizedEventsOfSelected.length && !previewId) setPreviewId(normalizedEventsOfSelected[0].id); }, [normalizedEventsOfSelected, previewId]);
  const previewDef = useMemo(() => normalizedEventsOfSelected.find(e => e.id === previewId) || null, [normalizedEventsOfSelected, previewId]);

  // ★ 미리보기 컨트롤 값 ↔ 이벤트 설정 양방향 동기화
  useEffect(() => {
    if (previewDef) {
      setViewTab(previewDef.target || 'person');
      setViewOrder(previewDef.rankOrder || 'asc');
    }
  }, [previewDef]);

  const persistPreviewConfig = (tab, order) => {
    if (!previewDef) return;
    const next = eventsOfSelected.map(e =>
      e.id === previewDef.id
        ? { ...e, target: (tab ?? (previewDef.target || 'person')), rankOrder: (order ?? (previewDef.rankOrder || 'asc')) }
        : e
    );
    commitEventsList(next, 'preview-config');
  };

  const perP = inputsAll?.[previewId]?.person || {};
  const perR = inputsAll?.[previewId]?.room   || {};
  const perT = inputsAll?.[previewId]?.team   || {};

  const holeRankForcePreview = useMemo(() => {
    if (!previewDef || previewDef.template !== 'hole-rank-force') return null;
    return computeHoleRankForce(previewDef, participants, inputsAll, { roomNames, roomCount });
  }, [previewDef, participants, inputsAll, roomNames, roomCount]);

  const bingoPreview = useMemo(() => {
    if (!previewDef || previewDef.template !== 'bingo') return null;
    return computeBingo(previewDef, participants, inputsAll, { roomNames, roomCount });
  }, [previewDef, participants, inputsAll, roomNames, roomCount]);

  const rankScoreGamePreview = useMemo(() => {
    if (!previewDef || previewDef.template !== 'rank-score-game') return null;
    return computeRankScoreGame({ ...previewDef, rankOrder: viewOrder }, participants, inputsAll?.[previewId] || {}, { roomNames, roomCount });
  }, [previewDef, participants, inputsAll, previewId, roomNames, roomCount, viewOrder]);

  const hiddenEventPreview = useMemo(() => {
    if (!previewDef || previewDef.template !== 'hidden-event') return null;
    return computeHiddenEvent(previewDef, participants, inputsAll?.[previewId] || {}, { roomNames, roomCount });
  }, [previewDef, participants, inputsAll, previewId, roomNames, roomCount]);

  const personRowsBase = useMemo(() => {
    if (!previewDef) return [];
    if (previewDef.template === 'hole-rank-force') {
      return Array.isArray(holeRankForcePreview?.personRows)
        ? holeRankForcePreview.personRows.map((r) => ({ id: r.id, name: r.name, room: r.room, score: r.value }))
        : [];
    }
    if (previewDef.template === 'bingo') {
      return Array.isArray(bingoPreview?.personRows)
        ? bingoPreview.personRows.map((r) => ({ id: r.id, name: r.name, room: r.room, score: r.value }))
        : [];
    }
    if (previewDef.template === 'rank-score-game') {
      return Array.isArray(rankScoreGamePreview?.personRows)
        ? rankScoreGamePreview.personRows.map((r) => ({ id: r.id, name: r.name, room: r.room, score: r.value }))
        : [];
    }
    if (previewDef.template === 'hidden-event') {
      return Array.isArray(hiddenEventPreview?.personRows)
        ? hiddenEventPreview.personRows.map((r) => ({ id: r.selectorId || r.id, name: r.name, room: r.room, score: r.point ?? r.value }))
        : [];
    }
    return participants.map((p) => ({ id: p.id, name: p.nickname, room: p.room, score: compute(previewDef, perP[p.id]) }));
  }, [participants, perP, previewDef, holeRankForcePreview, bingoPreview, rankScoreGamePreview, hiddenEventPreview]);

  const personRows = useMemo(() => {
    const rows = [...personRowsBase];
    rows.sort((a, b) => sign * (a.score - b.score));
    return rows;
  }, [personRowsBase, sign]);

  const roomRows = useMemo(() => {
    if (!previewDef) return [];
    if (previewDef.template === 'hole-rank-force') {
      const arr = Array.isArray(holeRankForcePreview?.roomRows)
        ? holeRankForcePreview.roomRows.map((r) => ({ room: r.room, name: r.name, score: r.value }))
        : [];
      arr.sort((a, b) => sign * (a.score - b.score));
      return arr;
    }
    if (previewDef.template === 'bingo') {
      const arr = Array.isArray(bingoPreview?.roomRows)
        ? bingoPreview.roomRows.map((r) => ({ room: r.room, name: r.name, score: r.value }))
        : [];
      arr.sort((a, b) => sign * (a.score - b.score));
      return arr;
    }
    if (previewDef.template === 'rank-score-game') {
      return Array.isArray(rankScoreGamePreview?.roomRows)
        ? rankScoreGamePreview.roomRows.map((r) => ({ room: r.room, name: r.name, score: r.value }))
        : [];
    }
    if (previewDef.template === 'hidden-event') {
      const cfg = normalizeHiddenEventParams(previewDef.params);
      if (cfg.mode === 'personal') {
        const map = new Map();
        for (let r = 1; r <= roomCount; r += 1) {
          map.set(r, { room: r, name: roomNames[r - 1]?.trim() || `${r}번방`, score: 0 });
        }
        (hiddenEventPreview?.matchRows || []).forEach((row) => {
          const roomNo = Number(row?.room ?? 0);
          if (!Number.isFinite(roomNo) || roomNo < 1) return;
          if (!map.has(roomNo)) map.set(roomNo, { room: roomNo, name: roomNames[roomNo - 1]?.trim() || `${roomNo}번방`, score: 0 });
          const bucket = map.get(roomNo);
          bucket.score += Number(row?.point ?? 0) || 0;
        });
        const rows = Array.from(map.values());
        rows.sort((a, b) => b.score - a.score || a.room - b.room);
        return rows;
      }
    }
    const arr = [];
    for (let r = 1; r <= roomCount; r++) {
      const ppl = participants.filter(p => p.room === r);
      if (perR[r] != null) arr.push({ room: r, name: roomNames[r - 1], score: compute(previewDef, perR[r]) });
      else arr.push({ room: r, name: roomNames[r - 1], score: aggregate(ppl.map(p => compute(previewDef, perP[p.id]))) });
    }
    arr.sort((a, b) => sign * (a.score - b.score));
    return arr;
  }, [participants, perP, perR, previewDef, roomCount, roomNames, sign, holeRankForcePreview, bingoPreview, rankScoreGamePreview, hiddenEventPreview]);

  // 팀(포볼) 계산: 1조/2조 기준으로 A/B팀 구성
  const teamRows = useMemo(() => {
    if (!previewDef) return [];
    if (previewDef.template === 'hole-rank-force') {
      const rows = Array.isArray(holeRankForcePreview?.teamRows)
        ? holeRankForcePreview.teamRows.map((t) => ({ key: t.key, label: t.label, score: t.value }))
        : [];
      rows.sort((a, b) => sign * (a.score - b.score));
      return rows;
    }
    if (previewDef.template === 'bingo') {
      const rows = Array.isArray(bingoPreview?.teamRows)
        ? bingoPreview.teamRows.map((t) => ({ key: t.key, label: t.label, score: t.value }))
        : [];
      rows.sort((a, b) => sign * (a.score - b.score));
      return rows;
    }
    if (previewDef.template === 'rank-score-game') {
      return Array.isArray(rankScoreGamePreview?.teamRows)
        ? rankScoreGamePreview.teamRows.map((t) => ({ key: t.key, label: t.label, score: t.value }))
        : [];
    }
    if (previewDef.template === 'hidden-event') {
      return Array.isArray(hiddenEventPreview?.teamRows)
        ? hiddenEventPreview.teamRows.map((t) => ({ key: t.key, label: t.label, score: t.value }))
        : [];
    }
    const rows = [];
    for (let r = 1; r <= roomCount; r++) {
      const ppl = participants.filter(p => p.room === r);
      const pair1 = []; const pair2 = [];
      ppl.forEach(m => {
        const pr = getPairNo(m);
        if (pr === 2) pair2.push(m);
        else pair1.push(m); // 1 또는 NaN → 일단 1조로
      });
      const teams = [
        { key: `${r}-A`, label: `${roomNames[r - 1]} A팀`, members: pair1.slice(0,2) },
        { key: `${r}-B`, label: `${roomNames[r - 1]} B팀`, members: pair2.slice(0,2) },
      ];
      teams.forEach(t => {
        if (perT[t.key] != null) rows.push({ key: t.key, label: t.label, score: compute(previewDef, perT[t.key]) });
        else rows.push({ key: t.key, label: t.label, score: aggregate(t.members.map(m => compute(previewDef, perP[m?.id]))) });
      });
    }
    rows.sort((a, b) => sign * (a.score - b.score));
    return rows;
  }, [participants, perP, perT, previewDef, roomCount, roomNames, sign, holeRankForcePreview, bingoPreview, rankScoreGamePreview, hiddenEventPreview]);


  const joRoomRows = useMemo(() => {
    if (!previewDef) return [];
    return buildJoRoomRows(personRowsBase, participants, roomCount, roomNames, viewOrder);
  }, [previewDef, personRowsBase, participants, roomCount, roomNames, viewOrder]);

  /* ── 이벤트 불러오기(다른 대회에서) ───────────────────── */
  const [importFromId, setImportFromId] = useState('');
  const [importList, setImportList] = useState([]);
  const loadImportList = async (id) => {
    if (!id) { setImportList([]); return; }
    try {
      const snap = await getDoc(doc(db, 'events', id));
      const data = snap.data() || {};
      const arr  = Array.isArray(data.events) ? data.events : [];
      setImportList(arr.map(ev => ({ ...ev, _checked: false })));
    } catch (e) {
      setImportList([]);
    }
  };
  const toggleImportCheck = (idx) => setImportList(list => { const n = [...list]; n[idx] = { ...n[idx], _checked: !n[idx]._checked }; return n; });
  const cloneImportedEvent = (ev) => {
    const item = { ...ev, id: uid(), enabled: true };
    delete item._checked;

    // 이벤트 불러오기는 "설정"만 가져오고, 이전 대회의 운영 상태/공개 상태는 새 대회에 넘기지 않습니다.
    // 실제 선택/무작위 배정 내역은 eventInputs에 저장되며, 새 id로 복사되므로 원칙적으로 넘어오지 않습니다.
    if (item.template === 'hidden-event') {
      const params = normalizeHiddenEventParams(item.params || {});
      item.params = { ...params, revealed: false, selectionLocked: false, locked: false };
      item.target = normalizeHiddenPreviewTarget(item.params, item.target);
      item.rankOrder = normalizeHiddenPreviewOrder(item.params, item.rankOrder);
    } else if (item.template === 'pick-lineup') {
      item.params = { ...(item.params || {}), selectionLocked: false, locked: false, selectionRevealed: false, revealed: false, publicSelection: false, showSelections: false };
    } else if (item.template === 'rank-score-game') {
      const params = normalizeRankScoreGameParams(item.params || {});
      item.params = { ...params, selectionLocked: false, locked: false, selectionRevealed: false, revealed: false };
    }

    return item;
  };
  const doImport = async () => {
    const picked = importList.filter(x => x._checked);
    if (!picked.length) { alert('가져올 이벤트를 선택하세요.'); return; }
    const cloned = picked.map(cloneImportedEvent);
    const list = [...eventsOfSelected, ...cloned];
    await commitEventsList(list);
    alert(`${picked.length}개의 이벤트를 불러왔습니다.`);
    setImportFromId(''); setImportList([]);
  };

  const formatMeta = (ev) => {
    if (ev?.template === 'hidden-event') {
      return getHiddenEventMetaText(ev?.params);
    }
    if (ev?.template === 'rank-score-game') {
      return getRankScoreGameMetaText(ev?.params);
    }
    if (ev?.template === 'group-battle') {
      const m = ev?.params?.mode === 'single' ? '개인선택' : '그룹';
      const metric = ev?.params?.metric === 'score' ? '점수' : '결과';
      return `group-battle · ${m} · ${metric}`;
    }
    if (ev?.template === 'hole-rank-force') {
      const holes = Array.isArray(ev?.params?.selectedHoles) && ev.params.selectedHoles.length ? ev.params.selectedHoles.length : 18;
      const slots = Array.isArray(ev?.params?.selectedSlots) && ev.params.selectedSlots.length ? ev.params.selectedSlots.length : 4;
      return `hole-rank-force · ${holes}홀 · 참가자${slots}명`;
    }
    if (ev?.template === 'pick-lineup') {
      const cfg = getPickLineupConfig(ev);
      if (cfg.mode === 'vote1' || cfg.mode === 'vote2') {
        const candidateText = cfg.voteSlots.map((slot, idx) => `${String(slot?.title ?? '').trim() || `투표${idx + 1}`}:${slot.candidateIds.length}명`).join(', ');
        const modeText = cfg.mode === 'vote1' ? '투표1' : '투표2';
        const calcText = cfg.mode === 'vote1' ? ` · ${cfg.vote1CalcMethod === 'min' ? '최저결과1명' : '결과합계'}` : '';
        const multiText = cfg.mode === 'vote1' && cfg.vote1MultiSelect ? ' · 복수선택' : '';
        return `pick-lineup · ${modeText} · ${cfg.voteCount}건${calcText}${multiText}${candidateText ? ` · ${candidateText}` : ''}`;
      }
      if (cfg.mode === 'single') {
        return `pick-lineup · 개인 · ${cfg.pickCount}명 선택`;
      }
      const openGroups = cfg.openGroups.length
        ? cfg.openGroups.map((g) => `${g}조`).join(', ')
        : '1조';
      const lastHalf = cfg.lastPlaceHalf ? ' · 꼴등반띵' : '';
      return `pick-lineup · 조 · ${openGroups}${lastHalf}`;
    }
    if (ev?.template === 'bingo') {
      return `bingo · ${getBingoCountText(ev?.params)}`;
    }
    if (ev?.template === 'group-room-hole-battle') {
      return `group-room-hole-battle · ${getGroupRoomHoleBattleMetaText(ev?.params)}`;
    }
    const t = ev.template === 'raw-number' ? 'raw-number'
      : ev.template === 'range-convert' ? 'range'
      : ev.template === 'range-convert-bonus' ? 'range+bonus'
      : 'number-convert';
    const mode = ev.inputMode === 'hole' ? '홀' : ev.inputMode === 'accumulate' ? `누적(${ev.attempts || 4})` : '갱신';
    return `${t} · ${mode}`;
  };



  /* ── 이벤트 결과 전용 G핸디(오버라이드) 수정 ─────────────────── */
  const [handicapEditId, setHandicapEditId] = useState(null);

  const openHandicapEditor = (ev) => {
    if (!ev || (ev.template !== 'group-battle' && ev.template !== 'pick-lineup' && ev.template !== 'hidden-event' && ev.template !== 'rank-score-game')) return;
    setHandicapEditId(ev.id);
    setOpenMenuId(null);
    setMenuUpId(null);
  };

  const closeHandicapEditor = () => {
    setHandicapEditId(null);
  };

  const handicapEditEvent = useMemo(() => {
    if (!handicapEditId) return null;
    return (normalizedEventsOfSelected || []).find(e => e.id === handicapEditId) || null;
  }, [normalizedEventsOfSelected, handicapEditId]);

  const pickLineupMonitorEvent = useMemo(() => {
    if (!monitorId) return null;
    return (normalizedEventsOfSelected || []).find((e) => e.id === monitorId) || null;
  }, [normalizedEventsOfSelected, monitorId]);

  const bingoMonitorEvent = useMemo(() => {
    if (!bingoMonitorId) return null;
    return (normalizedEventsOfSelected || []).find((e) => e.id === bingoMonitorId) || null;
  }, [normalizedEventsOfSelected, bingoMonitorId]);

  const groupRoomHoleMonitorEvent = useMemo(() => {
    if (!groupRoomHoleMonitorId) return null;
    return (normalizedEventsOfSelected || []).find((e) => e.id === groupRoomHoleMonitorId) || null;
  }, [normalizedEventsOfSelected, groupRoomHoleMonitorId]);


  const hiddenMonitorEvent = useMemo(() => {
    if (!hiddenMonitorId) return null;
    return (normalizedEventsOfSelected || []).find((e) => e.id === hiddenMonitorId) || null;
  }, [normalizedEventsOfSelected, hiddenMonitorId]);

  const rankScoreMonitorEvent = useMemo(() => {
    if (!rankScoreMonitorId) return null;
    return (normalizedEventsOfSelected || []).find((e) => e.id === rankScoreMonitorId) || null;
  }, [normalizedEventsOfSelected, rankScoreMonitorId]);

  const saveHandicapOverrides = async (overridesMap) => {
    if (!handicapEditEvent) return;
    const safe = (overridesMap && typeof overridesMap === 'object') ? overridesMap : {};
    const next = (eventsOfSelected || []).map(e => {
      if (e.id !== handicapEditEvent.id) return e;
      const params = { ...(e.params || {}), handicapOverrides: safe };
      return { ...e, params };
    });
    await commitEventsList(next);
  };

  const saveHiddenPersonalPoints = async (pointsMap) => {
    if (!hiddenMonitorEvent) return;
    const safe = normalizeHiddenPersonalPoints(pointsMap);
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== hiddenMonitorEvent.id) return e;
      const params = normalizeHiddenEventParams({ ...(e.params || {}), personalPoints: safe });
      return { ...e, params, target: normalizeHiddenPreviewTarget(params, e.target), rankOrder: normalizeHiddenPreviewOrder(params, e.rankOrder) };
    });
    await commitEventsList(next);
  };

  const togglePickLineupLock = async (locked) => {
    if (!pickLineupMonitorEvent) return;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== pickLineupMonitorEvent.id) return e;
      const params = { ...(e.params || {}), selectionLocked: !!locked };
      return { ...e, params };
    });
    await commitEventsList(next);
  };

  const togglePickLineupReveal = async (revealed) => {
    if (!pickLineupMonitorEvent) return;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== pickLineupMonitorEvent.id) return e;
      const params = { ...(e.params || {}), selectionRevealed: !!revealed, revealed: !!revealed, publicSelection: !!revealed, showSelections: !!revealed };
      return { ...e, params };
    });
    await commitEventsList(next);
  };

  const savePickLineupSelection = async (selector, memberIds = []) => {
    if (!pickLineupMonitorEvent || !selector) return;
    if (!ensureEventWriteReady('개인/조 선택 대결 수정 저장')) return;
    const selectorId = String(selector?.id ?? '');
    if (!selectorId) return;
    const requiredCount = getPickLineupRequiredCount(pickLineupMonitorEvent);
    const ids = (Array.isArray(memberIds) ? memberIds : [])
      .map((id) => String(id ?? '').trim())
      .slice(0, requiredCount);
    while (ids.length < requiredCount) ids.push('');
    const hasAny = ids.some(Boolean);
    const now = Date.now();

    if (typeof updateEventInputsTransaction === 'function') {
      await updateEventInputsTransaction(eventId, (freshBase) => {
        const next = { ...(freshBase || {}) };
        const slot = { ...(next[pickLineupMonitorEvent.id] || {}) };
        const person = { ...(slot.person || {}) };
        if (hasAny) {
          person[selectorId] = {
            ...((person && person[selectorId]) || {}),
            memberIds: ids,
            selectedAt: now,
            assignedBy: 'admin',
          };
        } else {
          delete person[selectorId];
        }
        slot.person = person;
        next[pickLineupMonitorEvent.id] = slot;
        return next;
      });
    } else {
      const all = { ...(inputsAll || {}) };
      const slot = { ...(all[pickLineupMonitorEvent.id] || {}) };
      const person = { ...(slot.person || {}) };
      if (hasAny) {
        person[selectorId] = {
          ...((person && person[selectorId]) || {}),
          memberIds: ids,
          selectedAt: now,
          assignedBy: 'admin',
        };
      } else {
        delete person[selectorId];
      }
      slot.person = person;
      all[pickLineupMonitorEvent.id] = slot;
      await safeUpdateEventImmediate({ eventInputs: all, inputsUpdatedAt: now }, false, '이벤트 입력 저장');
    }
    try { broadcastEventSync(eventId, { reason: 'pickLineupSelectionEdit' }); } catch {}
  };

  const cancelPickLineupSelection = async (selector) => {
    await savePickLineupSelection(selector, []);
  };

  const toggleBingoInputLock = async (locked) => {
    if (!bingoMonitorEvent) return;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== bingoMonitorEvent.id) return e;
      const params = { ...(e.params || {}), inputLocked: !!locked };
      return { ...e, params };
    });
    await commitEventsList(next);
  };

  const toggleGroupRoomHoleLock = async (locked) => {
    if (!groupRoomHoleMonitorEvent) return;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== groupRoomHoleMonitorEvent.id) return e;
      const params = { ...(e.params || {}), selectionLocked: !!locked };
      return { ...e, params };
    });
    await commitEventsList(next);
  };


  const toggleHiddenReveal = async (revealed) => {
    if (!hiddenMonitorEvent) return;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== hiddenMonitorEvent.id) return e;
      const params = normalizeHiddenEventParams({ ...(e.params || {}), revealed: !!revealed });
      return { ...e, params, target: normalizeHiddenPreviewTarget(params, e.target), rankOrder: normalizeHiddenPreviewOrder(params, e.rankOrder) };
    });
    await commitEventsList(next);
  };

  const toggleHiddenLock = async (ev, locked = null) => {
    if (!ev) return;
    const current = normalizeHiddenEventParams(ev.params);
    const nextLocked = typeof locked === 'boolean' ? locked : !current.selectionLocked;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== ev.id) return e;
      const params = normalizeHiddenEventParams({ ...(e.params || {}), selectionLocked: nextLocked });
      return { ...e, params, target: normalizeHiddenPreviewTarget(params, e.target), rankOrder: normalizeHiddenPreviewOrder(params, e.rankOrder) };
    });
    await commitEventsList(next);
    setOpenMenuId(null);
    setMenuUpId(null);
  };

  const toggleRankScoreReveal = async (revealed) => {
    if (!rankScoreMonitorEvent) return;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== rankScoreMonitorEvent.id) return e;
      const params = normalizeRankScoreGameParams({ ...(e.params || {}), revealed: !!revealed });
      return { ...e, params, target: getRankScoreGameTarget(params), rankOrder: params.winnerOrder };
    });
    await commitEventsList(next);
  };

  const toggleRankScoreLock = async (locked) => {
    if (!rankScoreMonitorEvent) return;
    const next = (eventsOfSelected || []).map((e) => {
      if (e.id !== rankScoreMonitorEvent.id) return e;
      const params = normalizeRankScoreGameParams({ ...(e.params || {}), selectionLocked: !!locked });
      return { ...e, params, target: getRankScoreGameTarget(params), rankOrder: params.winnerOrder };
    });
    await commitEventsList(next);
  };

  const saveRankScorePairs = async (ev, pairs) => {
    if (!ev) return;
    if (!ensureEventWriteReady('대회 순위 점수 게임 배정 저장')) return;
    const all = { ...(inputsAll || {}) };
    const slot = { ...(all[ev.id] || {}) };
    slot.shared = { ...(slot.shared || {}), rankScorePairs: normalizeRankScorePairs(pairs || {}), assignedAt: Date.now(), assignedBy: 'admin' };
    all[ev.id] = slot;
    if (typeof updateEventInputsTransaction === 'function') {
      await updateEventInputsTransaction(eventId, (freshBase) => {
        const next = { ...(freshBase || {}) };
        const freshSlot = { ...(next[ev.id] || {}) };
        freshSlot.shared = { ...(freshSlot.shared || {}), ...slot.shared };
        next[ev.id] = freshSlot;
        return next;
      });
    } else {
      await safeUpdateEventImmediate({ eventInputs: all, inputsUpdatedAt: Date.now() }, false, '이벤트 입력 저장');
    }
    try { broadcastEventSync(eventId, { reason: 'rankScorePairs' }); } catch {}
  };

  const saveRankScoreDirectPairs = async (ev, pairs) => {
    if (!ev) return;
    if (!ensureEventWriteReady('대회 순위 점수 게임 선택 저장')) return;
    const all = { ...(inputsAll || {}) };
    const slot = { ...(all[ev.id] || {}) };
    slot.shared = { ...(slot.shared || {}), rankScoreDirectPairs: normalizeRankScoreDirectPairs(pairs || {}), assignedAt: Date.now(), assignedBy: 'admin' };
    all[ev.id] = slot;
    if (typeof updateEventInputsTransaction === 'function') {
      await updateEventInputsTransaction(eventId, (freshBase) => {
        const next = { ...(freshBase || {}) };
        const freshSlot = { ...(next[ev.id] || {}) };
        freshSlot.shared = { ...(freshSlot.shared || {}), ...slot.shared };
        next[ev.id] = freshSlot;
        return next;
      });
    } else {
      await safeUpdateEventImmediate({ eventInputs: all, inputsUpdatedAt: Date.now() }, false, '이벤트 입력 저장');
    }
    try { broadcastEventSync(eventId, { reason: 'rankScoreDirectPairs' }); } catch {}
  };

  const assignRankScorePair = async (me, partner) => {
    if (!rankScoreMonitorEvent || !me || !partner) return;
    const params = normalizeRankScoreGameParams(rankScoreMonitorEvent.params);
    if (params.gameType !== 'randomPair') return;
    const meSide = getRankScoreGroupSide(me, params);
    const partnerSide = getRankScoreGroupSide(partner, params);
    if (!meSide || !partnerSide || meSide === partnerSide) {
      alert('포볼 배정은 A/B그룹이 서로 다른 참가자끼리만 가능합니다.');
      return;
    }
    const slot = getInputsSlot(rankScoreMonitorEvent.id);
    const pairs = normalizeRankScorePairs(slot?.shared?.rankScorePairs || {});
    const meId = String(me.id);
    const partnerId = String(partner.id);
    [meId, partnerId].forEach((pid) => {
      const prev = pairs[pid];
      if (prev != null) delete pairs[String(prev)];
      delete pairs[pid];
    });
    pairs[meId] = partnerId;
    pairs[partnerId] = meId;
    await saveRankScorePairs(rankScoreMonitorEvent, pairs);
  };

  const assignRankScoreDirectPair = async (me, partner) => {
    if (!rankScoreMonitorEvent || !me || !partner) return;
    const params = normalizeRankScoreGameParams(rankScoreMonitorEvent.params);
    if (params.gameType !== 'directPair') return;
    if (params.directExcludeSameGroupTargets !== false && getPreviewGroupNo(me) === getPreviewGroupNo(partner)) {
      alert('현재 설정에서는 같은 조 참가자를 선택할 수 없습니다.');
      return;
    }
    const slot = getInputsSlot(rankScoreMonitorEvent.id);
    const pairs = normalizeRankScoreDirectPairs(slot?.shared?.rankScoreDirectPairs || {});
    const meId = String(me.id);
    const partnerId = String(partner.id);
    if (!meId || !partnerId || meId === partnerId) return;
    pairs[meId] = partnerId;
    await saveRankScoreDirectPairs(rankScoreMonitorEvent, pairs);
  };

  const cancelRankScoreDirectPair = async (me) => {
    if (!rankScoreMonitorEvent || !me) return;
    const slot = getInputsSlot(rankScoreMonitorEvent.id);
    const pairs = normalizeRankScoreDirectPairs(slot?.shared?.rankScoreDirectPairs || {});
    delete pairs[String(me.id)];
    await saveRankScoreDirectPairs(rankScoreMonitorEvent, pairs);
  };

  const assignRankScoreRandomPairs = async () => {
    if (!rankScoreMonitorEvent) return;
    const params = normalizeRankScoreGameParams(rankScoreMonitorEvent.params);
    if (params.gameType !== 'randomPair') return;

    const slot = getInputsSlot(rankScoreMonitorEvent.id);
    const pairs = normalizeRankScorePairs(slot?.shared?.rankScorePairs || {});
    const alreadyPaired = new Set();
    Object.entries(pairs || {}).forEach(([a, b]) => {
      if (!a || !b) return;
      alreadyPaired.add(String(a));
      alreadyPaired.add(String(b));
    });

    const shuffleLocal = (arr) => [...arr].sort(() => Math.random() - 0.5);
    const unpairedA = shuffleLocal((participants || []).filter((p) => {
      const pid = String(p?.id ?? '');
      return pid && !alreadyPaired.has(pid) && getRankScoreGroupSide(p, params) === 'A';
    }));
    const unpairedB = shuffleLocal((participants || []).filter((p) => {
      const pid = String(p?.id ?? '');
      return pid && !alreadyPaired.has(pid) && getRankScoreGroupSide(p, params) === 'B';
    }));

    const count = Math.min(unpairedA.length, unpairedB.length);
    if (!count) {
      alert('무작위 배정할 미배정 참가자가 없습니다.');
      return;
    }

    for (let i = 0; i < count; i += 1) {
      const aId = String(unpairedA[i]?.id ?? '');
      const bId = String(unpairedB[i]?.id ?? '');
      if (!aId || !bId) continue;
      pairs[aId] = bId;
      pairs[bId] = aId;
    }

    await saveRankScorePairs(rankScoreMonitorEvent, pairs);
    alert(`${count}팀이 무작위 배정되었습니다.`);
  };

  const cancelRankScorePair = async (me) => {
    if (!rankScoreMonitorEvent || !me) return;
    const slot = getInputsSlot(rankScoreMonitorEvent.id);
    const pairs = normalizeRankScorePairs(slot?.shared?.rankScorePairs || {});
    const meId = String(me.id);
    const partnerId = String(pairs[meId] || '');
    if (partnerId) delete pairs[partnerId];
    delete pairs[meId];
    await saveRankScorePairs(rankScoreMonitorEvent, pairs);
  };

  const saveHiddenMonitorInputs = async (ev, slot, reason = 'hiddenMonitor') => {
    if (!ev) return;
    if (!ensureEventWriteReady('히든 이벤트 배정 저장')) return;
    const all = { ...(inputsAll || {}) };
    all[ev.id] = slot;
    const now = Date.now();
    if (typeof updateEventInputsTransaction === 'function') {
      await updateEventInputsTransaction(eventId, (freshBase) => {
        const next = { ...(freshBase || {}) };
        next[ev.id] = slot;
        return next;
      });
    } else {
      await safeUpdateEventImmediate({ eventInputs: all, inputsUpdatedAt: now }, false, '이벤트 입력 저장');
    }
    try { broadcastEventSync(eventId, { reason }); } catch {}
  };

  // 운영자 강제 변경: 화면 캐시를 이용해 전체 eventInputs를 덮어쓰지 않고
  // 트랜잭션의 서버 최신 슬롯에서 기존 양쪽 팀원을 정리한 뒤 새 팀을 확정합니다.
  const assignHiddenSelection = async (me, partner) => {
    if (!hiddenMonitorEvent || !me || !partner) return;
    if (!ensureEventWriteReady('히든 이벤트 강제 배정')) return;
    const params = normalizeHiddenEventParams(hiddenMonitorEvent.params);
    const meId = String(me.id ?? '');
    const partnerId = String(partner.id ?? '');
    if (!meId || !partnerId || meId === partnerId) return;
    if (params.mode === 'personal') {
      const onlySame = params.sameGroupOnly || params.targetScope === 'sameGroup';
      if (onlySame && getPreviewGroupNo(me) !== getPreviewGroupNo(partner)) throw new Error('같은 조 참가자만 지목할 수 있습니다.');
    }
    if (params.mode === 'fourball') {
      if (isHiddenForbiddenPair(params, meId, partnerId)) throw new Error('금지-페어로 설정된 두 참가자는 같은 팀이 될 수 없습니다.');
      if (params.fourballMode === 'select' && params.excludeSameGroupTargets !== false && getPreviewGroupNo(me) === getPreviewGroupNo(partner)) {
        throw new Error('현재 설정에서는 같은 조 참가자를 선택할 수 없습니다.');
      }
      if (params.fourballMode !== 'select') {
        const a = getHiddenFourballSide(me, params), b = getHiddenFourballSide(partner, params);
        if (!a || !b || a === b) throw new Error('A/B 그룹이 서로 다른 참가자만 배정할 수 있습니다.');
      }
    }
    const now=Date.now();
    const buildNext = (freshBase={},freshEvent={}) => {
      const liveDef=(Array.isArray(freshEvent.events)?freshEvent.events:[]).find(e=>String(e?.id)===String(hiddenMonitorEvent.id));
      const liveParams=normalizeHiddenEventParams(liveDef?.params || params);
      if(liveParams.mode==='fourball' && isHiddenForbiddenPair(liveParams,meId,partnerId)) {
        throw new Error('금지-페어로 설정된 두 참가자는 같은 팀이 될 수 없습니다.');
      }
      const all={...(freshBase || {})};
      const slot={...(all[hiddenMonitorEvent.id] || {})};
      const person={...(slot.person || {})};
      const shared={...(slot.shared || {})};
      if (params.mode === 'personal' || (params.mode === 'fourball' && params.fourballMode === 'select')) {
        person[meId] = {...(person[meId] || {}),opponentId:partnerId,selectedAt:now,assignedBy:'admin'};
        slot.person=person;
      } else {
        // self 모드는 person/shared 양쪽에 기록되므로 두 경로를 동시에 정리해야 함.
        const pairs=normalizeHiddenFourballPairs({
          ...normalizeHiddenFourballPairs(shared.hiddenFourballPairs || shared.pairs || {}),
          ...(params.fourballMode==='self' ? getHiddenFourballPairsFromPerson(person) : {}),
        });
        const affected=new Set([meId,partnerId]);
        [meId,partnerId].forEach(pid=>{if(pairs[pid]) affected.add(String(pairs[pid]));});
        Object.entries({...pairs}).forEach(([pid,bid])=>{
          if(affected.has(pid)||affected.has(String(bid))) delete pairs[pid];
        });
        if (params.fourballMode === 'self') {
          Object.entries({...person}).forEach(([pid,rec])=>{
            const bid=getMonitorOpponentId(rec);
            if(affected.has(pid)||affected.has(String(bid))) delete person[pid];
          });
          person[meId]={opponentId:partnerId,selectedAt:now,assignedBy:'admin'};
          person[partnerId]={opponentId:meId,selectedAt:now,assignedBy:'admin'};
          slot.person=person;
        }
        pairs[meId]=partnerId; pairs[partnerId]=meId;
        slot.shared={...shared,hiddenFourballPairs:pairs,assignedAt:now,assignedMode:'admin-edit'};
      }
      all[hiddenMonitorEvent.id]=slot;
      return all;
    };
    if (typeof updateEventInputsTransaction === 'function') await updateEventInputsTransaction(eventId,buildNext);
    else {
      await saveHiddenMonitorInputs(hiddenMonitorEvent,buildNext(inputsAll)[hiddenMonitorEvent.id],'hiddenSelectionAssign');
    }
    try { broadcastEventSync(eventId,{reason:'hiddenSelectionAssign'}); } catch {}
  };

  const cancelHiddenSelection = async (me) => {
    if (!hiddenMonitorEvent || !me) return;
    if (!ensureEventWriteReady('히든 이벤트 배정 취소')) return;
    const params = normalizeHiddenEventParams(hiddenMonitorEvent.params);
    const meId = String(me.id ?? '');
    if (!meId) return;
    const now = Date.now();

    const buildCanceledSlot = (sourceSlot = {}) => {
      const slot = { ...(sourceSlot || {}) };
      const person = { ...(slot.person || {}) };

      if (params.mode === 'personal' || (params.mode === 'fourball' && params.fourballMode === 'select')) {
        delete person[meId];
        slot.person = person;
        return slot;
      }

      if (params.mode === 'fourball' && params.fourballMode === 'self') {
        const sharedPairs = normalizeHiddenFourballPairs(slot?.shared?.hiddenFourballPairs || slot?.shared?.pairs || {});
        const partnerId = getMonitorOpponentId(person[meId]) || String(sharedPairs[meId] || '');
        delete person[meId];
        if (partnerId) delete person[partnerId];
        Object.entries(person).forEach(([pid, rec]) => {
          const opponentId = getMonitorOpponentId(rec);
          if (opponentId === meId || (partnerId && opponentId === partnerId)) delete person[pid];
        });
        Object.entries({ ...sharedPairs }).forEach(([pid, pairedId]) => {
          if (pid === meId || pairedId === meId || (partnerId && (pid === partnerId || pairedId === partnerId))) {
            delete sharedPairs[pid];
          }
        });
        slot.person = person;
        slot.shared = { ...(slot.shared || {}), hiddenFourballPairs: sharedPairs, assignedAt: now, assignedMode: 'admin-edit' };
        return slot;
      }

      if (params.mode === 'fourball') {
        const pairs = normalizeHiddenFourballPairs(slot?.shared?.hiddenFourballPairs || slot?.shared?.pairs || {});
        const partnerId = String(pairs[meId] || '');
        Object.entries({ ...pairs }).forEach(([pid, pairedId]) => {
          if (pid === meId || pairedId === meId || (partnerId && (pid === partnerId || pairedId === partnerId))) {
            delete pairs[pid];
          }
        });
        slot.shared = { ...(slot.shared || {}), hiddenFourballPairs: pairs, assignedAt: now, assignedMode: 'admin-edit' };
        return slot;
      }

      return slot;
    };

    if (typeof updateEventInputsTransaction === 'function') {
      await updateEventInputsTransaction(eventId, (freshBase) => {
        const next = { ...(freshBase || {}) };
        next[hiddenMonitorEvent.id] = buildCanceledSlot(next[hiddenMonitorEvent.id] || {});
        return next;
      });
    } else {
      const all = { ...(inputsAll || {}) };
      all[hiddenMonitorEvent.id] = buildCanceledSlot(all[hiddenMonitorEvent.id] || {});
      await safeUpdateEventImmediate({ eventInputs: all, inputsUpdatedAt: now }, false, '이벤트 입력 저장');
    }
    try { broadcastEventSync(eventId, { reason: 'hiddenSelectionCancel' }); } catch {}
  };

  // 금지-페어 편집과 참가자 지목이 동시에 발생해도 위반하는 팀이 만들어지지 않도록
  // 서버 최신 이벤트 설정 및 팀 배정을 한 트랜잭션 안에서 확인 후 저장합니다.
  const saveHiddenForbiddenPairs = async (list) => {
    if (!hiddenMonitorEvent || !ensureEventWriteReady('히든 금지-페어 저장')) return false;
    const pairs=normalizeHiddenForbiddenPairs(list,participants);
    const evId=hiddenMonitorEvent.id;
    await runTransaction(db,async(tx)=>{
      const ref=doc(db,'events',eventId);
      const snap=await tx.get(ref);
      if(!snap.exists()) throw new Error('대회 문서가 존재하지 않습니다.');
      const live=snap.data() || {};
      const eventList=Array.isArray(live.events)?live.events:[];
      const def=eventList.find(e=>String(e?.id)===String(evId));
      if(!def) throw new Error('히든 이벤트가 삭제되었거나 변경되었습니다.');
      const liveParticipants=Array.isArray(live.participants)?live.participants:participants;
      const validPairs=normalizeHiddenForbiddenPairs(pairs,liveParticipants);
      const sameSide=findHiddenForbiddenSameSidePair(validPairs,liveParticipants,def.params);
      if(sameSide){
        const name=(id)=>liveParticipants.find(p=>String(p?.id ?? '')===id)?.nickname || id;
        throw new Error(`${name(sameSide.a)}님과 ${name(sameSide.b)}님은 모두 ${sameSide.side}그룹입니다. 금지-페어는 A/B 서로 다른 그룹끼리만 등록할 수 있습니다.`);
      }
      const slot=live.eventInputs?.[evId] || {};
      const assigned=computeHiddenEvent(def,liveParticipants,slot,{roomNames}).pairMap || {};
      const conflict=validPairs.find(({a,b})=>String(assigned[a] || '')===b || String(assigned[b] || '')===a);
      if(conflict){
        const name=(id)=>liveParticipants.find(p=>String(p?.id ?? '')===id)?.nickname || id;
        throw new Error(`현재 배정된 ${name(conflict.a)}님과 ${name(conflict.b)}님이 금지-페어에 포함됩니다. 먼저 해당 팀을 취소해주세요.`);
      }
      const nextEvents=eventList.map(e=>String(e?.id)===String(evId)
        ? normalizeEventForSave({...e,params:{...(e.params||{}),hiddenForbiddenPairs:validPairs}})
        : e);
      tx.update(ref,{events:nextEvents,eventsUpdatedAt:Date.now(),eventsUpdatedReason:'hidden-forbidden-pairs'});
    });
    try { broadcastEventSync(eventId,{reason:'hidden-forbidden-pairs'}); } catch {}
    return true;
  };

  const assignHiddenFourball = async () => {
    if (hiddenAssignLockRef.current || !hiddenMonitorEvent) return;
    if (!ensureEventWriteReady('히든 포볼 무작위 배정')) return;
    const params = normalizeHiddenEventParams(hiddenMonitorEvent.params);
    if (params.mode !== 'fourball') return;

    if (params.fourballMode !== 'select' && params.pairGroupMode === 'participant') {
      const groupStatus = getHiddenFourballGroupStatus(participants, params);
      if (groupStatus.unassigned.length) {
        const names = groupStatus.unassigned.slice(0, 6).map((p) => p?.nickname || p?.name || '-').join(', ');
        alert(`A/B 그룹이 지정되지 않은 참가자가 ${groupStatus.unassigned.length}명 있습니다.\n히든 이벤트 수정에서 모든 참가자를 A 또는 B그룹으로 지정해주세요.${names ? `\n미지정: ${names}${groupStatus.unassigned.length > 6 ? ' 외' : ''}` : ''}`);
        return;
      }
      if (!groupStatus.countA || groupStatus.countA !== groupStatus.countB) {
        alert(`A/B 그룹 인원을 동일하게 맞춰주세요.\n현재 A그룹 ${groupStatus.countA}명 / B그룹 ${groupStatus.countB}명입니다.`);
        return;
      }
    }

    const currentSlot = (inputsAll && typeof inputsAll === 'object') ? (inputsAll[hiddenMonitorEvent.id] || {}) : {};
    const currentSharedPairs = normalizeHiddenFourballPairs(currentSlot?.shared?.hiddenFourballPairs || currentSlot?.shared?.pairs || {});
    const currentPersonPairs = getHiddenFourballPairsFromPerson(currentSlot?.person || {});
    const currentPairs = params.fourballMode === 'self'
      ? normalizeHiddenFourballPairs({ ...currentSharedPairs, ...currentPersonPairs })
      : currentSharedPairs;
    const hasExistingPairs = Object.keys(currentPairs).length > 0;
    const confirmMessage = params.fourballMode === 'self'
      ? (hasExistingPairs
          ? '기존 배정된 팀은 유지하고, 미배정 참가자만 포볼 무작위 배정할까요?'
          : '미배정 참가자 전체를 포볼 무작위 배정할까요?')
      : (hasExistingPairs
          ? '포볼 히든팀을 무작위로 다시 배정할까요? 기존 배정은 덮어씁니다.'
          : '포볼 히든팀을 무작위로 배정할까요?');
    if (!await askHiddenActionConfirm(confirmMessage)) return;
    if (hiddenAssignLockRef.current) return;
    hiddenAssignLockRef.current = true;
    setHiddenAssignBusy(true);

    const now = Date.now();
    const assignOpId = `${now}-${Math.random().toString(36).slice(2, 10)}`;
    const assignStartedAt = Date.now();
    const buildAssignedSlot = (sourceSlot = {}, liveDef = hiddenMonitorEvent, liveParticipants = participants) => {
      const liveParams = normalizeHiddenEventParams(liveDef?.params || params);
      if (liveParams.mode !== 'fourball') throw new Error('히든 이벤트의 포볼 설정이 변경되었습니다. 화면을 새로고침해주세요.');
      if (liveParams.fourballMode !== 'select' && liveParams.pairGroupMode === 'participant') {
        const status = getHiddenFourballGroupStatus(liveParticipants, liveParams);
        if (status.unassigned.length || !status.countA || status.countA !== status.countB) {
          throw new Error('현재 서버의 A/B 그룹이 미완성이거나 인원이 같지 않습니다. 그룹 설정을 확인해주세요.');
        }
      }
      const slot = { ...(sourceSlot || {}) };
      const shared = { ...((slot.shared && typeof slot.shared === 'object') ? slot.shared : {}) };
      const sharedPairs = normalizeHiddenFourballPairs(shared.hiddenFourballPairs || shared.pairs || {});
      const personPairs = getHiddenFourballPairsFromPerson(slot.person || {});
      const basePairs = liveParams.fourballMode === 'self'
        ? normalizeHiddenFourballPairs({ ...sharedPairs, ...personPairs })
        : {};
      const avoidPairs = normalizeHiddenFourballPairs(shared.hiddenFourballLastPairs || sharedPairs || {});
      const pairs = liveParams.fourballMode === 'self'
        ? assignHiddenFourballPairs(liveParticipants, liveParams, basePairs, { avoidPairs, recentHistory: shared.hiddenFourballPickHistory || {} })
        : assignHiddenFourballPairs(liveParticipants, liveParams, {}, { avoidPairs, recentHistory: shared.hiddenFourballPickHistory || {} });

      const pickHistory = { ...((shared.hiddenFourballPickHistory && typeof shared.hiddenFourballPickHistory === 'object') ? shared.hiddenFourballPickHistory : {}) };
      Object.entries(pairs).forEach(([pid, partnerId]) => {
        const key = String(pid || '');
        const val = String(partnerId || '');
        if (!key || !val) return;
        const prev = Array.isArray(pickHistory[key]) ? pickHistory[key] : [];
        pickHistory[key] = [...prev.filter((id) => String(id || '') !== val), val].slice(-6);
      });

      if (liveParams.fourballMode === 'self') {
        const prevPerson = (slot.person && typeof slot.person === 'object') ? slot.person : {};
        const nextPerson = {};
        Object.entries(pairs).forEach(([pid, partnerId]) => {
          if (!pid || !partnerId) return;
          nextPerson[String(pid)] = {
            ...((prevPerson && prevPerson[String(pid)]) || {}),
            opponentId: String(partnerId),
            pickedAt: ((prevPerson && prevPerson[String(pid)]?.pickedAt) || now),
            autoAssigned: true,
          };
        });
        slot.person = nextPerson;
        slot.shared = { ...shared, hiddenFourballPairs: pairs, hiddenFourballLastPairs: pairs, hiddenFourballPickHistory: pickHistory, assignedAt: now, hiddenFourballAssignOpId: assignOpId, assignedMode: 'self-fill' };
      } else {
        slot.shared = { ...shared, hiddenFourballPairs: pairs, hiddenFourballLastPairs: pairs, hiddenFourballPickHistory: pickHistory, assignedAt: now, hiddenFourballAssignOpId: assignOpId, assignedMode: 'operator-random' };
      }
      return slot;
    };

    try {
      // 트랜잭션의 성공은 Firestore 커밋 완료를 의미합니다.
      // 직후에 별도 getDocFromServer()로 assignedAt을 비교하면, 다른 클라이언트의
      // 갱신과 경합하여 정상 배정도 실패로 오인하고 같은 버튼에서 재배정할 수 있습니다.
      // 따라서 실제 커밋한 결과값을 사용해 팀 구성이 있는지만 검사합니다.
      let committedSlot = null;
      // 모바일 일시적 연결 중단/트랜잭션 경합만 동일 클릭 내 한 번 재시도합니다.
      // 재시도 전 이번 작업 ID로 서버 커밋 여부를 확인하여 중복 랜덤배정을 방지합니다.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          if (typeof updateEventInputSlotTransaction === 'function') {
            committedSlot = await updateEventInputSlotTransaction(eventId, hiddenMonitorEvent.id, (freshSlot, freshEvent) => {
              const liveDef = (Array.isArray(freshEvent?.events) ? freshEvent.events : [])
                .find(item => String(item?.id || '') === String(hiddenMonitorEvent.id));
              if (!liveDef) throw new Error('히든 이벤트가 삭제되었거나 변경되었습니다.');
              const liveParticipants = Array.isArray(freshEvent?.participants) && freshEvent.participants.length
                ? freshEvent.participants : participants;
              // 랜덤/그룹 판정은 트랜잭션에서 읽은 최신 데이터로만 계산합니다.
              return buildAssignedSlot(freshSlot, liveDef, liveParticipants);
            });
          } else if (typeof updateEventInputsTransaction === 'function') {
            const committedInputs = await updateEventInputsTransaction(eventId, (freshBase, freshEvent) => {
              const liveDef = (Array.isArray(freshEvent?.events) ? freshEvent.events : [])
                .find(item => String(item?.id || '') === String(hiddenMonitorEvent.id));
              if (!liveDef) throw new Error('히든 이벤트가 삭제되었거나 변경되었습니다.');
              const liveParticipants = Array.isArray(freshEvent?.participants) && freshEvent.participants.length
                ? freshEvent.participants : participants;
              const next = { ...(freshBase || {}) };
              next[hiddenMonitorEvent.id] = buildAssignedSlot(next[hiddenMonitorEvent.id] || {}, liveDef, liveParticipants);
              return next;
            });
            committedSlot = committedInputs?.[hiddenMonitorEvent.id] || null;
          } else {
            const all = { ...(inputsAll || {}) };
            all[hiddenMonitorEvent.id] = buildAssignedSlot(all[hiddenMonitorEvent.id] || {});
            const success = await safeUpdateEventImmediate({ eventInputs: all, inputsUpdatedAt: now }, false, '이벤트 입력 저장');
            if (!success) throw new Error('이벤트 입력 저장 경로를 사용할 수 없습니다.');
            committedSlot = all[hiddenMonitorEvent.id];
          }
          break;
        } catch (writeError) {
          const code = String(writeError?.code || '').toLowerCase();
          const message = String(writeError?.message || '').toLowerCase();
          const retryable = ['aborted', 'unavailable', 'deadline-exceeded', 'resource-exhausted'].some(x => code.includes(x))
            || (code.includes('failed-precondition') && /offline|network|transaction|retry/.test(message));
          try { diagPush('timeline', {
            type: 'adminEventManager.hiddenAssign:writeError', eventId, evId: hiddenMonitorEvent.id,
            assignOpId, attempt: attempt + 1, code, message: message.slice(0, 240),
          }); } catch {}
          if (!retryable) throw writeError;
          // 트랜잭션 결과 응답만 유실되었을 수 있으므로 같은 배정을 다시 쓰기 전 확인합니다.
          try {
            const snap = await getDocFromServer(doc(db, 'events', eventId));
            const savedSlot = snap.data()?.eventInputs?.[hiddenMonitorEvent.id];
            if (savedSlot?.shared?.hiddenFourballAssignOpId === assignOpId) {
              committedSlot = savedSlot;
              break;
            }
          } catch (checkError) {
            // 서버 확인 실패 상태에서 무조건 재배정하지 않습니다.
            throw new Error(`배정 저장 결과를 서버에서 확인할 수 없습니다. 네트워크를 확인해주세요. (${checkError?.code || checkError?.message || '확인 실패'})`);
          }
          if (attempt >= 1) throw writeError;
          try { diagPush('timeline', { type: 'adminEventManager.hiddenAssign:retry', eventId: eventId || '', evId: hiddenMonitorEvent.id, code }); } catch {}
        }
      }
      const committedPairs = normalizeHiddenFourballPairs(committedSlot?.shared?.hiddenFourballPairs || {});
      if (!committedSlot || Object.keys(committedPairs).length === 0) {
        throw new Error('포볼팀 배정 결과가 비어 있습니다. 참가자와 A/B 그룹 설정을 확인해 주세요.');
      }
      try {
        diagPush('timeline', {
          type: 'adminEventManager.hiddenAssign:committed',
          eventId: eventId || '', evId: hiddenMonitorEvent.id,
          pairCount: Object.keys(committedPairs).length / 2, assignOpId, tookMs: Date.now() - assignStartedAt,
        });
      } catch {}
    alert(params.fourballMode === 'self'
      ? '포볼 무작위 배정이 완료되었습니다. 기존 배정팀은 유지하고 미배정 참가자만 추가 배정했습니다.'
      : '포볼 히든팀 배정이 완료되었습니다. 공개 전까지 참가자에게는 팀원이 보이지 않습니다.');
    } catch (e) {
      console.warn('[HiddenEvent] assignment failed:',e);
      try { diagPush('timeline', { type: 'adminEventManager.hiddenAssign:error', eventId, evId: hiddenMonitorEvent?.id || '', assignOpId, tookMs: Date.now() - assignStartedAt, code: String(e?.code || ''), message: String(e?.message || e || '').slice(0, 240) }); } catch {}
      alert(String(e?.message || '').startsWith('hidden-forbidden')
        ? '히든 금지-페어 조건을 만족하는 전체 팀 조합이 없습니다. 기존 팀이나 금지-페어를 확인해 주세요.'
        : `포볼 배정에 실패했습니다: ${e?.message || e}`);
    } finally {
      hiddenAssignLockRef.current = false;
      setHiddenAssignBusy(false);
    }
  };
  /* ── 관리자 빠른 입력 ─────────────────────────────────── */
  const [quickId, setQuickId] = useState(null);
  const [quickTarget, setQuickTarget] = useState('person'); // person|room|team
  const [quickKey, setQuickKey] = useState('');
  const [quickValues, setQuickValues] = useState(['']);
  // ★ patch: 보너스 선택값(누적일 때 각 칸용)
  const [quickBonus, setQuickBonus] = useState(['']);

  /* ★ patch: 빠른입력 선택 대상 변경/실시간 데이터 반영하여 값/보너스 프리필 */
  useEffect(()=>{
    if (!quickId || !quickKey) return;
    const ev = eventsOfSelected.find(e=>e.id===quickId);
    if (!ev) return;
    const N = ev.inputMode === 'hole' ? 18 : Math.max(2, Math.min(Number(ev.attempts || 4), 20));
    const slotAll = getInputsSlot(ev.id);
    if (quickTarget === 'person') {
      const rec = (slotAll.person || {})[quickKey];
      if (ev.inputMode === 'accumulate' || ev.inputMode === 'hole') {
        const vals = Array.from({length:N}, (_,i)=> (rec && rec.values ? (rec.values[i] ?? '') : ''));
        const bons = Array.from({length:N}, (_,i)=> (rec && rec.bonus ? (rec.bonus[i] ?? '') : ''));
        setQuickValues(vals.map(v => (v===null? '' : String(v))));
        setQuickBonus(bons.map(v => (v==null? '' : String(v))));
      } else {
        const v = (rec==null ? '' : String(rec));
        setQuickValues([v==='null'?'':v]);
        setQuickBonus(['']);
      }
    } else if (quickTarget === 'room') {
      const v = ((slotAll.room || {})[Number(quickKey)] ?? '');
      setQuickValues([v===null?'':String(v)]);
      setQuickBonus(['']);
    } else {
      const v = ((slotAll.team || {})[String(quickKey)] ?? '');
      setQuickValues([v===null?'':String(v)]);
      setQuickBonus(['']);
    }
  }, [quickId, quickKey, quickTarget, eventData]);

  const buildTeamKeys = (ev) => {
    const keys = [];
    for (let r=1; r<=roomCount; r+=1) {
      keys.push({ key:`${r}-A`, label:`${roomNames[r-1]} A팀` });
      keys.push({ key:`${r}-B`, label:`${roomNames[r-1]} B팀` });
    }
    return keys;
  };

  const openQuick = (ev) => {
    setQuickId(ev.id);
    setQuickTarget('person');
    setQuickKey('');
    const N = ev.inputMode === 'hole' ? 18 : Math.max(2, Math.min(Number(ev.attempts || 4), 20));
    setQuickValues(Array.from({length: N}, () => ''));
    setQuickBonus(Array.from({length: N}, () => ''));
    setOpenMenuId(null); setMenuUpId(null);
    setEditAttemptsText(String(Number(ev.attempts||4)));
  };
  const applyQuick = async (ev) => {
    if (!ev) return;
    if (!ensureEventWriteReady('관리자 빠른 입력')) return;
    if (!quickKey) { alert('대상을 선택하세요.'); return; }
    try { diagPush('timeline', { type: 'adminEventManager.applyQuick:start', eventId: eventId || '', evId: String(ev?.id || ''), target: String(quickTarget || ''), key: String(quickKey || '') }); } catch {}
    const all = { ...(inputsAll || {}) };
    const slot = { ...(all[ev.id] || {}) };

    if (quickTarget === 'person') {
      const person = { ...(slot.person || {}) };
      const N = ev.inputMode === 'hole' ? 18 : Math.max(2, Math.min(Number(ev.attempts || 4), 20));
      if (ev.inputMode === 'accumulate' || ev.inputMode === 'hole') {
        const obj = { values: Array.from({length:N}, (_,i)=> {
          const v = quickValues[i];
          return (v===''||v==null) ? '' : Number(v);
        }) };
        if (ev.template === 'range-convert-bonus' || (ev.template === 'raw-number' && Array.isArray(ev.params?.bonus) && ev.params.bonus.length)) {
          obj.bonus = Array.from({length:N}, (_,i)=> quickBonus[i] ?? '');
        }
        person[quickKey] = obj;
      } else {
        const input = (quickValues[0]===''||quickValues[0]==null) ? '' : Number(quickValues[0]);
        const hasBonus = (ev.template === 'range-convert-bonus' || ev.template === 'raw-number') &&
          Array.isArray(ev.params?.bonus) && ev.params.bonus.length > 0 && !!quickBonus[0];
        person[quickKey] = hasBonus ? { values: [input], bonus: [quickBonus[0]] } : input;
      }
      slot.person = person;
    } else if (quickTarget === 'room') {
      const room = { ...(slot.room || {}) };
      room[Number(quickKey)] = Number(quickValues[0] || 0);
      slot.room = room;
    } else { // team
      const team = { ...(slot.team || {}) };
      team[String(quickKey)] = Number(quickValues[0] || 0);
      slot.team = team;
    }

    all[ev.id] = slot;
    // ★★★ 핵심 보완: 서버 최신 eventInputs 기준으로 병합 저장하여 동시 입력 덮어쓰기를 방지
    if (typeof updateEventInputsTransaction === 'function') {
      await updateEventInputsTransaction(eventId, (freshBase) => ({ ...(freshBase || {}), [ev.id]: slot }));
    } else {
      await safeUpdateEventImmediate({ eventInputs: all, inputsUpdatedAt: Date.now() }, false, '이벤트 입력 저장');
    }
    try { broadcastEventSync(eventId, { reason: 'applyQuick' }); } catch {}
    // ✅ [4/5] 루트 eventInputs는 updateEventInputsTransaction 한 경로로만 저장합니다.
    // 같은 slot을 트랜잭션 저장 후 updateDoc으로 다시 쓰면 동시 입력 상황에서 저장 순서가 꼬일 수 있습니다.
    try {
      diagMerge('adminEventManager', { lastApplyQuickAt: Date.now(), eventId: eventId || '', evId: String(ev?.id || ''), target: String(quickTarget || ''), key: String(quickKey || '') });
      diagPush('timeline', { type: 'adminEventManager.applyQuick:success', eventId: eventId || '', evId: String(ev?.id || ''), target: String(quickTarget || ''), key: String(quickKey || '') });
    } catch {}
    setQuickId(null);
  };

  return (
    <div className={css.page} style={{ minHeight: '100dvh' }}>
      {/* ✅ iPhone 확인창: 동기 window.confirm 대신 React 버튼을 사용 (히든 배정/입력초기화만) */}
      {!!hiddenConfirmText && (
        <div role="presentation" style={{position:'fixed',inset:0,zIndex:2147483000,background:'rgba(15,23,42,0.52)',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}
             onClick={() => closeHiddenActionConfirm(false)}>
          <div role="dialog" aria-modal="true" aria-label="이벤트 작업 확인"
               onClick={(e)=>e.stopPropagation()}
               style={{background:'#fff',border:'1px solid #dbe3ef',borderRadius:16,width:'100%',maxWidth:350,padding:18,boxShadow:'0 14px 36px rgba(0,0,0,.18)'}}>
            <div style={{fontSize:15,fontWeight:800,color:'#16345e',marginBottom:12}}>작업 확인</div>
            <div style={{whiteSpace:'pre-wrap',fontSize:14,lineHeight:1.55,marginBottom:18,color:'#25324a'}}>{hiddenConfirmText}</div>
            <div style={{display:'flex',gap:8}}>
              <button type="button" onClick={()=>closeHiddenActionConfirm(false)}
                      style={{flex:1,minHeight:42,border:'1px solid #d4dceb',background:'#fff',borderRadius:10,color:'#334155',fontWeight:700}}>취소</button>
              <button type="button" onClick={()=>closeHiddenActionConfirm(true)}
                      style={{flex:1,minHeight:42,border:'1px solid #2563eb',background:'#2563eb',borderRadius:10,color:'#fff',fontWeight:700}}>확인</button>
            </div>
          </div>
        </div>
      )}
      <div className={css.scrollArea} style={{ WebkitOverflowScrolling: 'touch', overflowY: 'auto', touchAction: 'pan-y' }}>
        <div className={css.grid}>

          {/* 대회 선택/연동 */}
          <section className={css.card}>
            <h4 className={css.cardTitle}>대회 선택/연동</h4>
            <div className={`${css.row} ${css.rowJustify}`}>
              <select className={`${css.select} ${css.selectGrow}`} value={selectedEvId} onChange={e => setSelectedEvId(e.target.value)}>
                <option value="">대회 선택</option>
                {allEvents.map(ev => <option key={ev.id} value={ev.id}>{ev.title || ev.id}</option>)}
              </select>
              <button className={css.btn} onClick={onLinkTournament}>연동</button>
            </div>
            <p className={css.muted}>현재 연동: <b>{eventData?.title || eventId || '-'}</b></p>
          </section>

          {/* 새 이벤트 만들기 */}
          <section className={css.card}>
            <h4 className={css.cardTitle}>새 이벤트 만들기</h4>
            <div className={css.form}>
              <label className={css.label}>템플릿
                <select className={css.select} value={form.template} onChange={e => onTemplateChange(e.target.value)}>
                  {TEMPLATE_REGISTRY.map(t => <option key={t.type} value={t.type}>{t.label}</option>)}
                </select>
              </label>
              {form.template !== 'hole-rank-force' && form.template !== 'pick-lineup' && form.template !== 'bingo' && form.template !== 'group-room-hole-battle' && !!getTemplateHelp(form.template) && (
                <p className={css.help}>{getTemplateHelp(form.template)}</p>
              )}


{form.template === 'group-battle' && (
  <GroupBattleEditor
    variant="create"
    participants={participants}
    value={{
      mode: gbMode,
      metric: gbMetric,
      groups: gbGroups,
      memberIds: gbMemberIds,
    }}
    onChange={(next) => {
      if (!next) return;
      if (typeof next.mode === 'string') setGbMode(next.mode);
      if (typeof next.metric === 'string') setGbMetric(next.metric);
      if (Array.isArray(next.groups)) setGbGroups(next.groups);
      if (Array.isArray(next.memberIds)) setGbMemberIds(next.memberIds);
    }}
  />
)}

{form.template === 'hole-rank-force' && (
  <HoleRankForceEditor
    variant="create"
    value={params}
    onChange={(next) => setParams(next)}
  />
)}

{form.template === 'bingo' && (
  <BingoEditor
    variant="create"
    value={params}
    onChange={(next) => setParams(next)}
  />
)}

{form.template === 'group-room-hole-battle' && (
  <GroupRoomHoleBattleEditor
    participants={participants}
    roomNames={roomNames}
    roomCount={roomCount}
    value={params}
    onChange={(next) => setParams(next)}
  />
)}

{form.template === 'pick-lineup' && (
  <PickLineupEditor
    participants={participants}
    value={params}
    onChange={(next) => setParams(next)}
  />
)}

{form.template === 'rank-score-game' && (
  <RankScoreGameEditor
    participants={participants}
    value={params}
    onChange={(next) => setParams(next)}
  />
)}

{form.template === 'hidden-event' && (
  <HiddenEventEditor
    value={params}
    participants={participants}
    onChange={(next) => setParams(next)}
  />
)}
              {uiCreate.factor && (
                <div className={css.row}>
                  <label className={css.labelGrow}>계수(factor)
                    <input className={css.input} type="number" step="0.1" value={params.factor ?? 1}
                      onChange={e => onFactorChange(e.target.value)} />
                  </label>
                </div>
              )}

              {uiCreate.rangeTable && (
                <div className={css.rangeBox}>
                  <div className={css.rangeHead}>
                    <span>범위 편집기</span>
                    <button type="button" className={css.btn} onClick={addRangeRow}>+ 구간 추가</button>
                  </div>
                  <div className={css.rangeTable}>
                    <div className={css.rangeRowHead}>
                      <span>최소값</span><span>최대값</span><span>점수</span><span></span>
                    </div>
                    {(params.table || []).map((row, idx) => (
                      <div key={idx} className={css.rangeRow}>
                        <input className={`${css.input} ${css.center}`} type="number" step="0.01" placeholder="예: 0"
                          value={row.min ?? ''} onChange={e => onRangeChange(idx, 'min', e.target.value)} />
                        <input className={`${css.input} ${css.center}`} type="number" step="0.01" placeholder="예: 0.5"
                          value={row.max ?? ''} onChange={e => onRangeChange(idx, 'max', e.target.value)} />
                        <input className={`${css.input} ${css.center}`} type="number" step="1" placeholder="예: 3"
                          value={row.score ?? ''} onFocus={() => { if (String(row.score ?? '') === '0') onRangeChange(idx, 'score', ''); }} onChange={e => onRangeChange(idx, 'score', e.target.value)} />
                        <button className={css.btnDanger} type="button" onClick={() => removeRangeRow(idx)}>삭제</button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {uiCreate.bonusTable && (
                <div className={css.rangeBox} style={{ marginTop: 8 }}>
                  <div className={css.rangeHead}>
                    <span>보너스 항목</span>
                    <button type="button" className={css.btn} onClick={addBonusRow}>+ 항목 추가</button>
                  </div>
                  <div className={css.rangeTable}>
                    <div className={css.rangeRowHead}>
                      <span>라벨</span><span>점수</span><span></span><span></span>
                    </div>
                    {(params.bonus || []).map((row, idx) => (
                      <div key={idx} className={css.rangeRow} style={{ gridTemplateColumns:'1fr 1fr 60px 0' }}>
                        <input className={css.input} placeholder="예: 파" value={row.label ?? ''} onChange={e => onBonusChange(idx, 'label', e.target.value)} />
                        <input className={`${css.input} ${css.center}`} type="text" inputMode="decimal" placeholder="예: 1" value={row.score ?? ''} onFocus={() => { if (String(row.score ?? '') === '0') onBonusChange(idx, 'score', ''); }} onChange={e => onBonusChange(idx, 'score', e.target.value)}
                          onTouchStart={() => startBonusMinus(`create:${idx}`, row.score, (v) => onBonusChange(idx, 'score', v))}
                          onTouchEnd={() => cancelBonusMinus(`create:${idx}`)} onTouchCancel={() => cancelBonusMinus(`create:${idx}`)}
                          onContextMenu={(e) => { e.preventDefault(); onBonusChange(idx, 'score', String(row.score ?? '').startsWith('-') ? String(row.score) : `-${String(row.score ?? '')}`); }} />
                        <button className={css.btnDanger} type="button" onClick={() => removeBonusRow(idx)}>삭제</button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <label className={css.label}>제목
                <input className={css.input} value={form.title} onChange={e => setForm(s => ({ ...s, title: e.target.value }))} />
              </label>



              {uiCreate.inputMode && (
                <>
              <div className={css.row}>
                <label className={css.labelGrow}>입력방식
                  <select className={css.select} value={form.inputMode} onChange={e => setForm(s => ({ ...s, inputMode: e.target.value }))}>
                    <option value="refresh">갱신(1칸)</option>
                    <option value="accumulate">누적(여러 칸)</option>
                    <option value="hole">홀</option>
                  </select>
                </label>
                {form.inputMode === 'accumulate' && (
                  <label className={css.labelGrow}>칸 수
                    {/* ★ 2~20까지 허용(5~N 가능) */}
                    <input className={css.input} type="text" inputMode="numeric" pattern="[0-9]*" value={attemptsText}
                      onChange={e => setAttemptsText(e.target.value)}
                      onBlur={()=>{ const n = parseInt(attemptsText,10); const safe = Number.isFinite(n) ? Math.max(2, Math.min(20, n)) : (form.attempts||4); setForm(s=>({ ...s, attempts: safe })); setAttemptsText(String(safe)); }}
                      placeholder={String(form.attempts||4)} />
                  </label>
                )}
              </div>

              {form.template === 'raw-number' && form.inputMode === 'accumulate' && (
                <AccumulateColumnTitleEditor attempts={form.attempts} params={params} onChange={setParams} />
              )}

              {uiCreate.inputMode && form.inputMode === 'hole' && (
                <HoleInputSelector holes={params.selectedHoles} onChange={holes => setParams({...params, selectedHoles:holes})} />
              )}

              {uiCreate.paramsJson && (
              <div className={css.collapse}>
                <button type="button" className={css.collapseBtn} onClick={() => setParamOpen(o => !o)}>
                  파라미터(JSON) {paramOpen ? '접기' : '열기'}
                </button>
                {paramOpen && (
                  <label className={css.label} style={{ marginTop: 8 }}>
                    <textarea className={css.textarea} rows={8}
                      value={form.paramsJson} onChange={e => setForm(s => ({ ...s, paramsJson: e.target.value }))} />
                  </label>
                )}
              </div>
              )}

                </>
              )}

              <button className={css.btnPrimary} onClick={addEvent}>이벤트 생성</button>
            </div>
          </section>

          {/* 이벤트 불러오기 */}
          <section className={css.card}>
            <h4 className={css.cardTitle}>이벤트 불러오기</h4>
            <div className={css.form}>
              <label className={css.label}>대회 선택(원본)
                <select className={css.select} value={importFromId}
                  onChange={e => { setImportFromId(e.target.value); loadImportList(e.target.value); }}>
                  <option value="">대회 선택</option>
                  {allEvents.filter(ev => ev.id !== eventId).map(ev => <option key={ev.id} value={ev.id}>{ev.title || ev.id}</option>)}
                </select>
              </label>

              {!!importFromId && (
                <div className={css.importList}>
                  {(importList || []).map((ev, idx) => (
                    <label key={idx} className={css.importItem}>
                      <input type="checkbox" checked={!!ev._checked} onChange={() => toggleImportCheck(idx)} />
                      <span className={css.importInfo}>
                        <span className={css.importTitle}>{ev.title}</span>
                        <span className={css.importMeta}>· {formatMeta(ev)}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}

              <div className={css.row}>
                <button className={css.btn} onClick={() => loadImportList(importFromId)}>새로고침</button>
                <button className={css.btnPrimary} onClick={doImport}>선택 이벤트 가져오기</button>
              </div>
            </div>
          </section>

          {/* 이벤트 목록 */}
          <section className={css.card}>
            <h4 className={css.cardTitle}>이벤트 목록</h4>

            {!eventsOfSelected.length && <div className={css.empty}>등록된 이벤트가 없습니다.</div>}

            {orderedEvents.map((ev) => (
              <div
                key={ev.id}
                data-event-id={ev.id}
                className={css.listItem}
                ref={(el) => {
                  if (el) listItemRefs.current[ev.id] = el;
                  else delete listItemRefs.current[ev.id];
                }}
                style={dragEventId === ev.id ? { opacity: 0.99, borderColor: '#8bb6ff', background: '#f8fbff', transform: dragLiftOn ? `translateY(${dragTranslateY}px) scale(1.012)` : 'none', boxShadow: dragLiftOn ? '0 16px 34px rgba(37,99,235,.18)' : undefined, zIndex: dragLiftOn ? 40 : undefined, position: dragLiftOn ? 'relative' : undefined, transition: dragLiftOn ? 'none' : undefined, willChange: dragLiftOn ? 'transform' : undefined } : undefined}
              >
                <div className={css.listHead}>
                  <div className={css.listTitle}><b>{ev.title}</b></div>
                  <div className={css.headRight}>
                    <span className={ev.enabled ? css.badgeOn : css.badgeOff}>{ev.enabled ? '사용' : '숨김'}</span>
                    <div className={css.moreWrap} ref={menuRef}>
                      <button
                        className={`${css.moreBtn} ${dragEventId === ev.id ? css.moreBtnDragging : ''}`}
                        onTouchStart={(e) => onMoreTouchStart(ev, e)}
                        onMouseDown={(e) => onMoreMouseDown(ev, e)}
                        onContextMenu={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (suppressMenuClickRef.current) {
                            suppressMenuClickRef.current = false;
                            return;
                          }
                          if (dragEventIdRef.current) {
                            clearReorderSession();
                          }
                          openMenuFromButton(ev, e.currentTarget);
                        }}
                        title="길게 눌러 순서 이동"
                      >
                        ⋮
                      </button>
                      {openMenuId === ev.id && (
                        <div className={`${css.menu} ${menuUpId===ev.id ? css.menuUp : ''}`} onClick={(e) => e.stopPropagation()}>
                          <button onClick={() => toggleEnable(ev)}>{ev.enabled ? '숨기기' : '사용'}</button>
                          <button onClick={() => openEdit(ev)}>수정</button>
                          {ev?.template === 'group-battle' || ev?.template === 'pick-lineup' ? (
                            <>
                              <button onClick={() => openHandicapEditor(ev)}>G핸디 수정</button>
                              {ev?.template === 'pick-lineup' && (
                                <button
                                  onClick={() => {
                                    setMonitorId(ev.id);
                                    setOpenMenuId(null);
                                    setMenuUpId(null);
                                  }}
                                >
                                  선택 현황/마감
                                </button>
                              )}
                              {ev?.template === 'pick-lineup' && templateUi(ev?.template).supportsEventInputs !== false && (
                                <button disabled={clearingInputsId === String(ev?.id || '')} onClick={() => clearInputs(ev)}>{clearingInputsId === String(ev?.id || '') ? '초기화 중...' : '입력 초기화'}</button>
                              )}
                            </>
                          ) : (
                            <>
                              {ev?.template === 'bingo' && (
                                <>
                                  <button
                                    onClick={() => {
                                      setBingoMonitorId(ev.id);
                                      setBingoMonitorMode('status');
                                      setOpenMenuId(null);
                                      setMenuUpId(null);
                                    }}
                                  >
                                    입력 현황/마감
                                  </button>
                                  <button
                                    onClick={() => {
                                      setBingoMonitorId(ev.id);
                                      setBingoMonitorMode('special');
                                      setOpenMenuId(null);
                                      setMenuUpId(null);
                                    }}
                                  >
                                    Special/Big 현황
                                  </button>
                                </>
                              )}
                              {ev?.template === 'group-room-hole-battle' && (
                                <button
                                  onClick={() => {
                                    setGroupRoomHoleMonitorId(ev.id);
                                    setOpenMenuId(null);
                                    setMenuUpId(null);
                                  }}
                                >
                                  입력 현황/마감
                                </button>
                              )}
                              {ev?.template === 'rank-score-game' && (
                                <>
                                  <button onClick={() => openHandicapEditor(ev)}>G핸디 수정</button>
                                  <button
                                    onClick={() => {
                                      setRankScoreMonitorId(ev.id);
                                      setOpenMenuId(null);
                                      setMenuUpId(null);
                                    }}
                                  >
                                    히든/배정/취소
                                  </button>
                                </>
                              )}
                              {ev?.template === 'hidden-event' && (
                                <>
                                  <button onClick={() => openHandicapEditor(ev)}>G핸디 수정</button>
                                  <button
                                    onClick={() => {
                                      setHiddenMonitorId(ev.id);
                                      setOpenMenuId(null);
                                      setMenuUpId(null);
                                    }}
                                  >
                                    히든/배정/마감
                                  </button>
                                </>
                              )}
                              {templateUi(ev?.template).supportsQuickInput !== false && (
                                <button onClick={() => openQuick(ev)}>빠른 입력(관리자)</button>
                              )}
                              {templateUi(ev?.template).supportsEventInputs !== false && (
                                <button disabled={clearingInputsId === String(ev?.id || '')} onClick={() => clearInputs(ev)}>{clearingInputsId === String(ev?.id || '') ? '초기화 중...' : '입력 초기화'}</button>
                              )}
                            </>
                          )}
                          <button className={css.btnDanger} onClick={() => removeEvent(ev)}>삭제</button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className={css.listMetaLine}>
                  <span className={css.meta}>{formatMeta(ev)}</span>
                </div>

                {/* 빠른 입력(관리자) – 최소 UI, 카드 바로 아래 */}
                {quickId === ev.id && (
                  <div className={css.quickEdit}>
                    <div className={css.quickRow}>
                      <select className={`${css.select} ${css.quickGrow}`} value={quickTarget}
                        onChange={(e)=>{ setQuickTarget(e.target.value); setQuickKey(''); }}>
                        <option value="person">개인</option>
                        <option value="room">방</option>
                        <option value="team">팀</option>
                <option value="group">그룹</option>
                <option value="jo">조</option>
                      </select>

                      {quickTarget === 'person' && (
                        <select className={`${css.select} ${css.quickGrow}`} value={quickKey} onChange={(e)=>setQuickKey(e.target.value)}>
                          <option value="">개인 선택</option>
                          {participants.map(p => <option key={p.id} value={p.id}>{p.nickname} ({p.room ? roomNames[p.room-1] : '-'})</option>)}
                        </select>
                      )}

                      {quickTarget === 'room' && (
                        <select className={`${css.select} ${css.quickGrow}`} value={quickKey} onChange={(e)=>setQuickKey(e.target.value)}>
                          <option value="">방 선택</option>
                          {roomNames.map((nm, i) => <option key={i+1} value={i+1}>{nm}</option>)}
                        </select>
                      )}

                      {quickTarget === 'team' && (
                        <select className={`${css.select} ${css.quickGrow}`} value={quickKey} onChange={(e)=>setQuickKey(e.target.value)}>
                          <option value="">팀 선택</option>
                          {buildTeamKeys(ev).map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                        </select>
                      )}
                    </div>

                    <div className={css.quickRow}>
                      {(ev.inputMode === 'accumulate' || ev.inputMode === 'hole')
                        ? quickValues.map((v, i) => (ev.inputMode === 'hole' && !normalizedInputHoles(ev.params?.selectedHoles).includes(i+1) ? null : (
                            <div key={i} style={{display:'grid', gridTemplateColumns: ((ev.template==='range-convert-bonus' || (ev.template==='raw-number' && ev.params?.bonus?.length)) ? '1fr 1fr' : '1fr'), gap:6, width:'100%'}}>
                              <input className={`${css.input} ${css.inputSmall}`} type="number" value={v}
                                onChange={(e)=>setQuickValues(arr=>{ const n=[...arr]; n[i]=e.target.value; return n; })} placeholder={ev.inputMode === 'hole' ? `${i+1}홀` : getAttemptColumnTitle(ev, i)} />
                              {(ev.template==='range-convert-bonus' || (ev.template==='raw-number' && ev.params?.bonus?.length)) && (
                                <select className={`${css.select} ${css.inputSmall}`} value={quickBonus[i]||''}
                                  onChange={(e)=>setQuickBonus(arr=>{ const n=[...arr]; n[i]=e.target.value; return n; })}>
                                  <option value="">보너스</option>
                                  {(Array.isArray(ev?.params?.bonus) ? ev.params.bonus : (Array.isArray(ev?.params?.bonusOptions) ? ev.params.bonusOptions : [])).map((b,bi)=> (<option key={bi} value={b.label ?? b}>{(b.label ?? b)}{(b.score!=null? ` (+${b.score})` : '')}</option>))}
                                </select>
                              )}
                            </div>
                          )))
                        : <>
                            <input className={`${css.input} ${css.quickGrow}`} type="number" value={quickValues[0]}
                              onChange={(e)=>setQuickValues([e.target.value])} placeholder="입력값" />
                            {(ev.template==='range-convert-bonus' || (ev.template==='raw-number' && ev.params?.bonus?.length)) && (
                              <select className={`${css.select} ${css.inputSmall}`} value={quickBonus[0] || ''}
                                onChange={(e)=>setQuickBonus([e.target.value])}>
                                <option value="">보너스</option>
                                {(Array.isArray(ev?.params?.bonus) ? ev.params.bonus : []).map((b, bi) => (
                                  <option key={bi} value={b.label ?? b}>{b.label ?? b}{b.score != null ? ` (+${b.score})` : ''}</option>
                                ))}
                              </select>
                            )}
                          </>
                      }
                    </div>

                    <div className={css.quickRow} style={{ justifyContent:'flex-end' }}>
                      <button className={css.btn} onClick={()=>setQuickId(null)}>닫기</button>
                      <button className={css.btnPrimary} onClick={()=>applyQuick(ev)}>저장</button>
                    </div>
                  </div>
                )}

                {/* 인라인 수정 폼(기존) */}
                {editId === ev.id && editForm && (
                  <div className={css.card} style={{ marginTop: 8 }}>
                    <div className={css.form}>
                      <label className={css.label}>템플릿
                        <select className={css.select} value={editForm.template}
                          onChange={e => setEditForm(s => ({ ...s, template: e.target.value }))}>
                          {TEMPLATE_REGISTRY.map(t => <option key={t.type} value={t.type}>{t.label}</option>)}
                        </select>
                      </label>


{editForm.template === 'group-battle' && (
  <GroupBattleEditor
    variant="edit"
    participants={participants}
    value={{
      mode: editGbMode,
      metric: editGbMetric,
      groups: editGbGroups,
      memberIds: editGbMemberIds,
    }}
    onChange={(next) => {
      if (!next) return;
      if (typeof next.mode === 'string') setEditGbMode(next.mode);
      if (typeof next.metric === 'string') setEditGbMetric(next.metric);
      if (Array.isArray(next.groups)) setEditGbGroups(next.groups);
      if (Array.isArray(next.memberIds)) setEditGbMemberIds(next.memberIds);
    }}
  />
)}

{editForm.template === 'hole-rank-force' && (
  <HoleRankForceEditor
    variant="edit"
    value={editParams}
    onChange={(next) => setEditParams(next)}
  />
)}

{editForm.template === 'bingo' && (
  <BingoEditor
    variant="edit"
    value={editParams}
    onChange={(next) => setEditParams(next)}
  />
)}

{editForm.template === 'group-room-hole-battle' && (
  <GroupRoomHoleBattleEditor
    participants={participants}
    roomNames={roomNames}
    roomCount={roomCount}
    value={editParams}
    onChange={(next) => setEditParams(next)}
  />
)}

{editForm.template === 'pick-lineup' && (
  <PickLineupEditor
    participants={participants}
    value={editParams}
    onChange={(next) => setEditParams(next)}
  />
)}

{editForm.template === 'rank-score-game' && (
  <RankScoreGameEditor
    participants={participants}
    value={editParams}
    onChange={(next) => setEditParams(next)}
  />
)}

{editForm.template === 'hidden-event' && (
  <HiddenEventEditor
    value={editParams}
    participants={participants}
    onChange={(next) => setEditParams(next)}
  />
)}
                      {uiEdit.factor && (
                        <div className={css.row}>
                          <label className={css.labelGrow}>계수(factor)
                            <input className={css.input} type="number" step="0.1"
                              value={editParams.factor ?? 1}
                              onChange={e => onEditFactorChange(e.target.value)} />
                          </label>
                        </div>
                      )}
                      {uiEdit.rangeTable && (
                        <div className={css.rangeBox}>
                          <div className={css.rangeHead}>
                            <span>범위 편집기</span>
                            <button type="button" className={css.btn} onClick={addEditRangeRow}>+ 구간 추가</button>
                          </div>
                          <div className={css.rangeTable}>
                            <div className={css.rangeRowHead}>
                              <span>최소값</span><span>최대값</span><span>점수</span><span></span>
                            </div>
                            {(editParams.table || []).map((row, idx) => (
                              <div key={idx} className={css.rangeRow}>
                                <input className={`${css.input} ${css.center}`} type="number" step="0.01" value={row.min ?? ''} onChange={e => onEditRangeChange(idx, 'min', e.target.value)} />
                                <input className={`${css.input} ${css.center}`} type="number" step="0.01" value={row.max ?? ''} onChange={e => onEditRangeChange(idx, 'max', e.target.value)} />
                                <input className={`${css.input} ${css.center}`} type="text" inputMode="decimal" value={row.score ?? ''} onFocus={() => { if (String(row.score ?? '') === '0') onEditRangeChange(idx, 'score', ''); }} onChange={e => onEditRangeChange(idx, 'score', e.target.value)} />
                                <button className={css.btnDanger} type="button" onClick={() => removeEditRangeRow(idx)}>삭제</button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {uiEdit.bonusTable && (
                        <div className={css.rangeBox} style={{ marginTop: 8 }}>
                          <div className={css.rangeHead}>
                            <span>보너스 항목</span>
                            <button type="button" className={css.btn} onClick={addEditBonusRow}>+ 항목 추가</button>
                          </div>
                          <div className={css.rangeTable}>
                            <div className={css.rangeRowHead}>
                              <span>라벨</span><span>점수</span><span></span><span></span>
                            </div>
                            {(editParams.bonus || []).map((row, idx) => (
                              <div key={idx} className={css.rangeRow} style={{ gridTemplateColumns:'1fr 1fr 60px 0' }}>
                                <input className={css.input} value={row.label ?? ''} onChange={e => onEditBonusChange(idx, 'label', e.target.value)} />
                                <input className={`${css.input} ${css.center}`} type="text" inputMode="decimal" value={row.score ?? ''} onFocus={() => { if (String(row.score ?? '') === '0') onEditBonusChange(idx, 'score', ''); }} onChange={e => onEditBonusChange(idx, 'score', e.target.value)}
                                  onTouchStart={() => startBonusMinus(`edit:${idx}`, row.score, (v) => onEditBonusChange(idx, 'score', v))}
                                  onTouchEnd={() => cancelBonusMinus(`edit:${idx}`)} onTouchCancel={() => cancelBonusMinus(`edit:${idx}`)}
                                  onContextMenu={(e) => { e.preventDefault(); onEditBonusChange(idx, 'score', String(row.score ?? '').startsWith('-') ? String(row.score) : `-${String(row.score ?? '')}`); }} />
                                <button className={css.btnDanger} type="button" onClick={() => removeEditBonusRow(idx)}>삭제</button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}



                      <div className={css.row}>
                        <label className={css.labelGrow}>제목
                          <input className={css.input} value={editForm.title} onChange={e => setEditForm(s => ({ ...s, title: e.target.value }))} />
                        </label>
                      </div>

                      {uiEdit.paramsJson && (
                        <>
                      {/* JSON 접힘 */}
                      <div className={css.collapse}>
                        <button type="button" className={css.collapseBtn} onClick={() => setEditParamOpen(o => !o)}>
                          파라미터(JSON) {editParamOpen ? '접기' : '열기'}
                        </button>
                        {editParamOpen && (
                          <label className={css.label} style={{ marginTop: 8 }}>
                            <textarea className={css.textarea} rows={6}
                              value={editForm.paramsJson}
                              onChange={e => setEditForm(s => ({ ...s, paramsJson: e.target.value }))} />
                          </label>
                        )}
                      </div>

                      

                      {uiEdit.inputMode && (
                      <div className={css.row}>
                        <label className={css.labelGrow}>입력방식
                          <select className={css.select} value={editForm.inputMode} onChange={e => setEditForm(s => ({ ...s, inputMode: e.target.value }))}>
                            <option value="refresh">갱신(1칸)</option>
                            <option value="accumulate">누적(여러 칸)</option>
                    <option value="hole">홀</option>
                          </select>
                        </label>
                        {editForm.inputMode === 'accumulate' && (
                          <label className={css.labelGrow}>칸 수
                            {/* ★ 2~20 허용 */}
                            <input className={css.input} type="text" inputMode="numeric" pattern="[0-9]*" value={editAttemptsText}
                              onChange={e => setEditAttemptsText(e.target.value)}
                              onBlur={()=>{ const n=parseInt(editAttemptsText,10); const safe=Number.isFinite(n)? Math.max(2,Math.min(20,n)) : (Number(editForm.attempts||4)); setEditForm(s=>({ ...s, attempts: safe })); setEditAttemptsText(String(safe)); }}
                              placeholder={String(editForm.attempts||4)} />
                          </label>
                        )}
                      </div>
                      )}
                      {editForm.template === 'raw-number' && editForm.inputMode === 'accumulate' && (
                        <AccumulateColumnTitleEditor attempts={editForm.attempts} params={editParams} onChange={setEditParams} />
                      )}
                      {uiEdit.inputMode && editForm.inputMode === 'hole' && (
                        <HoleInputSelector holes={editParams.selectedHoles} onChange={holes => setEditParams({...editParams, selectedHoles:holes})} />
                      )}

                        </>
                      )}

                      <div className={css.row}>
                        <button className={css.btn} onClick={() => { setEditId(null); setEditForm(null); setEditParamOpen(false); }}>취소</button>
                        <button className={css.btnPrimary} onClick={applyEdit}>저장</button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </section>

          {/* 미리보기(현황) */}
          <section className={css.cardWide}>
            <h4 className={css.cardTitle}>미리보기(현황)</h4>

            <div className={css.controlsRow}>
              <select className={`${css.selectInline} ${css.selectGrow}`} value={previewId} onChange={e => setPreviewId(e.target.value)}>
                {orderedEvents.map(ev => <option key={ev.id} value={ev.id}>{ev.title}</option>)}
              </select>

              <select
                className={`${css.selectInline} ${css.selectSmall}`}
                value={viewTab}
                onChange={e => { const v = e.target.value; setViewTab(v); persistPreviewConfig(v, undefined); }}
              >
                <option value="person">개인</option>
                <option value="room">방</option>
                <option value="team">팀</option>
                <option value="group">그룹</option>
                <option value="jo">조</option>
                <option value="vote">투표</option>
              </select>

              <select
                className={`${css.selectInline} ${css.selectSmall}`}
                value={viewOrder}
                onChange={e => { const v = e.target.value; setViewOrder(v); persistPreviewConfig(undefined, v); }}
              >
                {viewTab === 'jo' ? (
                  <>
                    <option value="desc">오름</option>
                    <option value="asc">내림</option>
                  </>
                ) : (
                  <>
                    <option value="asc">오름</option>
                    <option value="desc">내림</option>
                  </>
                )}
              </select>
            </div>

            {!previewDef && <div className={css.empty}>선택된 이벤트가 없습니다.</div>}

            {previewDef && isAttemptTemplate(previewDef) && (
              <EventAttemptRanking key={previewDef.id} eventDef={{ ...previewDef, rankOrder:viewOrder }}
                participants={participants} inputs={inputsAll?.[previewId] || {}} roomNames={roomNames}
                onToggleVisible={async()=>{
                  const enabled = !previewDef.attemptRankVisible;
                  await commitEventsList(eventsOfSelected.map(e=>e.id===previewDef.id?{...e,attemptRankVisible:enabled}:e),'attempt-ranking-visibility');
                }} />
            )}

            {previewDef && viewTab === 'person' && (
              previewDef.template === 'rank-score-game' ? (
                <RankScoreGamePreview
                  eventDef={{ ...previewDef, rankOrder: viewOrder }}
                  participants={participants}
                  inputs={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : previewDef.template === 'hole-rank-force' ? (
                <HoleRankForcePreview
                  eventDef={previewDef}
                  participants={participants}
                  inputsByEvent={inputsAll}
                  roomNames={roomNames}
                  roomCount={roomCount}
                />
              ) : previewDef.template === 'pick-lineup' ? (
                <PickLineupPreview
                  eventDef={previewDef}
                  participants={participants}
                  inputs={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : previewDef.template === 'group-room-hole-battle' ? (
                <GroupRoomHoleBattlePreview
                  eventDef={previewDef}
                  participants={participants}
                  inputsByEvent={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : previewDef.template === 'hidden-event' ? (
                <HiddenEventPreview
                  eventDef={previewDef}
                  participants={participants}
                  inputsByEvent={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                  rankOrder={viewOrder}
                />
              ) : (
                <ol className={css.previewList}>
                  {personRows.map((r, i) => (
                    <li key={r.id}>
                      <span><span className={css.rank}>{i + 1}.</span> {r.name} <small className={css.dim}>({r.room ? roomNames[r.room - 1] : '-'})</small></span>
                      <b className={css.score}>{fmt2(r.score)}</b>
                    </li>
                  ))}
                </ol>
              )
            )}

            {previewDef && viewTab === 'room' && (
              previewDef.template === 'rank-score-game' ? (
                <RankScoreGamePreview
                  eventDef={{ ...previewDef, rankOrder: viewOrder }}
                  participants={participants}
                  inputs={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : previewDef.template === 'group-room-hole-battle' ? (
                <GroupRoomHoleBattlePreview
                  eventDef={previewDef}
                  participants={participants}
                  inputsByEvent={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : previewDef.template === 'pick-lineup' ? (
                <PickLineupPreview
                  eventDef={previewDef}
                  participants={participants}
                  inputs={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : previewDef.template === 'hidden-event' ? (
                <HiddenEventPreview
                  eventDef={previewDef}
                  participants={participants}
                  inputsByEvent={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                  rankOrder={viewOrder}
                />
              ) : (
                <ol className={css.previewList}>
                  {roomRows.map((r, i) => (
                    <li key={r.room}>
                      <span><span className={css.rank}>{i + 1}.</span> {r.name}</span>
                      <b className={css.score}>{fmt2(r.score)}</b>
                    </li>
                  ))}
                </ol>
              )
            )}

            {previewDef && viewTab === 'jo' && (
              <ol className={css.previewList}>
                {joRoomRows.map((r, i) => {
                  const breakdown = Array.isArray(r.detail) && r.detail.length
                    ? r.detail.map((d) => `${d.group}조:${fmt2(d.converted)}점(${d.rank}위/${fmt2(d.rawScore)}개)`).join('·')
                    : '';
                  return (
                    <li
                      key={`jo-${r.room}`}
                      style={{
                        display: 'block',
                        alignItems: 'stretch',
                        paddingTop: 6,
                        paddingBottom: 6,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          minWidth: 0,
                        }}
                      >
                        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <span className={css.rank}>{i + 1}.</span> {r.name}
                        </span>
                        <b className={css.score} style={{ flex: '0 0 auto' }}>{fmt2(r.score)}</b>
                      </div>
                      {breakdown ? (
                        <div
                          className={css.dim}
                          style={{
                            marginTop: 3,
                            paddingLeft: 0,
                            minWidth: 0,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'clip',
                            lineHeight: 1.15,
                            fontSize: 11,
                            letterSpacing: '-0.2px',
                          }}
                          title={breakdown}
                        >
                          {breakdown}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}

            {previewDef && viewTab === 'vote' && (
              previewDef.template === 'pick-lineup' ? (
                <PickLineupPreview
                  eventDef={previewDef}
                  participants={participants}
                  inputs={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : (
                <div className={css.empty}>투표 미리보기를 지원하는 이벤트가 아닙니다.</div>
              )
            )}

            {previewDef && viewTab === 'team' && (
              previewDef.template === 'rank-score-game' ? (
                <RankScoreGamePreview
                  eventDef={{ ...previewDef, rankOrder: viewOrder }}
                  participants={participants}
                  inputs={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                />
              ) : previewDef.template === 'hidden-event' ? (
                <HiddenEventPreview
                  eventDef={previewDef}
                  participants={participants}
                  inputsByEvent={inputsAll?.[previewId] || {}}
                  roomNames={roomNames}
                  roomCount={roomCount}
                  viewTab={viewTab}
                  rankOrder={viewOrder}
                />
              ) : (
              <ol className={css.previewList}>
                {teamRows.map((t, i) => (
                  <li key={t.key}>
                    <span><span className={css.rank}>{i + 1}.</span> {t.label}</span>
                    <b className={css.score}>{fmt2(t.score)}</b>
                  </li>
                ))}
              </ol>
              )
            )}

            {previewDef && viewTab === 'group' && (
              <div style={{ marginTop: 8 }}>
                {previewDef.template === 'group-battle' ? (
                  <GroupBattlePreview
                    eventDef={previewDef}
                    participants={participants}
                    roomNames={roomNames}
                    order={viewOrder}
                  />
                ) : previewDef.template === 'group-room-hole-battle' ? (
                  <GroupRoomHoleBattlePreview
                    eventDef={previewDef}
                    participants={participants}
                    inputsByEvent={inputsAll?.[previewId] || {}}
                    roomNames={roomNames}
                    roomCount={roomCount}
                    viewTab={viewTab}
                  />
                ) : (
                  <div className={css.empty}>그룹 미리보기를 지원하는 이벤트가 아닙니다.</div>
                )}
              </div>
            )}
          </section>

        <div style={{ height: 'calc(env(safe-area-inset-bottom, 0px) + 120px)' }} />

        {/* 이벤트 결과 전용 G핸디 수정(다른 페이지와 연동 금지) */}
        {(handicapEditEvent?.template === 'group-battle' || handicapEditEvent?.template === 'pick-lineup' || handicapEditEvent?.template === 'hidden-event' || handicapEditEvent?.template === 'rank-score-game') && (
          <GroupBattleHandicapEditor
            eventDef={handicapEditEvent}
            participants={participants}
            onClose={closeHandicapEditor}
            onSave={async (nextMap) => {
              await saveHandicapOverrides(nextMap);
              closeHandicapEditor();
            }}
          />
        )}

        {pickLineupMonitorEvent?.template === 'pick-lineup' && (
          <PickLineupSelectionMonitor
            eventDef={pickLineupMonitorEvent}
            participants={participants}
            inputsByEvent={getInputsSlot(pickLineupMonitorEvent.id)}
            roomNames={roomNames}
            onClose={() => setMonitorId(null)}
            onToggleLock={togglePickLineupLock}
            onToggleReveal={togglePickLineupReveal}
            onSaveSelection={savePickLineupSelection}
            onCancelSelection={cancelPickLineupSelection}
          />
        )}

        {bingoMonitorEvent?.template === 'bingo' && (
          <BingoSelectionMonitor
            eventDef={bingoMonitorEvent}
            participants={participants}
            inputsByEvent={getInputsSlot(bingoMonitorEvent.id)}
            roomNames={roomNames}
            onClose={() => setBingoMonitorId(null)}
            onToggleLock={toggleBingoInputLock}
            initialMode={bingoMonitorMode}
          />
        )}


        {rankScoreMonitorEvent?.template === 'rank-score-game' && (
          <RankScoreGameMonitor
            eventDef={rankScoreMonitorEvent}
            participants={participants}
            inputsByEvent={getInputsSlot(rankScoreMonitorEvent.id)}
            roomNames={roomNames}
            roomCount={roomCount}
            onClose={() => setRankScoreMonitorId(null)}
            onToggleReveal={toggleRankScoreReveal}
            onToggleLock={toggleRankScoreLock}
            onAssignPair={assignRankScorePair}
            onCancelPair={cancelRankScorePair}
            onRandomAssign={assignRankScoreRandomPairs}
            onAssignDirectPair={assignRankScoreDirectPair}
            onCancelDirectPair={cancelRankScoreDirectPair}
          />
        )}

        {hiddenMonitorEvent?.template === 'hidden-event' && (
          <HiddenEventMonitor
            eventDef={hiddenMonitorEvent}
            participants={participants}
            inputsByEvent={getInputsSlot(hiddenMonitorEvent.id)}
            roomNames={roomNames}
            onClose={() => setHiddenMonitorId(null)}
            onToggleReveal={toggleHiddenReveal}
            onToggleLock={(locked) => toggleHiddenLock(hiddenMonitorEvent, locked)}
            onAssignFourball={assignHiddenFourball}
            assigningFourball={hiddenAssignBusy}
            onAssignSelection={assignHiddenSelection}
            onCancelSelection={cancelHiddenSelection}
            onSaveForbiddenPairs={saveHiddenForbiddenPairs}
            onSavePersonalPoints={saveHiddenPersonalPoints}
          />
        )}

        {groupRoomHoleMonitorEvent?.template === 'group-room-hole-battle' && (
          <GroupRoomHoleBattleMonitor
            eventDef={groupRoomHoleMonitorEvent}
            participants={participants}
            inputsByEvent={getInputsSlot(groupRoomHoleMonitorEvent.id)}
            roomNames={roomNames}
            roomCount={roomCount}
            onClose={() => setGroupRoomHoleMonitorId(null)}
            onToggleLock={toggleGroupRoomHoleLock}
          />
        )}

        </div>
      </div>
    </div>
  );
}