import {
  confirmPrompt,
  formatTable,
  sqlLiteral,
  type QueryExecutor,
} from '../db.ts';

export interface FamilyMemberRow {
  id: string;
  username: string;
  family_number: string | null;
  surname: string | null;
  is_admin: number;
  device_count: number;
  created_at: string | null;
}

export interface ListFamilyMembersOptions {
  familyNumber?: string;
  format?: 'table' | 'json';
}

export interface DeleteFamilyMemberOptions {
  username?: string;
  userId?: string;
  yes?: boolean;
  force?: boolean;
}

export function listFamilyMembers(
  db: QueryExecutor,
  options: ListFamilyMembersOptions = {}
): FamilyMemberRow[] {
  const whereClause = options.familyNumber
    ? `WHERE u.family_number = ${sqlLiteral(options.familyNumber)}`
    : `WHERE u.family_number IS NOT NULL`;

  const sql = `
    SELECT
      u.id,
      u.username,
      u.family_number,
      u.surname,
      COALESCE(u.is_admin, 0) AS is_admin,
      (SELECT COUNT(*) FROM authenticators a WHERE a.user_id = u.id) AS device_count,
      u.created_at
    FROM users u
    ${whereClause}
    ORDER BY u.family_number ASC, u.is_admin DESC, u.username ASC
  `.trim();

  const rows = db.query<FamilyMemberRow>(sql);

  if (options.format === 'json') {
    console.log(JSON.stringify(rows, null, 2));
    return rows;
  }

  if (rows.length === 0) {
    console.log(
      options.familyNumber
        ? `No members found for family #${options.familyNumber}.`
        : 'No family members found.'
    );
    return rows;
  }

  console.log(
    formatTable(
      ['Family #', 'Surname', 'Username', 'Admin', 'Devices', 'User ID', 'Created At'],
      rows.map((r) => [
        r.family_number ?? '-',
        r.surname ?? '-',
        r.username,
        r.is_admin ? 'yes' : 'no',
        r.device_count,
        r.id,
        r.created_at ?? '-',
      ])
    )
  );

  return rows;
}

interface UserLookupRow {
  id: string;
  username: string;
  family_number: string | null;
  surname: string | null;
  is_admin: number;
}

interface CountRow {
  count: number;
}

export async function deleteFamilyMember(
  db: QueryExecutor,
  options: DeleteFamilyMemberOptions
): Promise<{ deleted: boolean; user?: UserLookupRow }> {
  if (!options.username && !options.userId) {
    throw new Error('Specify a username (positional argument) or --id <userId>.');
  }

  const lookupCondition = options.userId
    ? `id = ${sqlLiteral(options.userId)}`
    : `username = ${sqlLiteral(options.username!)}`;

  const users = db.query<UserLookupRow>(
    `SELECT id, username, family_number, surname, COALESCE(is_admin, 0) AS is_admin
     FROM users
     WHERE ${lookupCondition}
     LIMIT 1`
  );

  const user = users[0];
  if (!user) {
    const target = options.userId ? `id "${options.userId}"` : `username "${options.username}"`;
    throw new Error(`User not found with ${target}.`);
  }

  if (!user.family_number && !options.force) {
    throw new Error(
      `User "${user.username}" has no family_number (may be a vendor or unassigned account). Pass --force to delete anyway.`
    );
  }

  const deviceCount =
    db.query<CountRow>(
      `SELECT COUNT(*) AS count FROM authenticators WHERE user_id = ${sqlLiteral(user.id)}`
    )[0]?.count ?? 0;

  let remainingMembers = 0;
  if (user.family_number) {
    const otherMembers =
      db.query<CountRow>(
        `SELECT COUNT(*) AS count FROM users
         WHERE family_number = ${sqlLiteral(user.family_number)}
           AND id != ${sqlLiteral(user.id)}`
      )[0]?.count ?? 0;
    remainingMembers = otherMembers;

    if (user.is_admin && otherMembers > 0) {
      const otherAdmins =
        db.query<CountRow>(
          `SELECT COUNT(*) AS count FROM users
           WHERE family_number = ${sqlLiteral(user.family_number)}
             AND id != ${sqlLiteral(user.id)}
             AND is_admin = 1`
        )[0]?.count ?? 0;

      if (otherAdmins === 0 && !options.force) {
        throw new Error(
          `User "${user.username}" is the last admin of family #${user.family_number} (${otherMembers} other member(s) remain). Promote another member first or pass --force.`
        );
      }
    }
  }

  console.error(
    [
      `About to delete family member:`,
      `  Username:      ${user.username}`,
      `  User ID:       ${user.id}`,
      `  Family:        ${user.family_number ?? '(none)'} ${user.surname ? `(${user.surname})` : ''}`.trimEnd(),
      `  Admin:         ${user.is_admin ? 'yes' : 'no'}`,
      `  Devices:       ${deviceCount} passkey(s) will be removed`,
      `  Transactions:  historical transactions will be preserved`,
      user.family_number && remainingMembers === 0
        ? `  Note:          This is the last member of family #${user.family_number}.`
        : null,
    ]
      .filter(Boolean)
      .join('\n')
  );

  const confirmed = await confirmPrompt(
    `Delete user "${user.username}"?`,
    Boolean(options.yes)
  );
  if (!confirmed) {
    console.error('Cancelled.');
    return { deleted: false, user };
  }

  const uid = sqlLiteral(user.id);
  const statements = [
    `DELETE FROM authenticators WHERE user_id = ${uid};`,
    `DELETE FROM one_time_links WHERE user_id = ${uid} OR new_user_id = ${uid};`,
    `DELETE FROM push_subscriptions WHERE user_id = ${uid};`,
    `DELETE FROM push_notification_settings WHERE user_id = ${uid};`,
    `DELETE FROM vendor_limits WHERE vendor_id = ${uid};`,
    `DELETE FROM vendor_surname_cache WHERE vendor_id = ${uid};`,
    `DELETE FROM users WHERE id = ${uid};`,
  ];

  if (user.family_number && remainingMembers === 0) {
    statements.push(
      `DELETE FROM family_ntfy_topics WHERE family_number = ${sqlLiteral(user.family_number)};`
    );
  }

  db.execute(statements.join('\n'));
  console.log(`Deleted family member "${user.username}" (${user.id}).`);
  return { deleted: true, user };
}
