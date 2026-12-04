// /src/eventTemplates/hiddenEvent/HiddenEventMonitor.jsx

import React, { useEffect, useMemo, useState } from 'react';
import { computeHiddenEvent, getHiddenFourballSide, normalizeHiddenEventParams, normalizeHiddenFourballPairs, normalizeHiddenForbiddenPairs, isHiddenForbiddenPair, findHiddenForbiddenSameSidePair } from '../../events/hiddenEvent';

const fmt = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return String(Math.round(n * 10) / 10).replace(/\.0$/, '');
};

const overlayStyle = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.25)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 };
const panelStyle = { width: '100%', maxWidth: 560, maxHeight: '85dvh', overflow: 'auto', background: '#fff', borderRadius: 14, padding: 12, boxShadow: '0 10px 30px rgba(0,0,0,0.2)', boxSizing: 'border-box' };
const btnStyle = { border: '1px solid #d7dfec', borderRadius: 10, background: '#fff', padding: '9px 12px', fontSize: 13, fontWeight: 900 };
const primaryStyle = { ...btnStyle, borderColor: '#2563eb', background: '#eaf2ff', color: '#1d4ed8' };
const dangerStyle = { ...btnStyle, borderColor: '#fecdd3', background: '#fff1f2', color: '#be123c' };
const selectStyle = { width: '100%', minWidth: 0, height: 34, border: '1px solid #d7dfec', borderRadius: 9, padding: '0 8px', fontSize: 13, background: '#fff', boxSizing: 'border-box' };

function getName(p) {
  return String(p?.nickname || p?.name || '-');
}

function getParticipantRoomLabel(p, roomNames = []) {
  const rawRoom = p?.room ?? p?.roomNo ?? p?.roomNumber ?? p?.roomId;
  const explicit = p?.roomName ?? p?.roomLabel;
  if (explicit != null && String(explicit).trim()) return String(explicit).trim();

  const roomNo = Number(rawRoom);
  if (Number.isFinite(roomNo) && roomNo >= 1) {
    const customName = Array.isArray(roomNames) ? roomNames[roomNo - 1] : '';
    return String(customName || '').trim() || `${roomNo}번방`;
  }

  return rawRoom != null && String(rawRoom).trim() ? String(rawRoom).trim() : '';
}

function getParticipantMeta(p, roomNames = []) {
  const groupNo = p?.group ?? p?.groupNo ?? p?.groupNumber ?? p?.jo ?? p?.joNo;
  const groupText = groupNo != null && String(groupNo).trim() ? `${groupNo}조` : '';
  const roomText = getParticipantRoomLabel(p, roomNames);
  return [groupText, roomText].filter(Boolean).join(' · ');
}

function getGroupNo(p) {
  const n = Number(p?.group ?? p?.groupNo ?? p?.groupNumber ?? p?.jo ?? p?.joNo);
  return Number.isFinite(n) ? n : 0;
}

function getHiddenOpponentId(slot) {
  if (!slot) return '';
  if (typeof slot === 'string' || typeof slot === 'number') return String(slot || '');
  if (slot.opponentId != null) return String(slot.opponentId || '');
  if (slot.partnerId != null) return String(slot.partnerId || '');
  if (slot.targetId != null) return String(slot.targetId || '');
  return '';
}

