import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveDateRange, sqlLiteral, type QueryExecutor } from './db.ts';
import { deleteFamilyMember, listFamilyMembers } from './commands/family.ts';
import { deleteDevices, listDevices } from './commands/devices.ts';
import { exportTransactions, listVendors } from './commands/transactions.ts';

class SqliteTestExecutor implements QueryExecutor {
  readonly db: Database;

  constructor() {
    this.db = new Database(':memory:');
    this.db.exec('PRAGMA foreign_keys = ON;');
    const migrationsDir = join(import.meta.dir, '../../migrations');
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8').trim();
      if (!sql) continue;
      // 0005 and 0011 both add new_user_id on one_time_links in legacy migration history
      try {
        this.db.exec(sql);
      } catch (err) {
        if (!String(err).includes('duplicate column name')) {
          throw new Error(`Migration ${file} failed: ${err}`);
        }
      }
    }
  }

  query<T = Record<string, unknown>>(sql: string): T[] {
    return this.db.query(sql).all() as T[];
  }

  execute(sql: string) {
    this.db.exec(sql);
    return { changes: this.db.query('SELECT changes() AS c').get() as unknown as number };
  }

  close() {
    this.db.close();
  }
}

function seedFixture(exec: SqliteTestExecutor) {
  exec.execute(`
    INSERT INTO users (id, username, family_number, surname, default_limit, is_admin, created_at) VALUES
      ('u-alice', 'alice', '101', 'Smith', 50, 1, '2026-10-01 10:00:00'),
      ('u-bob', 'bob', '101', 'Smith', 50, 0, '2026-10-02 10:00:00'),
      ('u-solo', 'solo', '202', 'Jones', 30, 1, '2026-10-03 10:00:00'),
      ('v-bakery', 'bakery', NULL, NULL, 20, 0, '2026-10-01 09:00:00'),
      ('v-cafe', 'cafe', NULL, NULL, 20, 0, '2026-10-01 09:00:00');

    INSERT INTO authenticators (id, user_id, credential_id, credential_public_key, counter, transports, device_name, created_at) VALUES
      (1, 'u-alice', 'cred-alice-phone', X'0102', 5, '["internal","hybrid"]', 'Alice iPhone', '2026-10-01 10:05:00'),
      (2, 'u-alice', 'cred-alice-laptop', X'0304', 2, '["internal"]', 'Alice MacBook', '2026-10-05 12:00:00'),
      (3, 'u-bob', 'cred-bob-phone', X'0506', 1, '["internal"]', 'Bob Pixel', '2026-10-02 10:05:00'),
      (4, 'u-solo', 'cred-solo-phone', X'0708', 0, '["internal"]', 'Solo Phone', '2026-10-03 10:05:00');

    INSERT INTO one_time_links (user_id, token, expires_at, used, purpose, new_user_id) VALUES
      ('u-alice', 'tok-1', 1900000000, 1, 'family_invite', 'u-bob');

    INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key) VALUES
      ('u-bob', 'https://push.example/bob', 'k1', 'a1');

    INSERT INTO family_ntfy_topics (family_number, topic) VALUES
      ('101', 'vpcs-101'),
      ('202', 'vpcs-202');

    INSERT INTO transactions (id, family_number, vendor_id, amount, description, created_at, approved_at, status, approved_by_user_id) VALUES
      (1, '101', 'v-bakery', 12.50, 'Fresh bread, rolls', '2026-12-14 08:00:00', '2026-12-14 08:00:00', 'approved', 'u-alice'),
      (2, '101', 'v-bakery', 45.00, 'Cake', '2026-12-10 15:00:00', '2026-12-10 15:01:00', 'approved', 'u-alice'),
      (3, '202', 'v-bakery', 80.00, 'Catering', '2026-11-15 11:00:00', '2026-11-15 11:02:00', 'approved', 'u-solo'),
      (4, '101', 'v-cafe', 18.00, 'Coffee', '2026-11-28 09:30:00', NULL, 'declined', NULL),
      (5, '202', 'v-bakery', 25.00, 'Old order', '2026-10-20 12:00:00', '2026-10-20 12:00:00', 'approved', 'u-solo');
  `);
}

describe('sqlLiteral & resolveDateRange', () => {
  test('escapes single quotes safely', () => {
    expect(sqlLiteral("o'reilly")).toBe("'o''reilly'");
    expect(sqlLiteral(null)).toBe('NULL');
    expect(sqlLiteral(42)).toBe('42');
  });

  test('computes 1d, 7d, 30d, and last-month bounds in UTC', () => {
    const now = new Date('2026-12-14T12:00:00Z');
    expect(resolveDateRange('1d', undefined, undefined, now).startSql).toBe('2026-12-13 12:00:00');
    expect(resolveDateRange('7d', undefined, undefined, now).startSql).toBe('2026-12-07 12:00:00');
    expect(resolveDateRange('30d', undefined, undefined, now).startSql).toBe('2026-11-14 12:00:00');

    const lastMonth = resolveDateRange('last-month', undefined, undefined, now);
    expect(lastMonth.startSql).toBe('2026-11-01 00:00:00');
    expect(lastMonth.endSql).toBe('2026-12-01 00:00:00');

    // January rollover -> December of previous year
    const jan = resolveDateRange('last-month', undefined, undefined, new Date('2026-01-05T00:00:00Z'));
    expect(jan.startSql).toBe('2025-12-01 00:00:00');
    expect(jan.endSql).toBe('2026-01-01 00:00:00');
  });
});

