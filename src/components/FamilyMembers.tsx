import { useState, useEffect, useCallback } from 'react';

interface FamilyMember {
  id: string;
  username: string;
  is_admin: boolean;
  created_at: string | null;
}

interface FamilyMembersProps {
  refreshKey?: number;
  onPermissionsChanged?: () => void;
}

export function FamilyMembers({ refreshKey = 0, onPermissionsChanged }: FamilyMembersProps) {
  const [familyNumber, setFamilyNumber] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentUserIsAdmin, setCurrentUserIsAdmin] = useState(false);
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadMembers = useCallback(async () => {
    try {
      const res = await fetch('/api/family/members', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setFamilyNumber(data.family_number);
        setCurrentUserId(data.currentUserId);
        setCurrentUserIsAdmin(Boolean(data.currentUserIsAdmin));
        setMembers(data.members || []);
      }
    } catch (err) {
      console.error('Error loading family members:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMembers();
  }, [loadMembers, refreshKey]);

  const handleToggleAdmin = async (member: FamilyMember) => {
    setUpdatingId(member.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/family/members/${encodeURIComponent(member.id)}/admin`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ is_admin: !member.is_admin }),
      });
      const data = await res.json();
      if (res.ok) {
        setFeedback({
          type: 'success',
          text: `${member.username} is ${!member.is_admin ? 'now a family admin' : 'no longer an admin'}.`,
        });
        await loadMembers();
        onPermissionsChanged?.();
      } else {
        setFeedback({ type: 'error', text: data.error || 'Failed to update permissions' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error updating permissions' });
    } finally {
      setUpdatingId(null);
    }
  };

  if (loading) {
    return (
      <div className="bg-white p-6 rounded-lg shadow">
        <div className="text-sm text-gray-500">Loading family members...</div>
      </div>
    );
  }

  if (!familyNumber) {
    return null;
  }

  const adminCount = members.filter((m) => m.is_admin).length;

  return (
    <div className="bg-white p-6 rounded-lg shadow space-y-4">
      <div>
        <h2 className="text-xl font-semibold text-gray-900">
          Family Members ({members.length})
        </h2>
        <p className="text-sm text-gray-600 mt-1">
          Members of Family #{familyNumber}. Only admins can manage spending limits and member permissions.
        </p>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg text-sm ${
            feedback.type === 'success'
              ? 'bg-green-50 text-green-800 border border-green-200'
              : 'bg-red-50 text-red-800 border border-red-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="divide-y divide-gray-200 border-t">
        {members.map((member) => {
          const isSelf = member.id === currentUserId;
          const isLastAdmin = member.is_admin && adminCount <= 1;

          return (
            <div key={member.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="font-medium text-gray-900">{member.username}</span>
                {isSelf && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">
                    You
                  </span>
                )}
                <span
                  className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                    member.is_admin
                      ? 'bg-indigo-100 text-indigo-700'
                      : 'bg-gray-100 text-gray-600'
                  }`}
                >
                  {member.is_admin ? 'Admin' : 'Member'}
                </span>
              </div>

              {currentUserIsAdmin && (
                <button
                  type="button"
                  onClick={() => handleToggleAdmin(member)}
                  disabled={updatingId === member.id || isLastAdmin}
                  title={isLastAdmin ? 'A family must have at least one admin' : undefined}
                  className={`text-sm font-medium px-3 py-1 rounded-md border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    member.is_admin
                      ? 'text-red-700 border-red-200 hover:bg-red-50'
                      : 'text-indigo-700 border-indigo-200 hover:bg-indigo-50'
                  }`}
                >
                  {updatingId === member.id
                    ? 'Saving...'
                    : member.is_admin
                    ? 'Remove Admin'
                    : 'Make Admin'}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
