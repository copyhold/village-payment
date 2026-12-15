import {
  confirmPrompt,
  formatTable,
  sqlLiteral,
  type QueryExecutor,
} from '../db.ts';

export interface DeviceRow {
  id: number;
  user_id: string;
  device_name: string | null;
  transports: string | null;
  counter: number;
  credential_id: string;
  created_at: string | null;
}

interface UserRow {
  id: string;
  username: string;
  family_number: string | null;
}

export interface ListDevicesOptions {
  username: string;
  format?: 'table' | 'json';
}

export interface DeleteDeviceOptions {
  username: string;
  deviceId?: number;
  all?: boolean;
  yes?: boolean;
  force?: boolean;
}

function findUserByUsername(db: QueryExecutor, username: string): UserRow {
  const rows = db.query<UserRow>(
    `SELECT id, username, family_number FROM users WHERE username = ${sqlLiteral(username)} LIMIT 1`
  );
  if (!rows[0]) {
    throw new Error(`User "${username}" not found.`);
  }
  return rows[0];
}

function formatTransports(raw: string | null): string {
  if (!raw) return '-';
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.join(', ') || '-';
  } catch {
    // Fall through to raw string
  }
  return raw;
}

function truncateCredential(id: string): string {
  if (id.length <= 18) return id;
  return `${id.slice(0, 10)}...${id.slice(-6)}`;
}

export function listDevices(
  db: QueryExecutor,
  options: ListDevicesOptions
): DeviceRow[] {
  const user = findUserByUsername(db, options.username);
  const devices = db.query<DeviceRow>(
    `SELECT id, user_id, device_name, transports, counter, credential_id, created_at
     FROM authenticators
     WHERE user_id = ${sqlLiteral(user.id)}
     ORDER BY id ASC`
  );

  if (options.format === 'json') {
    console.log(
      JSON.stringify(
        {
          username: user.username,
          user_id: user.id,
          family_number: user.family_number,
          devices: devices.map((d) => ({
            ...d,
            device_name: d.device_name || 'Passkey Device',
            transports: (() => {
              try {
                return d.transports ? JSON.parse(d.transports) : [];
              } catch {
                return [];
              }
            })(),
          })),
        },
        null,
        2
      )
    );
    return devices;
  }

  if (devices.length === 0) {
    console.log(`No attached devices found for user "${user.username}".`);
    return devices;
  }

  console.log(`Attached devices for "${user.username}" (user_id: ${user.id}):\n`);
  console.log(
    formatTable(
      ['Device ID', 'Device Name', 'Transports', 'Counter', 'Credential ID', 'Created At'],
      devices.map((d) => [
        d.id,
        d.device_name || 'Passkey Device',
        formatTransports(d.transports),
        d.counter,
        truncateCredential(d.credential_id),
        d.created_at ?? '-',
      ])
    )
  );

  return devices;
}

export async function deleteDevices(
  db: QueryExecutor,
  options: DeleteDeviceOptions
): Promise<{ deletedCount: number }> {
  const user = findUserByUsername(db, options.username);

  if (!options.all && (options.deviceId === undefined || !Number.isInteger(options.deviceId) || options.deviceId <= 0)) {
    throw new Error('Provide a positive numeric <deviceId> or pass --all.');
  }

  const devices = db.query<DeviceRow>(
    `SELECT id, user_id, device_name, transports, counter, credential_id, created_at
     FROM authenticators
     WHERE user_id = ${sqlLiteral(user.id)}
     ORDER BY id ASC`
  );

  if (devices.length === 0) {
    console.log(`No attached devices found for user "${user.username}".`);
    return { deletedCount: 0 };
  }

  const targets = options.all
    ? devices
    : devices.filter((d) => d.id === options.deviceId);

  if (targets.length === 0) {
    throw new Error(
      `Device ID ${options.deviceId} is not attached to user "${user.username}".`
    );
  }

  const removesAll = targets.length >= devices.length;
  if (removesAll && !options.force) {
    throw new Error(
      `This will remove all remaining passkey device(s) for "${user.username}", locking them out until a new device is linked. Pass --force to allow.`
    );
  }

  console.error(
    `About to delete ${targets.length} device(s) from user "${user.username}":`
  );
  for (const d of targets) {
    console.error(
      `  - ID ${d.id}: ${d.device_name || 'Passkey Device'} (${formatTransports(d.transports)}, credential ${truncateCredential(d.credential_id)})`
    );
  }
  if (removesAll) {
    console.error('  WARNING: User will have 0 passkey devices remaining.');
  }

  const confirmed = await confirmPrompt(
    `Proceed with deleting ${targets.length} device(s)?`,
    Boolean(options.yes)
  );
  if (!confirmed) {
    console.error('Cancelled.');
    return { deletedCount: 0 };
  }

  if (options.all) {
    db.execute(
      `DELETE FROM authenticators WHERE user_id = ${sqlLiteral(user.id)};`
    );
  } else {
    db.execute(
      `DELETE FROM authenticators WHERE id = ${sqlLiteral(options.deviceId!)} AND user_id = ${sqlLiteral(user.id)};`
    );
  }

  console.log(
    `Deleted ${targets.length} device(s) from user "${user.username}".`
  );
  return { deletedCount: targets.length };
}