describe('CLI commands against real SQLite schema', () => {
  let exec: SqliteTestExecutor;

  beforeEach(() => {
    exec = new SqliteTestExecutor();
    seedFixture(exec);
  });

  afterEach(() => {
    exec.close();
  });

  test('family list returns family members (and filters by family number)', () => {
    const all = listFamilyMembers(exec, { format: 'json' });
    expect(all.map((u) => u.username)).toEqual(['alice', 'bob', 'solo']);

    const fam101 = listFamilyMembers(exec, { familyNumber: '101', format: 'json' });
    expect(fam101.map((u) => u.username)).toEqual(['alice', 'bob']);
    expect(fam101[0].device_count).toBe(2);
  });

  test('family delete removes member and related auth/push rows while preserving transactions', async () => {
    const res = await deleteFamilyMember(exec, { username: 'bob', yes: true });
    expect(res.deleted).toBe(true);

    const remaining = listFamilyMembers(exec, { familyNumber: '101', format: 'json' });
    expect(remaining.map((u) => u.username)).toEqual(['alice']);

    const bobDevices = exec.query('SELECT * FROM authenticators WHERE user_id = "u-bob"');
    expect(bobDevices).toHaveLength(0);

    const bobPush = exec.query('SELECT * FROM push_subscriptions WHERE user_id = "u-bob"');
    expect(bobPush).toHaveLength(0);

    // Transactions preserved
    const txs = exec.query('SELECT * FROM transactions WHERE family_number = "101"');
    expect(txs).toHaveLength(3);
  });

  test('family delete guards last admin unless --force is set', async () => {
    await expect(
      deleteFamilyMember(exec, { username: 'alice', yes: true })
    ).rejects.toThrow(/last admin/);

    const forced = await deleteFamilyMember(exec, {
      username: 'alice',
      yes: true,
      force: true,
    });
    expect(forced.deleted).toBe(true);
  });

  test('family delete cleans up family_ntfy_topics when last member is removed', async () => {
    const res = await deleteFamilyMember(exec, { username: 'solo', yes: true });
    expect(res.deleted).toBe(true);

    const topics = exec.query('SELECT * FROM family_ntfy_topics WHERE family_number = "202"');
    expect(topics).toHaveLength(0);
  });

  test('devices list and delete per username', async () => {
    const aliceDevices = listDevices(exec, { username: 'alice', format: 'json' });
    expect(aliceDevices).toHaveLength(2);

    // Delete one of two devices succeeds without --force
    const delOne = await deleteDevices(exec, {
      username: 'alice',
      deviceId: 2,
      yes: true,
    });
    expect(delOne.deletedCount).toBe(1);

    // Deleting last remaining device requires --force
    await expect(
      deleteDevices(exec, { username: 'alice', deviceId: 1, yes: true })
    ).rejects.toThrow(/Pass --force/);

    const delLast = await deleteDevices(exec, {
      username: 'alice',
      deviceId: 1,
      yes: true,
      force: true,
    });
    expect(delLast.deletedCount).toBe(1);
    expect(listDevices(exec, { username: 'alice', format: 'json' })).toHaveLength(0);
  });

  test('transactions vendors and export by vendor and date range', () => {
    const vendors = listVendors(exec, { format: 'json' });
    expect(vendors.map((v) => v.vendor_username)).toEqual(['bakery', 'cafe']);

    const now = new Date('2026-12-14T12:00:00Z');

    // Last 1 day for bakery -> tx 1 only
    const oneDay = exportTransactions(exec, {
      vendor: 'bakery',
      range: '1d',
      format: 'json',
      now,
    });
    expect(oneDay.rows.map((r) => r.id)).toEqual([1]);

    // Last 7 days for bakery -> tx 1, 2
    const sevenDays = exportTransactions(exec, {
      vendor: 'bakery',
      range: '7d',
      format: 'json',
      now,
    });
    expect(sevenDays.rows.map((r) => r.id)).toEqual([1, 2]);

    // Last 30 days for bakery -> tx 1, 2, 3
    const thirtyDays = exportTransactions(exec, {
      vendor: 'bakery',
      range: '30d',
      format: 'json',
      now,
    });
    expect(thirtyDays.rows.map((r) => r.id)).toEqual([1, 2, 3]);

    // Last calendar month (Nov 2026) for all vendors -> tx 4, 3
    const lastMonthAll = exportTransactions(exec, {
      range: 'last-month',
      format: 'json',
      now,
    });
    expect(lastMonthAll.rows.map((r) => r.id)).toEqual([4, 3]);

    // Last calendar month (Nov 2026) for bakery -> tx 3 only, written to CSV file
    const dir = mkdtempSync(join(tmpdir(), 'vpcs-cli-test-'));
    try {
      const outPath = join(dir, 'bakery-nov.csv');
      exportTransactions(exec, {
        vendor: 'bakery',
        range: 'last-month',
        format: 'csv',
        output: outPath,
        now,
      });
      const csv = readFileSync(outPath, 'utf8');
      expect(csv).toContain('id,created_at,vendor_id,vendor_username,family_number,surname,amount,status');
      expect(csv).toContain('3,2026-11-15 11:00:00,v-bakery,bakery,202,Jones,80.00,approved,Catering');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
