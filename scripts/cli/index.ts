#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { DEFAULT_DB_NAME, WranglerD1Executor, type DbTarget } from './db.ts';
import { deleteFamilyMember, listFamilyMembers } from './commands/family.ts';
import { deleteDevices, listDevices } from './commands/devices.ts';
import { exportTransactions, listVendors } from './commands/transactions.ts';

const HELP_TEXT = `
Village Payment System Admin CLI

Usage:
  bun run cli <group> <command> [args] [options]
  node scripts/cli/index.ts <group> <command> [args] [options]

Global Options:
  --remote               Query remote Cloudflare D1 database (default)
  --local                Query local Wrangler D1 database
  --db <name>            D1 database name (default: ${DEFAULT_DB_NAME})
  -h, --help             Show help

Commands:
  family list [--family <number>] [--format table|json]
      List family members, optionally filtered by family number.

  family delete <username> [--id <userId>] [-y|--yes] [--force]
      Delete a family member and their auth/push records (preserves transactions).
      Use --force to allow deleting the last admin of a family or a non-family user.

  devices list <username> [--format table|json]
      List all attached passkey devices for a username.

  devices delete <username> <deviceId> [-y|--yes] [--force]
  devices delete <username> --all [-y|--yes] [--force]
      Delete one or all attached passkey devices for a username.
      Use --force if removing the user's last remaining passkey.

  transactions vendors [--format table|json]
      List vendors with transaction counts and approved totals.

  transactions export [options]
      Export transactions filtered by vendor and date range.
      Options:
        --vendor <username|id>   Filter by vendor username or ID (omit for all vendors)
        --range <spec>           1d | 7d | 30d | last-month (default: 30d)
        --from <YYYY-MM-DD>      Custom start date (UTC, inclusive; requires --to)
        --to <YYYY-MM-DD>        Custom end date (UTC, inclusive; requires --from)
        --status <status>        all | approved | declined | pending | timeout (default: all)
        --format <fmt>           csv | json | table (default: csv)
        -o, --output <file>      Write output to file instead of stdout

Examples:
  bun run cli family list
  bun run cli family list --family 101
  bun run cli family delete alice
  bun run cli devices list alice
  bun run cli devices delete alice 42
  bun run cli devices delete alice --all --force
  bun run cli transactions vendors
  bun run cli transactions export --vendor bakery --range 7d -o bakery-7d.csv
  bun run cli transactions export --vendor bakery --range last-month -o bakery-last-month.csv
  bun run cli transactions export --range 1d --format table --local
`.trim();

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      remote: { type: 'boolean', default: false },
      local: { type: 'boolean', default: false },
      db: { type: 'string' },
      family: { type: 'string' },
      id: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      force: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      vendor: { type: 'string' },
      range: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      status: { type: 'string' },
      format: { type: 'string' },
      output: { type: 'string', short: 'o' },
    },
  });

  if (values.help || positionals.length === 0) {
    console.log(HELP_TEXT);
    return;
  }

  if (values.local && values.remote) {
    throw new Error('Cannot specify both --local and --remote.');
  }

  const target: DbTarget = values.local ? 'local' : 'remote';
  const db = new WranglerD1Executor({
    dbName: values.db ?? DEFAULT_DB_NAME,
    target,
  });

  const [group, command, ...rest] = positionals;

  if (group === 'family') {
    if (command === 'list') {
      const fmt = values.format as 'table' | 'json' | undefined;
      if (fmt && fmt !== 'table' && fmt !== 'json') {
        throw new Error('Invalid --format for family list. Use table or json.');
      }
      listFamilyMembers(db, {
        familyNumber: values.family ?? rest[0],
        format: fmt ?? 'table',
      });
      return;
    }

    if (command === 'delete') {
      await deleteFamilyMember(db, {
        username: rest[0],
        userId: values.id,
        yes: values.yes,
        force: values.force,
      });
      return;
    }

    throw new Error(`Unknown family command "${command ?? ''}". Use "list" or "delete".`);
  }

  if (group === 'devices') {
    if (command === 'list') {
      const username = rest[0];
      if (!username) {
        throw new Error('Usage: devices list <username> [--format table|json]');
      }
      const fmt = values.format as 'table' | 'json' | undefined;
      if (fmt && fmt !== 'table' && fmt !== 'json') {
        throw new Error('Invalid --format for devices list. Use table or json.');
      }
      listDevices(db, { username, format: fmt ?? 'table' });
      return;
    }

    if (command === 'delete') {
      const username = rest[0];
      if (!username) {
        throw new Error('Usage: devices delete <username> <deviceId|--all> [--yes] [--force]');
      }
      const rawDeviceId = rest[1];
      const deviceId = rawDeviceId !== undefined ? Number(rawDeviceId) : undefined;
      if (rawDeviceId !== undefined && (!Number.isInteger(deviceId) || deviceId! <= 0)) {
        throw new Error(`Invalid device ID "${rawDeviceId}". Expected a positive integer.`);
      }
      await deleteDevices(db, {
        username,
        deviceId,
        all: values.all,
        yes: values.yes,
        force: values.force,
      });
      return;
    }

    throw new Error(`Unknown devices command "${command ?? ''}". Use "list" or "delete".`);
  }

  if (group === 'transactions' || group === 'tx') {
    if (command === 'vendors') {
      const fmt = values.format as 'table' | 'json' | undefined;
      if (fmt && fmt !== 'table' && fmt !== 'json') {
        throw new Error('Invalid --format for transactions vendors. Use table or json.');
      }
      listVendors(db, { format: fmt ?? 'table' });
      return;
    }

    if (command === 'export') {
      exportTransactions(db, {
        vendor: values.vendor,
        range: values.range,
        from: values.from,
        to: values.to,
        status: values.status,
        format: (values.format as 'csv' | 'json' | 'table' | undefined) ?? 'csv',
        output: values.output,
      });
      return;
    }

    throw new Error(`Unknown transactions command "${command ?? ''}". Use "vendors" or "export".`);
  }

  throw new Error(
    `Unknown command group "${group}". Use "family", "devices", or "transactions". Run with --help for usage.`
  );
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exit(1);
});
