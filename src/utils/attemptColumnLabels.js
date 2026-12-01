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

export function useFitAttemptColumns(event) {
  return isCustomAttemptLabels(event) && event?.params?.attemptColumnWidth === 'fit';
}

// 고정폭(기존) 대비 긴 한글/영문 제목만 폭을 늘립니다. 길이에 따라 계산하므로 모바일에서도 일정합니다.
export function getFitAttemptColumnWidth(title) {
  const text = String(title || '');
  const estimated = [...text].reduce((sum, ch) => sum + (/[^\x00-\x7F]/.test(ch) ? 13 : 8), 0);
  return Math.max(65, Math.min(320, estimated + 24));
}