export default function HiddenEventMonitor({
  eventDef,
  participants = [],
  inputsByEvent = {},
  roomNames = [],
  onClose,
  onToggleReveal,
  onToggleLock,
  onAssignFourball,
  assigningFourball = false,
  onAssignSelection,
  onCancelSelection,
  onSaveForbiddenPairs,
}) {
  const cfg = normalizeHiddenEventParams(eventDef?.params);
  const data = computeHiddenEvent(eventDef, participants, inputsByEvent, { roomNames });
  const personalRows = Array.isArray(data?.matchRows) ? data.matchRows : [];
  const teamRows = Array.isArray(data?.teamRows) ? data.teamRows : [];
  const fourballTitle = cfg.fourballMode === 'select' ? '포볼 참가자 직접지목' : (cfg.fourballMode === 'self' ? '포볼 참가자 무작위배정' : '포볼 히든팀');
  const fourballPointLabel = cfg.pointType === 'converted' ? '환산점수' : '순위점수';
  const safeParticipants = Array.isArray(participants) ? participants : [];
  const [directionFilter, setDirectionFilter] = useState('');
  const [showUnregistered, setShowUnregistered] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [draftById, setDraftById] = useState({});
  const [savingId, setSavingId] = useState('');
  const [avoidOpen, setAvoidOpen] = useState(false);
  const [avoidDraft, setAvoidDraft] = useState([]);
  const [avoidA, setAvoidA] = useState('');
  const [avoidB, setAvoidB] = useState('');
  const [avoidBusy, setAvoidBusy] = useState(false);

  useEffect(() => {
    setDirectionFilter('');
    setShowUnregistered(false);
    setEditMode(false);
    setDraftById({});
    setAvoidOpen(false);
  }, [eventDef?.id]);

  const getFourballDirection = (row) => {
    const members = Array.isArray(row?.members) ? row.members : [];
    const from = Number(members?.[0]?.group ?? 0);
    const to = Number(members?.[1]?.group ?? 0);
    if (!Number.isFinite(from) || !Number.isFinite(to) || !from || !to || from === to) return '';
    return from > to ? 'upward' : 'downward';
  };

  const visiblePersonalRows = useMemo(() => {
    if (!directionFilter) return personalRows;
    return personalRows.filter((row) => row?.selectionPointKind === directionFilter);
  }, [personalRows, directionFilter]);

  const visibleTeamRows = useMemo(() => {
    if (!directionFilter) return teamRows;
    return teamRows.filter((row) => getFourballDirection(row) === directionFilter);
  }, [teamRows, directionFilter]);

  const registeredIdSet = useMemo(() => {
    const set = new Set();
    const person = (inputsByEvent?.person && typeof inputsByEvent.person === 'object') ? inputsByEvent.person : {};
    if (cfg.mode === 'personal' || (cfg.mode === 'fourball' && cfg.fourballMode === 'select')) {
      Object.entries(person).forEach(([selectorId, rec]) => {
        if (selectorId && getHiddenOpponentId(rec)) set.add(String(selectorId));
      });
    } else if (cfg.mode === 'fourball') {
      const pairs = normalizeHiddenFourballPairs(data?.pairMap || {});
      Object.entries(pairs).forEach(([a, b]) => {
        if (a) set.add(String(a));
        if (b) set.add(String(b));
      });
    }
    return set;
  }, [cfg.mode, cfg.fourballMode, inputsByEvent, data?.pairMap]);

  const unregisteredParticipants = useMemo(() => {
    if (!(cfg.mode === 'personal' || cfg.mode === 'fourball')) return [];
    return safeParticipants.filter((p) => {
      const pid = String(p?.id ?? '');
      return pid && !registeredIdSet.has(pid);
    });
  }, [cfg.mode, safeParticipants, registeredIdSet]);

  const showDirectionButtons = cfg.mode === 'personal' || (cfg.mode === 'fourball' && cfg.fourballMode === 'select');
  const showUnregisteredButton = cfg.mode === 'personal' || cfg.mode === 'fourball';
  const directionButtonStyle = (key) => directionFilter === key ? primaryStyle : btnStyle;
  const unregisteredButtonStyle = showUnregistered ? primaryStyle : btnStyle;

  const currentPartnerById = useMemo(() => {
    const map = {};
    const person = (inputsByEvent?.person && typeof inputsByEvent.person === 'object') ? inputsByEvent.person : {};
    if (cfg.mode === 'personal' || (cfg.mode === 'fourball' && cfg.fourballMode === 'select')) {
      Object.entries(person).forEach(([selectorId, rec]) => {
        const opponentId = getHiddenOpponentId(rec);
        if (selectorId && opponentId) map[String(selectorId)] = String(opponentId);
      });
    } else if (cfg.mode === 'fourball') {
      Object.assign(map, normalizeHiddenFourballPairs(data?.pairMap || {}));
    }
    return map;
  }, [cfg.mode, cfg.fourballMode, inputsByEvent, data?.pairMap]);

  const candidatesById = useMemo(() => {
    const map = {};
    safeParticipants.forEach((me) => {
      const meId = String(me?.id ?? '');
      if (!meId) return;
      const myGroup = getGroupNo(me);

      if (cfg.mode === 'personal') {
        const onlySameGroup = !!(cfg.sameGroupOnly || cfg.sameGroupTargetOnly || cfg.sameGroupTargetsOnly || cfg.onlySameGroup || cfg.targetScope === 'sameGroup');
        map[meId] = safeParticipants.filter((p) => {
          const pid = String(p?.id ?? '');
          if (!pid || pid === meId) return false;
          if (onlySameGroup && myGroup && getGroupNo(p) !== myGroup) return false;
          return true;
        });
        return;
      }

      if (cfg.fourballMode === 'select') {
        map[meId] = safeParticipants.filter((p) => {
          const pid = String(p?.id ?? '');
          if (!pid || pid === meId || isHiddenForbiddenPair(cfg,meId,pid)) return false;
          if (cfg.excludeSameGroupTargets !== false && myGroup && getGroupNo(p) === myGroup) return false;
          return true;
        });
        return;
      }

      const mySide = getHiddenFourballSide(me, cfg);
      const targetSide = mySide === 'A' ? 'B' : mySide === 'B' ? 'A' : '';
      map[meId] = safeParticipants.filter((p) => {
        const pid = String(p?.id ?? '');
        if (!pid || pid === meId || isHiddenForbiddenPair(cfg,meId,pid)) return false;
        if (!targetSide || getHiddenFourballSide(p, cfg) !== targetSide) return false;
        // 관리자는 이미 다른 팀에 포함된 참가자도 강제 지정할 수 있습니다.
        // 이전 양쪽 팀원 정리는 저장 트랜잭션에서 함께 처리합니다.
        return true;
      });
    });
    return map;
  }, [safeParticipants, cfg, currentPartnerById]);

  const assignOne = async (me) => {
    const meId = String(me?.id ?? '');
    const partnerId = String(draftById?.[meId] || '');
    if (!meId || !partnerId || savingId) return;
    const partner = safeParticipants.find(p=>String(p?.id ?? '')===partnerId);
    if (!partner) { alert('상대를 다시 선택해주세요.'); return; }
    if (cfg.mode === 'fourball' && isHiddenForbiddenPair(cfg,meId,partnerId)) {
      alert('금지-페어에 등록된 참가자는 같은 팀이 될 수 없습니다.'); return;
    }
    try {
      setSavingId(meId);
      if (typeof onAssignSelection === 'function') await onAssignSelection(me,partner);
      setDraftById(prev=>({...prev,[meId]:''}));
    } catch(e) {
      console.warn('[HiddenEventMonitor] 강제배정 실패',e);
      alert(`강제 배정에 실패했습니다. ${e?.message || e}`);
    } finally { setSavingId(''); }
  };

  const cancelOne = async (me) => {
    const id=String(me?.id ?? '');
    if (!id || savingId) return;
    try {
      setSavingId(id);
      if (typeof onCancelSelection === 'function') await onCancelSelection(me);
      setDraftById(prev=>({...prev,[id]:''}));
    } catch(e) {
      console.warn('[HiddenEventMonitor] 배정취소 실패',e);
      alert(`배정 취소에 실패했습니다. ${e?.message || e}`);
    } finally { setSavingId(''); }
  };

  const showAvoidEditor = () => {
    setAvoidDraft(normalizeHiddenForbiddenPairs(cfg.hiddenForbiddenPairs,safeParticipants));
    setAvoidA(''); setAvoidB(''); setAvoidOpen(true);
  };
  const describeSameSidePair = (conflict) => {
    const first = safeParticipants.find(p => String(p?.id ?? '') === conflict.a);
    const second = safeParticipants.find(p => String(p?.id ?? '') === conflict.b);
    return `${getName(first)}님과 ${getName(second)}님은 모두 ${conflict.side}그룹입니다.\n금지-페어는 A그룹과 B그룹의 서로 다른 참가자끼리만 등록할 수 있습니다.`;
  };
  const addAvoidPair = () => {
    if (!avoidA || !avoidB || avoidA===avoidB) { alert('서로 다른 두 참가자를 선택해주세요.'); return; }
    const next = normalizeHiddenForbiddenPairs([...avoidDraft,{a:avoidA,b:avoidB}],safeParticipants);
    const conflict = findHiddenForbiddenSameSidePair(next,safeParticipants,cfg);
    if (conflict) { alert(describeSameSidePair(conflict)); return; }
    setAvoidDraft(next);
    setAvoidA('');setAvoidB('');
  };
  const clearAvoidPairs = () => {
    if (avoidBusy || !avoidDraft.length) return;
    if (!window.confirm('등록된 금지-페어 전체를 해제하시겠습니까?\n저장 버튼을 눌러야 실제로 삭제됩니다.')) return;
    setAvoidDraft([]);
    setAvoidA('');
    setAvoidB('');
  };
  const saveAvoidPairs = async () => {
    if (avoidBusy) return;
    const conflict = findHiddenForbiddenSameSidePair(avoidDraft,safeParticipants,cfg);
    if (conflict) { alert(describeSameSidePair(conflict)); return; }
    try {
      setAvoidBusy(true);
      if (typeof onSaveForbiddenPairs !== 'function') throw new Error('저장 함수가 없습니다.');
      const saved=await onSaveForbiddenPairs(avoidDraft);
      if (saved===false) return;
      setAvoidOpen(false);
      alert('히든 금지-페어 설정이 저장되었습니다.');
    } catch(e) {
      console.warn('[HiddenEventMonitor] 금지페어 저장 실패',e);
      alert(`금지-페어 설정 저장 실패: ${e?.message || e}`);
    } finally { setAvoidBusy(false); }
  };

  const renderUnregistered = () => (
    <div style={{ border: '1px solid #e5eaf2', background: '#fbfdff', borderRadius: 14, padding: 12, marginBottom: 12 }}>
      <div style={{ fontSize: 14, fontWeight: 950, color: '#16376c', marginBottom: 8 }}>미등록 참가자</div>
      {!unregisteredParticipants.length && <div style={{ color: '#667085', fontSize: 13 }}>미등록 참가자가 없습니다.</div>}
      {!!unregisteredParticipants.length && (
        <div style={{ display: 'grid', gap: 6 }}>
          {unregisteredParticipants.map((p) => (
            <div key={`hidden-unregistered-${p?.id}`} style={{ border: '1px solid #eef2f7', borderRadius: 10, padding: '8px 10px', fontSize: 13, fontWeight: 900, color: '#16243f' }}>
              {getName(p)} <span style={{ color: '#667085', fontWeight: 700 }}>{getParticipantMeta(p, roomNames)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderEditList = () => (
    <div style={{ display: 'grid', gap: 8 }}>
      {safeParticipants.map((p) => {
        const pid = String(p?.id ?? '');
        const partnerId = String(currentPartnerById?.[pid] || '');
        const partner = partnerId ? safeParticipants.find((x) => String(x?.id ?? '') === partnerId) : null;
        const side = cfg.mode === 'fourball' && cfg.fourballMode !== 'select'
          ? (getHiddenFourballSide(p, cfg) || '-')
          : `${getGroupNo(p) || '-'}조`;
        const candidates = candidatesById[pid] || [];
        return (
          <div key={`hidden-edit-${pid}`} style={{ border: '1px solid #e5eaf2', borderRadius: 12, padding: 10, display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
              <div style={{ minWidth: 0 }}>
                <b style={{ color: '#16243f' }}>{getName(p)}</b>
                <span style={{ marginLeft: 6, color: '#667085', fontSize: 12 }}>{cfg.mode === 'fourball' && cfg.fourballMode !== 'select' ? `${side}그룹` : side}</span>
              </div>
              <div style={{ color: partner ? '#1d4ed8' : '#999', fontSize: 12, fontWeight: 900 }}>
                {partner ? `배정: ${getName(partner)}` : '미배정'}
              </div>
            </div>

            <div style={{ display:'grid',gridTemplateColumns:'minmax(0,1fr) auto auto',gap:6,alignItems:'center' }}>
              <select value={draftById?.[pid] || ''}
                disabled={!!savingId}
                onChange={e=>setDraftById(prev=>({...prev,[pid]:e.target.value}))}
                style={selectStyle}>
                <option value="">{partner?'다른 팀원 선택':'상대 선택'}</option>
                {candidates.map(c=><option key={`hidden-candidate-${pid}-${c.id}`} value={c.id}>{getName(c)}</option>)}
              </select>
              <button type="button" style={primaryStyle} onClick={()=>assignOne(p)} disabled={!!savingId || !draftById?.[pid]}>
                {savingId===pid?'저장중':(partner?'변경':'배정')}
              </button>
              <button type="button" style={dangerStyle} onClick={()=>cancelOne(p)} disabled={!!savingId || !partner}>취소</button>
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderFourballSummary = () => (
    <div style={{ display: 'grid', gap: 8 }}>
      {!visibleTeamRows.length && <div style={{ color: '#999', fontSize: 13, border: '1px dashed #d7dfec', borderRadius: 12, padding: 12 }}>{cfg.fourballMode === 'select' ? '아직 참가자 지목 포볼팀이 없습니다.' : (cfg.fourballMode === 'self' ? '아직 참가자 버튼 무작위 배정 팀원이 없습니다.' : '아직 포볼팀이 배정되지 않았습니다.')}</div>}
      {visibleTeamRows.map((row, idx) => (
        <div key={row.key} style={{ border: '1px solid #e5eaf2', borderRadius: 12, padding: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <b>{idx + 1}. {row.label}</b>
            <b style={{ color: '#be123c' }}>{fmt(row.value)}</b>
          </div>
          <div style={{ marginTop: 4, fontSize: 12, color: '#2563eb', fontWeight: 800 }}>G합 {fmt(row.handicapSum)}{row.directAdjustment ? ` · 조간보정 ${row.directAdjustment > 0 ? '+' : ''}${fmt(row.directAdjustment)}` : ''}{getFourballDirection(row) ? ` · ${getFourballDirection(row) === 'upward' ? '상향' : '하향'}` : ''} · {fourballPointLabel} {fmt(row.eventScore)}</div>
        </div>
      ))}
    </div>
  );

  const renderPersonalSummary = () => (
    <div style={{ display: 'grid', gap: 8 }}>
      {!visiblePersonalRows.length && <div style={{ color: '#999', fontSize: 13, border: '1px dashed #d7dfec', borderRadius: 12, padding: 12 }}>아직 참가자 선택이 없습니다.</div>}
      {visiblePersonalRows.map((row, idx) => (
        <div key={row.key} style={{ border: '1px solid #e5eaf2', borderRadius: 12, padding: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <b>{idx + 1}. {row.name} → {row.opponentName}</b>
            <b style={{ color: row.status === 'win' ? '#1d4ed8' : row.status === 'lose' ? '#be123c' : '#64748b' }}>{row.resultText} · {fmt(row.point)}점</b>
          </div>
          <div style={{ marginTop: 4, fontSize: 12, color: '#667085' }}>
            {row.name} 결과 {fmt(row.value)} / {row.opponentName} 결과 {fmt(row.opponentValue)} · 조핸디 {row.adjustment > 0 ? '+' : ''}{fmt(row.adjustment)}{row.mutual ? ` · 맞지목 ${row.mutualPoint > 0 ? '+' : ''}${fmt(row.mutualPoint)}` : ''}{row.selectionPoint ? ` · ${row.selectionPointKind === 'upward' ? '상향' : '하향'} ${row.selectionPoint > 0 ? '+' : ''}${fmt(row.selectionPoint)}` : ''}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={panelStyle} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 17, fontWeight: 950, color: '#16243f' }}>{eventDef?.title || '히든 이벤트'}</div>
            <div style={{ fontSize: 12, color: '#667085', marginTop: 2 }}>{cfg.mode === 'fourball' ? fourballTitle : '개인 1대1 지목'} · {cfg.revealed ? '공개' : '비공개'} · {cfg.selectionLocked ? '마감' : '진행중'}</div>
          </div>
          <button type="button" style={btnStyle} onClick={onClose}>닫기</button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <button type="button" style={cfg.revealed ? dangerStyle : primaryStyle} onClick={() => onToggleReveal && onToggleReveal(!cfg.revealed)}>
            {cfg.revealed ? '다시 비공개' : '전체 공개'}
          </button>
          <button type="button" style={cfg.selectionLocked ? dangerStyle : primaryStyle} onClick={() => onToggleLock && onToggleLock(!cfg.selectionLocked)}>
            {cfg.selectionLocked ? '마감 해제' : '마감'}
          </button>
          <button type="button" style={editMode ? primaryStyle : btnStyle} onClick={() => setEditMode((prev) => !prev)}>
            수정
          </button>
          {cfg.mode === 'fourball' && (
            <button type="button" style={btnStyle} onClick={showAvoidEditor}>금지-페어</button>
          )}
          {cfg.mode === 'fourball' && cfg.fourballMode !== 'select' && (
            <button type="button" style={primaryStyle} disabled={assigningFourball} onClick={onAssignFourball}>{assigningFourball ? '배정 중...' : '포볼 무작위 배정'}</button>
          )}
          {showDirectionButtons && !editMode && (
            <>
              <button
                type="button"
                style={directionButtonStyle('upward')}
                onClick={() => { setShowUnregistered(false); setDirectionFilter((prev) => prev === 'upward' ? '' : 'upward'); }}
              >
                상향
              </button>
              <button
                type="button"
                style={directionButtonStyle('downward')}
                onClick={() => { setShowUnregistered(false); setDirectionFilter((prev) => prev === 'downward' ? '' : 'downward'); }}
              >
                하향
              </button>
            </>
          )}
          {showUnregisteredButton && (
            <button
              type="button"
              style={unregisteredButtonStyle}
              onClick={() => { setDirectionFilter(''); setShowUnregistered((prev) => !prev); }}
            >
              미등록 {unregisteredParticipants.length}
            </button>
          )}
        </div>

        {avoidOpen && (
          <div style={{...overlayStyle,zIndex:10002}} onClick={()=>{if(!avoidBusy)setAvoidOpen(false);}}>
            <div style={{...panelStyle,maxWidth:380,maxHeight:'80dvh'}} onClick={e=>e.stopPropagation()}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
                <strong style={{color:'#16376c'}}>히든 금지-페어 설정</strong>
                <button type="button" style={btnStyle} disabled={avoidBusy} onClick={()=>setAvoidOpen(false)}>닫기</button>
              </div>
              <div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 10px minmax(0,1fr) auto',gap:5,alignItems:'center'}}>
                <select style={selectStyle} value={avoidA} onChange={e=>setAvoidA(e.target.value)}>
                  <option value="">참가자 A</option>
                  {safeParticipants.map(p=><option key={`avoid-a-${p.id}`} value={p.id}>{getGroupNo(p)}조 · {getName(p)}</option>)}
                </select>
                <span>–</span>
                <select style={selectStyle} value={avoidB} onChange={e=>setAvoidB(e.target.value)}>
                  <option value="">참가자 B</option>
                  {safeParticipants.filter(p=>String(p.id)!==avoidA).map(p=><option key={`avoid-b-${p.id}`} value={p.id}>{getGroupNo(p)}조 · {getName(p)}</option>)}
                </select>
                <button type="button" style={btnStyle} onClick={addAvoidPair}>추가</button>
              </div>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,margin:'14px 0 8px'}}>
                <div style={{fontWeight:900,fontSize:12}}>금지-페어 ({avoidDraft.length}건)</div>
                <button type="button" style={{...dangerStyle,padding:'5px 9px',fontSize:11}} disabled={avoidBusy || !avoidDraft.length} onClick={clearAvoidPairs}>전체 해제</button>
              </div>
              <div style={{maxHeight:250,overflowY:'auto',border:'1px solid #e5eaf2',borderRadius:9}}>
                {avoidDraft.length===0 && <div style={{padding:16,color:'#667085',fontSize:12,textAlign:'center'}}>등록된 페어가 없습니다.</div>}
                {avoidDraft.slice().sort((x,y)=>{
                  const groupKey=(pair)=>{
                    const groups=[pair.a,pair.b].map(id=>getGroupNo(safeParticipants.find(p=>String(p.id)===id))).sort((a,b)=>a-b);
                    return `${String(groups[0]).padStart(3,'0')}-${String(groups[1]).padStart(3,'0')}`;
                  };
                  return groupKey(x).localeCompare(groupKey(y)) || `${x.a}-${x.b}`.localeCompare(`${y.a}-${y.b}`);
                }).map((pair,i)=>{
                  const people=[pair.a,pair.b].map(id=>safeParticipants.find(p=>String(p.id)===id))
                    .sort((a,b)=>getGroupNo(a)-getGroupNo(b) || getName(a).localeCompare(getName(b),'ko'));
                  const [a,b]=people;
                  return <div key={`${pair.a}-${pair.b}`} style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:5,padding:'7px 8px',borderBottom:'1px solid #eef2f7'}}>
                    <span style={{fontSize:11}}>{i+1}. {getGroupNo(a)}조 {getName(a)} ↔ {getGroupNo(b)}조 {getName(b)}</span>
                    <button type="button" style={{...dangerStyle,padding:'4px 7px'}} onClick={()=>setAvoidDraft(prev=>prev.filter(x=>x!==pair))}>삭제</button>
                  </div>;
                })}
              </div>
              <div style={{display:'flex',gap:8,marginTop:12}}>
                <button type="button" style={{...btnStyle,flex:1}} disabled={avoidBusy} onClick={()=>setAvoidOpen(false)}>취소</button>
                <button type="button" style={{...primaryStyle,flex:1,background:'#2563eb',color:'#fff'}} disabled={avoidBusy} onClick={saveAvoidPairs}>{avoidBusy?'저장중...':'저장'}</button>
              </div>
            </div>
          </div>
        )}

        {showUnregistered && renderUnregistered()}

        {editMode ? renderEditList() : (cfg.mode === 'fourball' ? renderFourballSummary() : renderPersonalSummary())}
      </div>
    </div>
  );
}
