// /src/utils/attemptColumnLabels.js
// 누적 숫자입력 템플릿의 칸 제목 및 표시 폭. 기존 데이터는 입력N/고정폭으로 처리합니다.
export const isCustomAttemptLabels = (event) => event?.template === 'raw-number' && event?.inputMode === 'accumulate';

export function getAttemptColumnTitle(event, index) {
  const defaults = `입력${index + 1}`;
  if (!isCustomAttemptLabels(event)) return defaults;
  const value = event?.params?.attemptTitles?.[index];
  const title = typeof value === 'string' ? value.trim() : '';
  return title || defaults;
}

export function isFitAttemptColumns(event) {
  return isCustomAttemptLabels(event) && event?.params?.attemptColumnWidth === 'fit';
}

// 고정폭(기존) 대비 긴 한글/영문 제목만 폭을 늘립니다. 길이에 따라 계산하므로 모바일에서도 일정합니다.
export function getFitAttemptColumnWidth(title) {
  const text = String(title || '');
  const estimated = Math.max(0, ...text.split(/\r?\n/).map(line => [...line].reduce((sum, ch) => sum + (/[^\x00-\x7F]/.test(ch) ? 13 : 8), 0)));
  return Math.max(65, Math.min(320, estimated + 24));
}

// 운영자가 직접 지정한 px 폭. 신규 설정이 없는 과거 이벤트는 기존 고정폭입니다.
export function isManualAttemptColumns(event) {
  return isCustomAttemptLabels(event) && event?.params?.attemptColumnWidth === 'manual';
}

export function getManualAttemptColumnWidth(event, index) {
  const raw = Number(event?.params?.attemptColumnWidths?.[index]);
  return Number.isFinite(raw) && raw >= 65 ? Math.max(65, Math.min(320, Math.round(raw))) : 90;
}
