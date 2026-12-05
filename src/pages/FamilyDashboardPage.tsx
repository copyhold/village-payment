import { useState, useEffect, useCallback } from 'react';
import { Link } from '@tanstack/react-router';
import { useAuth } from '../auth-context';

interface PendingTx {
  id: number;
  amount: number;
  description: string | null;
  created_at: string;
  approval_timeout_at: string | null;
  vendor_name: string;
}

interface FamilyTx {
  id: number;
  amount: number;
  description: string | null;
  status: 'pending' | 'approved' | 'declined' | 'timeout';
  created_at: string;
  timeout_occurred: number | boolean;
  decline_reason: string | null;
  vendor_name: string;
}

interface VendorLimit {
  id: number;
  vendor_id: string;
  vendor_name: string;
  limit_amount: number;
}

interface VendorOption {
  id: string;
  username: string;
}

export function FamilyDashboardPage() {
  const { user, loading: authLoading } = useAuth();
  const [familyNumber, setFamilyNumber] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingTx[]>([]);
  const [transactions, setTransactions] = useState<FamilyTx[]>([]);
  const [summary, setSummary] = useState({ monthlyTotal: 0, monthlyCount: 0, pendingCount: 0 });
  const [vendorLimits, setVendorLimits] = useState<VendorLimit[]>([]);
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [limitAmount, setLimitAmount] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyTxId, setBusyTxId] = useState<number | null>(null);
  const [savingLimit, setSavingLimit] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      const [pendingRes, txRes, limitsRes] = await Promise.all([
        fetch('/api/family/pending', { credentials: 'include' }),
        fetch('/api/family/transactions', { credentials: 'include' }),
        fetch('/api/family/vendor-limits', { credentials: 'include' }),
      ]);

      if (pendingRes.ok) {
        const pData = await pendingRes.json();
        setFamilyNumber(pData.family_number);
        setPending(pData.pending || []);
      }

      if (txRes.ok) {
        const tData = await txRes.json();
        setTransactions(tData.transactions || []);
        if (tData.summary) setSummary(tData.summary);
      }

      if (limitsRes.ok) {
        const lData = await limitsRes.json();
        setVendorLimits(lData.limits || []);
        setVendors(lData.vendors || []);
        setIsAdmin(Boolean(lData.is_admin));
      }
    } catch (err) {
      console.error('Error loading dashboard:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    loadDashboard();
    const interval = setInterval(loadDashboard, 10000);
    return () => clearInterval(interval);
  }, [user, loadDashboard]);

  const handleRespond = async (txId: number, action: 'approve' | 'decline') => {
    setBusyTxId(txId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/approvals/${txId}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action,
          reason: action === 'decline' ? 'Declined from dashboard' : null,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setFeedback({ type: 'success', text: data.message || `Transaction ${action}d` });
        await loadDashboard();
      } else {
        setFeedback({ type: 'error', text: data.error || 'Failed to respond to transaction' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error responding to transaction' });
    } finally {
      setBusyTxId(null);
    }
  };

  const handleSaveVendorLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(limitAmount);
    if (!selectedVendorId || Number.isNaN(parsed) || parsed < 0) return;

    setSavingLimit(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/family/vendor-limits', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ vendor_id: selectedVendorId, limit_amount: parsed }),
      });
      if (res.ok) {
        setSelectedVendorId('');
        setLimitAmount('');
        setFeedback({ type: 'success', text: 'Vendor limit saved.' });
        await loadDashboard();
      } else {
        const data = await res.json();
        setFeedback({ type: 'error', text: data.error || 'Failed to save vendor limit' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error saving vendor limit' });
    } finally {
      setSavingLimit(false);
    }
  };

  const handleDeleteVendorLimit = async (vendorId: string) => {
    setFeedback(null);
    try {
      const res = await fetch(`/api/family/vendor-limits/${encodeURIComponent(vendorId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        setFeedback({ type: 'success', text: 'Vendor limit removed.' });
        await loadDashboard();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Failed to remove vendor limit' });
    }
  };

  if (authLoading || (user && loading)) {
    return (
      <div className="flex justify-center py-12">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-indigo-600" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-2xl mx-auto p-6 mt-8 bg-white rounded-lg shadow text-center">
        <h2 className="text-xl font-semibold text-gray-900 mb-2">Authentication Required</h2>
        <p className="text-gray-600 mb-4">Please log in to view your Family Dashboard.</p>
        <Link
          to="/user"
          className="inline-block bg-indigo-600 hover:bg-indigo-700 text-white font-medium py-2 px-4 rounded-md"
        >
          Go to Login
        </Link>
      </div>
    );
  }

  if (!familyNumber) {
    return (
      <div className="max-w-2xl mx-auto p-6 mt-8 bg-white rounded-lg shadow text-center">
        <h2 className="text-xl font-semibold text-gray-900 mb-2">Family Setup Needed</h2>
        <p className="text-gray-600 mb-4">
          Set your family number and surname in your profile to monitor spending and approve purchases.
        </p>
        <Link
          to="/user"
          className="inline-block bg-indigo-600 hover:bg-indigo-700 text-white font-medium py-2 px-4 rounded-md"
        >
          Configure Profile
        </Link>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Family Dashboard</h1>
          <p className="text-gray-600">Family #{familyNumber} — Approvals, history &amp; limits</p>
        </div>
        <button
          onClick={loadDashboard}
          className="px-4 py-2 bg-white border border-gray-300 hover:bg-gray-50 rounded-md text-sm font-medium text-gray-700"
        >
          Refresh
        </button>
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

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white p-5 rounded-lg shadow">
          <div className="text-sm text-gray-500">Approved This Month</div>
          <div className="text-2xl font-bold text-gray-900 mt-1">
            ₪{summary.monthlyTotal.toFixed(2)}
          </div>
        </div>
        <div className="bg-white p-5 rounded-lg shadow">
          <div className="text-sm text-gray-500">Purchases This Month</div>
          <div className="text-2xl font-bold text-gray-900 mt-1">{summary.monthlyCount}</div>
        </div>
        <div className="bg-white p-5 rounded-lg shadow">
          <div className="text-sm text-gray-500">Pending Approvals</div>
          <div
            className={`text-2xl font-bold mt-1 ${
              summary.pendingCount > 0 ? 'text-amber-600' : 'text-green-600'
            }`}
          >
            {summary.pendingCount}
          </div>
        </div>
      </div>

      {/* Pending Approvals */}
      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Pending Approvals</h2>
        {pending.length === 0 ? (
          <p className="text-sm text-gray-500">No pending approval requests right now.</p>
        ) : (
          <div className="space-y-3">
            {pending.map((tx) => (
              <div
                key={tx.id}
                className="flex flex-wrap items-center justify-between gap-4 p-4 bg-amber-50 border border-amber-200 rounded-lg"
              >
                <div>
                  <div className="font-semibold text-gray-900">
                    ₪{Number(tx.amount).toFixed(2)} — {tx.vendor_name}
                  </div>
                  {tx.description && (
                    <div className="text-sm text-gray-700 mt-0.5">{tx.description}</div>
                  )}
                  <div className="text-xs text-gray-500 mt-1">
                    Requested: {new Date(tx.created_at + 'Z').toLocaleString()}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleRespond(tx.id, 'approve')}
                    disabled={busyTxId === tx.id}
                    className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-green-400 text-white text-sm font-medium rounded-md"
                  >
                    Approve
                  </button>
                  <button
                    onClick={() => handleRespond(tx.id, 'decline')}
                    disabled={busyTxId === tx.id}
                    className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-red-400 text-white text-sm font-medium rounded-md"
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Vendor-Specific Limits */}
      <div className="bg-white p-6 rounded-lg shadow space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">Vendor-Specific Limits</h2>
          <p className="text-sm text-gray-600">
            {isAdmin
              ? 'Override your default family limit for specific vendors (set to 0 to always require approval).'
              : 'Custom limits configured by your family admins (read-only).'}
          </p>
        </div>

        {isAdmin && (
          vendors.length === 0 ? (
            <p className="text-sm text-gray-500">
              Vendors will appear here once your family makes a purchase from them.
            </p>
          ) : (
            <form onSubmit={handleSaveVendorLimit} className="flex flex-wrap gap-3 items-end">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-sm font-medium text-gray-700 mb-1">Vendor</label>
                <select
                  value={selectedVendorId}
                  onChange={(e) => setSelectedVendorId(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-gray-300 rounded-md"
                >
                  <option value="">Select a vendor...</option>
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.username}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-40">
                <label className="block text-sm font-medium text-gray-700 mb-1">Limit (₪)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={limitAmount}
                  onChange={(e) => setLimitAmount(e.target.value)}
                  placeholder="20.00"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md"
                />
              </div>
              <button
                type="submit"
                disabled={savingLimit}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white text-sm font-medium rounded-md"
              >
                {savingLimit ? 'Saving...' : 'Save Limit'}
              </button>
            </form>
          )
        )}

        {vendorLimits.length === 0 ? (
          <p className="text-sm text-gray-500">No vendor-specific limits set.</p>
        ) : (
          <div className="divide-y divide-gray-200 border-t pt-2">
            {vendorLimits.map((vl) => (
              <div key={vl.id} className="py-2.5 flex items-center justify-between">
                <div>
                  <span className="font-medium text-gray-900">{vl.vendor_name}</span>
                  <span className="ml-3 text-sm text-gray-600">
                    ₪{Number(vl.limit_amount).toFixed(2)}
                  </span>
                </div>
                {isAdmin && (
                  <button
                    onClick={() => handleDeleteVendorLimit(vl.vendor_id)}
                    className="text-sm text-red-600 hover:text-red-800 font-medium"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Transaction History */}
      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Transaction History</h2>
        {transactions.length === 0 ? (
          <p className="text-sm text-gray-500">No transactions yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Date
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Vendor
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Description
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Amount
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td className="px-3 py-3 whitespace-nowrap text-gray-600">
                      {new Date(tx.created_at + 'Z').toLocaleString()}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap font-medium text-gray-900">
                      {tx.vendor_name}
                    </td>
                    <td className="px-3 py-3 text-gray-600">{tx.description || '—'}</td>
                    <td className="px-3 py-3 whitespace-nowrap font-medium text-gray-900">
                      ₪{Number(tx.amount).toFixed(2)}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 text-xs font-semibold rounded-full ${
                          tx.status === 'approved'
                            ? 'bg-green-100 text-green-700'
                            : tx.status === 'declined'
                            ? 'bg-red-100 text-red-700'
                            : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {tx.status === 'approved' && tx.timeout_occurred
                          ? 'auto-approved (timeout)'
                          : tx.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
