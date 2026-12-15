import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  formatCsv,
  formatTable,
  resolveDateRange,
  sqlLiteral,
  type QueryExecutor,
} from '../db.ts';

export interface VendorSummaryRow {
  vendor_id: string;
  vendor_username: string;
  transaction_count: number;
  approved_total: number;
  last_transaction_at: string | null;
}

export interface TransactionExportRow {
  id: number;
  created_at: string;
  vendor_id: string;
  vendor_username: string;
  family_number: string;
  surname: string | null;
  amount: number;
  status: string;
  description: string | null;
  approved_at: string | null;
  approved_by: string | null;
  declined_at: string | null;
  declined_by: string | null;
  decline_reason: string | null;
  timeout_occurred: number | null;
}

export interface ListVendorsOptions {
  format?: 'table' | 'json';
}

export interface ExportTransactionsOptions {
  vendor?: string;
  range?: string;
  from?: string;
  to?: string;
  status?: string;
  format?: 'csv' | 'json' | 'table';
  output?: string;
  now?: Date;
}

const VALID_STATUSES = new Set(['all', 'approved', 'declined', 'pending', 'timeout']);

export function listVendors(
  db: QueryExecutor,
  options: ListVendorsOptions = {}
): VendorSummaryRow[] {
  const rows = db.query<VendorSummaryRow>(
    `SELECT
       t.vendor_id,
       COALESCE(u.username, '(unknown)') AS vendor_username,
       COUNT(*) AS transaction_count,
       ROUND(COALESCE(SUM(CASE WHEN t.status = 'approved' THEN t.amount ELSE 0 END), 0), 2) AS approved_total,
       MAX(t.created_at) AS last_transaction_at
     FROM transactions t
     LEFT JOIN users u ON t.vendor_id = u.id
     GROUP BY t.vendor_id
     ORDER BY vendor_username ASC`
  );

  if (options.format === 'json') {
    console.log(JSON.stringify(rows, null, 2));
    return rows;
  }

  if (rows.length === 0) {
    console.log('No vendors with transactions found.');
    return rows;
  }

  console.log(
    formatTable(
      ['Vendor Username', 'Vendor ID', 'Transactions', 'Approved Total', 'Last Transaction'],
      rows.map((r) => [
        r.vendor_username,
        r.vendor_id,
        r.transaction_count,
        Number(r.approved_total).toFixed(2),
        r.last_transaction_at ?? '-',
      ])
    )
  );

  return rows;
}

interface VendorLookupRow {
  id: string;
  username: string;
}

