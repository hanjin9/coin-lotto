import { describe, expect, it } from 'vitest';
import { serializeRowsToCsv } from '../client/src/lib/dataExport';

describe('serializeRowsToCsv', () => {
  it('keeps a stable union of headers and escapes CSV cells', () => {
    const csv = serializeRowsToCsv([
      { 이름: '홍길동', 메모: '쉼표, 줄바꿈\n포함' },
      { 이름: '=SUM(A1:A2)', 등수: '1등' },
    ]);

    expect(csv).toContain('\uFEFF이름,메모,등수');
    expect(csv).toContain('홍길동,"쉼표, 줄바꿈\n포함",');
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('returns an empty string when there are no export columns', () => {
    expect(serializeRowsToCsv([])).toBe('');
    expect(serializeRowsToCsv([{}])).toBe('');
  });
});
