import { HistoryPoint } from '../types';

function escapeCsvCell(value: unknown): string {
  if (value === undefined || value === null) {
    return '';
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Formats usage history points into clean RFC-4180 CSV rows (one row per pool snapshot).
 */
export function formatHistoryCsv(history: HistoryPoint[]): string {
  const header = [
    'timestamp',
    'providerId',
    'poolId',
    'poolName',
    'remainingPct',
    'fiveHourPct',
    'weeklyPct',
    'balanceAmount',
    'balanceCurrency',
  ].join(',');

  const rows: string[] = [header];

  for (const point of history) {
    for (const prov of point.providers) {
      if (Array.isArray(prov.pools) && prov.pools.length > 0) {
        for (const pool of prov.pools) {
          rows.push(
            [
              point.timestamp,
              prov.id,
              pool.id,
              pool.name ?? pool.id,
              pool.remainingPct ?? '',
              pool.fiveHourPct ?? '',
              pool.weeklyPct ?? '',
              pool.balanceAmount ?? '',
              pool.balanceCurrency ?? '',
            ]
              .map(escapeCsvCell)
              .join(',')
          );
        }
      } else {
        rows.push(
          [
            point.timestamp,
            prov.id,
            'default',
            prov.id,
            prov.remainingPct,
            '',
            '',
            prov.balanceAmount ?? '',
            prov.balanceCurrency ?? '',
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      }
    }
  }

  return rows.join('\n') + '\n';
}

export function formatHistoryJson(history: HistoryPoint[], exportedAtIso = new Date().toISOString()): string {
  return (
    JSON.stringify(
      {
        exportedAt: exportedAtIso,
        recordCount: history.length,
        history,
      },
      null,
      2
    ) + '\n'
  );
}