export function exportTransactions(
  db: QueryExecutor,
  options: ExportTransactionsOptions = {}
): { rows: TransactionExportRow[]; outputText: string } {
  const format = options.format ?? 'csv';
  if (format !== 'csv' && format !== 'json' && format !== 'table') {
    throw new Error(`Unsupported --format "${format}". Use csv, json, or table.`);
  }

  const status = (options.status ?? 'all').trim().toLowerCase();
  if (!VALID_STATUSES.has(status)) {
    throw new Error(
      `Unsupported --status "${options.status}". Use all, approved, declined, pending, or timeout.`
    );
  }

  const bounds = resolveDateRange(options.range, options.from, options.to, options.now);

  const conditions: string[] = [
    `t.created_at >= ${sqlLiteral(bounds.startSql)}`,
    `t.created_at < ${sqlLiteral(bounds.endSql)}`,
  ];

  let resolvedVendorLabel = 'all vendors';
  if (options.vendor) {
    const matchedVendors = db.query<VendorLookupRow>(
      `SELECT id, username
       FROM users
       WHERE username = ${sqlLiteral(options.vendor)} OR id = ${sqlLiteral(options.vendor)}
       LIMIT 1`
    );

    if (!matchedVendors[0]) {
      // Allow querying directly by vendor_id even if the user row was previously deleted
      const txMatch = db.query<{ vendor_id: string }>(
        `SELECT DISTINCT vendor_id FROM transactions WHERE vendor_id = ${sqlLiteral(options.vendor)} LIMIT 1`
      );
      if (!txMatch[0]) {
        throw new Error(
          `Vendor "${options.vendor}" not found. Run "transactions vendors" to see available vendors.`
        );
      }
      conditions.push(`t.vendor_id = ${sqlLiteral(options.vendor)}`);
      resolvedVendorLabel = options.vendor;
    } else {
      conditions.push(`t.vendor_id = ${sqlLiteral(matchedVendors[0].id)}`);
      resolvedVendorLabel = `${matchedVendors[0].username} (${matchedVendors[0].id})`;
    }
  }

  if (status !== 'all') {
    conditions.push(`t.status = ${sqlLiteral(status)}`);
  }

  const sql = `
    WITH family_surnames AS (
      SELECT family_number, MIN(surname) AS surname
      FROM users
      WHERE family_number IS NOT NULL
      GROUP BY family_number
    )
    SELECT
      t.id,
      t.created_at,
      t.vendor_id,
      COALESCE(v.username, 'Unknown Vendor') AS vendor_username,
      t.family_number,
      fs.surname,
      t.amount,
      t.status,
      t.description,
      t.approved_at,
      ap.username AS approved_by,
      t.declined_at,
      dc.username AS declined_by,
      t.decline_reason,
      t.timeout_occurred
    FROM transactions t
    LEFT JOIN users v ON t.vendor_id = v.id
    LEFT JOIN family_surnames fs ON t.family_number = fs.family_number
    LEFT JOIN users ap ON t.approved_by_user_id = ap.id
    LEFT JOIN users dc ON t.declined_by_user_id = dc.id
    WHERE ${conditions.join(' AND ')}
    ORDER BY t.created_at DESC, t.id DESC
  `.trim();

  const rows = db.query<TransactionExportRow>(sql);

  let outputText: string;
  if (format === 'json') {
    outputText = JSON.stringify(
      {
        meta: {
          vendor: resolvedVendorLabel,
          range: bounds.label,
          start_utc: bounds.startSql,
          end_utc: bounds.endSql,
          status,
          count: rows.length,
        },
        transactions: rows,
      },
      null,
      2
    ) + '\n';
  } else if (format === 'table') {
    if (rows.length === 0) {
      outputText = 'No transactions matched the filter.\n';
    } else {
      outputText =
        formatTable(
          ['ID', 'Created (UTC)', 'Vendor', 'Family #', 'Surname', 'Amount', 'Status', 'Description'],
          rows.map((r) => [
            r.id,
            r.created_at,
            r.vendor_username,
            r.family_number,
            r.surname ?? '-',
            Number(r.amount).toFixed(2),
            r.status,
            r.description ?? '',
          ])
        ) + '\n';
    }
  } else {
    const headers = [
      'id',
      'created_at',
      'vendor_id',
      'vendor_username',
      'family_number',
      'surname',
      'amount',
      'status',
      'description',
      'approved_at',
      'approved_by',
      'declined_at',
      'declined_by',
      'decline_reason',
      'timeout_occurred',
    ];
    outputText = formatCsv(
      headers,
      rows.map((r) => [
        r.id,
        r.created_at,
        r.vendor_id,
        r.vendor_username,
        r.family_number,
        r.surname ?? '',
        Number(r.amount).toFixed(2),
        r.status,
        r.description ?? '',
        r.approved_at ?? '',
        r.approved_by ?? '',
        r.declined_at ?? '',
        r.declined_by ?? '',
        r.decline_reason ?? '',
        r.timeout_occurred ? 'true' : 'false',
      ])
    );
  }

  if (options.output) {
    mkdirSync(dirname(options.output), { recursive: true });
    writeFileSync(options.output, outputText, 'utf8');
  } else {
    process.stdout.write(outputText);
  }

  const approvedTotal = rows
    .filter((r) => r.status === 'approved')
    .reduce((sum, r) => sum + Number(r.amount), 0);

  console.error(
    `Exported ${rows.length} transaction(s) | Approved total: ${approvedTotal.toFixed(2)} | Vendor: ${resolvedVendorLabel} | Range: ${bounds.label} (${bounds.startSql} to ${bounds.endSql} UTC)` +
      (options.output ? ` -> ${options.output}` : '')
  );

  return { rows, outputText };
}
