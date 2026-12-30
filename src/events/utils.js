// /src/events/utils.js
// 팀(포볼) 구성 계산 유틸 - Step8 로직과 동일한 규칙을 최대한 유지

import { getAssignmentPartnerId } from '../utils/assignmentCompat';

// STEP3의 기본 방 배치를 미니빙고 현황 및 STEP6에서도 동일하게 사용합니다.
const MAX_PER_ROOM = 4;

export function orderSlotsByPairs(roomArr = [], allParticipants = []) {
  const N    = Array.isArray(allParticipants) ? allParticipants.length : 0;
  const half = Math.floor(N / 2) || 0;
  const asNum = (v) => Number(v ?? NaN);

  const slot = [null, null, null, null];
  const used = new Set();

  const pairs = [];
  roomArr
    .filter((p) => Number.isFinite(asNum(p?.id)) && asNum(p.id) < half)
    .forEach((p1) => {
      const id1 = asNum(p1.id);
      if (used.has(id1)) return;
      const partnerId = getAssignmentPartnerId(p1);
      const partner = roomArr.find(
        (x) => Number.isFinite(asNum(x?.id)) && asNum(x.id) === asNum(partnerId)
      );
      if (partner && !used.has(asNum(partner.id))) {
        pairs.push([p1, partner]);
        used.add(id1); used.add(asNum(partner.id));
      }
    });

  pairs.forEach((pair, idx) => {
    if (idx === 0) { slot[0] = pair[0]; slot[1] = pair[1]; }
    else if (idx === 1) { slot[2] = pair[0]; slot[3] = pair[1]; }
  });

  roomArr.forEach((p) => {
    const pid = Number.isFinite(asNum(p?.id)) ? asNum(p.id) : String(p?.id ?? '');
    if (!used.has(pid)) {
      const empty = slot.findIndex((x) => x === null);
      if (empty >= 0) { slot[empty] = p; used.add(pid); }
    }
  });

  while (slot.length < MAX_PER_ROOM) slot.push(null);
  return slot.slice(0, MAX_PER_ROOM);
}

export function buildTeamsByRoom(participants = [], roomCount = 4) {
  const byRoom = Array.from({ length: roomCount }, () => []);
  (participants || []).forEach(p => {
    if (p.room != null && p.room >= 1 && p.room <= roomCount) {
      byRoom[p.room - 1].push(p);
    }
  });

  // ordered slots: [p0,p1,p2,p3] (1조 짝 먼저)
  const orderedByRoom = byRoom.map(roomArr => {
    const slot = [null,null,null,null];
    const used = new Set();
    const half = (participants?.length || 0) / 2;

    const pairs = [];
    roomArr.filter(p => p.id < half).forEach(p1 => {
      if (used.has(p1.id)) return;
      const partner = roomArr.find(x => x.id === p1.partner);
      if (partner && !used.has(partner.id)) {
        pairs.push([p1, partner]);
        used.add(p1.id); used.add(partner.id);
      }
    });
    pairs.forEach((pair, idx) => {
      if (idx === 0) { slot[0] = pair[0]; slot[1] = pair[1]; }
      if (idx === 1) { slot[2] = pair[0]; slot[3] = pair[1]; }
    });
    roomArr.forEach(p => {
      if (!used.has(p.id)) {
        const i = slot.findIndex(s => s == null);
        if (i >= 0) { slot[i] = p; used.add(p.id); }
      }
    });
    return slot.map(p => p || { nickname:'', handicap:0, score:0 });
  });

  // team keys: `${roomIdx+1}-A`, `${roomIdx+1}-B`
  const teamsByRoom = orderedByRoom.map((slot, roomIdx) => {
    const [p0,p1,p2,p3] = slot;
    return [
      { key: `${roomIdx+1}-A`, roomIdx, members:[p0,p1] },
      { key: `${roomIdx+1}-B`, roomIdx, members:[p2,p3] }
    ];
  });

  return { byRoom, orderedByRoom, teamsByRoom };
}
