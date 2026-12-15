import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

export type DbTarget = 'remote' | 'local';

export interface D1Meta {
  changes?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
}

export interface D1StatementResult<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: D1Meta;
}

export interface QueryExecutor {
  query<T = Record<string, unknown>>(sql: string): T[];
  execute(sql: string): D1Meta;
}

export const DEFAULT_DB_NAME = 'village_payments';

/**
 * Safely format a value as a SQLite literal for `wrangler d1 execute --command`.
 * Wrangler's CLI does not support bound parameters, so every user-supplied value
 * MUST pass through this helper.
 */
export function sqlLiteral(value: string | number | boolean | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid numeric SQL value: ${value}`);
    }
    return String(value);
  }
  return `'${value.replace(/'/g, "''")}'`;
}

export class WranglerD1Executor implements QueryExecutor {
  private readonly dbName: string;
  private readonly target: DbTarget;

  constructor(options: { dbName?: string; target: DbTarget }) {
    this.dbName = options.dbName ?? DEFAULT_DB_NAME;
    this.target = options.target;
  }

  private runWrangler<T>(sql: string): D1StatementResult<T>[] {
    const args = [
      'd1',
      'execute',
      this.dbName,
      this.target === 'remote' ? '--remote' : '--local',
      '--json',
      '--command',
      sql,
    ];

    let stdout: string;
    try {
      stdout = execFileSync('wrangler', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 50 * 1024 * 1024,
      });
    } catch (err: unknown) {
      const execErr = err as { stderr?: string; stdout?: string; message?: string };
      const detail = execErr.stderr?.trim() || execErr.stdout?.trim() || execErr.message || String(err);
      throw new Error(`wrangler d1 execute failed (${this.target}):\n${detail}`);
    }

    // Wrangler occasionally prints warnings before JSON; locate the first '[' or '{'.
    const jsonStart = stdout.search(/[\[{]/);
    if (jsonStart === -1) {
      throw new Error(`Unexpected wrangler output (no JSON found):\n${stdout}`);
    }

    const parsed = JSON.parse(stdout.slice(jsonStart)) as
      | D1StatementResult<T>[]
      | { error?: { text?: string } };

    if (!Array.isArray(parsed)) {
      const msg = parsed.error?.text ?? JSON.stringify(parsed);
      throw new Error(`D1 query error: ${msg}`);
    }

    return parsed;
  }

  query<T = Record<string, unknown>>(sql: string): T[] {
    const results = this.runWrangler<T>(sql);
    return results[0]?.results ?? [];
  }

  execute(sql: string): D1Meta {
    const results = this.runWrangler(sql);
    return results[results.length - 1]?.meta ?? {};
  }
}

export async function confirmPrompt(message: string, autoYes: boolean): Promise<boolean> {
  if (autoYes) return true;
  if (!input.isTTY) {
    throw new Error('Refusing destructive operation in non-interactive mode without --yes.');
  }
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`${message} [y/N] `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export function formatTable(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const stringRows = rows.map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))));
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...stringRows.map((row) => (row[i] ?? '').length))
  );

  const formatRow = (cols: string[]) =>
    cols.map((col, i) => col.padEnd(widths[i])).join('  ').trimEnd();

  const separator = widths.map((w) => '-'.repeat(w)).join('  ');
  return [formatRow(headers), separator, ...stringRows.map(formatRow)].join('\n');
}

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsv(headers: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return lines.join('\n') + '\n';
}

export interface DateRangeBounds {
  label: string;
  startSql: string; // YYYY-MM-DD HH:MM:SS (UTC, matches SQLite CURRENT_TIMESTAMP)
  endSql: string;   // exclusive upper bound, YYYY-MM-DD HH:MM:SS (UTC)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatUtcSqlTimestamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ` +
    `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`
  );
}

/**
 * Resolve supported date ranges:
 * - "1d" / "1": last 1 day (24 hours)
 * - "7d" / "7": last 7 days
 * - "30d" / "30": last 30 days
 * - "last-month" / "last_month" / "last-calendar-month": previous full calendar month (UTC)
 */
export function resolveDateRange(
  rangeSpec: string | undefined,
  fromDate: string | undefined,
  toDate: string | undefined,
  now: Date = new Date()
): DateRangeBounds {
  if (fromDate || toDate) {
    if (!fromDate || !toDate) {
      throw new Error('Both --from and --to must be provided together (format: YYYY-MM-DD).');
    }
    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!isoDateRe.test(fromDate) || !isoDateRe.test(toDate)) {
      throw new Error('Invalid date format. Use YYYY-MM-DD for --from and --to.');
    }
    const start = new Date(`${fromDate}T00:00:00Z`);
    const endExclusive = new Date(`${toDate}T00:00:00Z`);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    if (Number.isNaN(start.getTime()) || Number.isNaN(endExclusive.getTime()) || start >= endExclusive) {
      throw new Error('--from must be on or before --to.');
    }
    return {
      label: `${fromDate} to ${toDate}`,
      startSql: formatUtcSqlTimestamp(start),
      endSql: formatUtcSqlTimestamp(endExclusive),
    };
  }

  const normalized = (rangeSpec ?? '30d').trim().toLowerCase();

  if (normalized === '1' || normalized === '1d') {
    const start = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
    return {
      label: 'last 1 day',
      startSql: formatUtcSqlTimestamp(start),
      endSql: formatUtcSqlTimestamp(new Date(now.getTime() + 1000)),
    };
  }

  if (normalized === '7' || normalized === '7d') {
    const start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    return {
      label: 'last 7 days',
      startSql: formatUtcSqlTimestamp(start),
      endSql: formatUtcSqlTimestamp(new Date(now.getTime() + 1000)),
    };
  }

  if (normalized === '30' || normalized === '30d') {
    const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    return {
      label: 'last 30 days',
      startSql: formatUtcSqlTimestamp(start),
      endSql: formatUtcSqlTimestamp(new Date(now.getTime() + 1000)),
    };
  }

  if (
    normalized === 'last-month' ||
    normalized === 'last_month' ||
    normalized === 'last-calendar-month'
  ) {
    const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
    const firstOfLastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1, 0, 0, 0));
    const monthLabel = `${firstOfLastMonth.getUTCFullYear()}-${pad2(firstOfLastMonth.getUTCMonth() + 1)}`;
    return {
      label: `last calendar month (${monthLabel})`,
      startSql: formatUtcSqlTimestamp(firstOfLastMonth),
      endSql: formatUtcSqlTimestamp(firstOfThisMonth),
    };
  }

  throw new Error(
    `Unsupported --range "${rangeSpec}". Supported values: 1d, 7d, 30d, last-month (or use --from YYYY-MM-DD --to YYYY-MM-DD).`
  );
}
