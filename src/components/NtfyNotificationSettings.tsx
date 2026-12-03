import { useState, useEffect } from 'react';
import { useAuth } from '../auth-context';

interface NtfyConfig {
  configured: boolean;
  family_number?: string;
  ntfyBaseUrl?: string;
  topic?: string;
  subscribeUrl?: string;
  deepLink?: string;
  message?: string;
}

export function NtfyNotificationSettings() {
  const { user } = useAuth();
  const [config, setConfig] = useState<NtfyConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<'topic' | 'url' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadConfig = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/notifications/ntfy', {
        credentials: 'include',
      });
      if (response.ok) {
        const data: NtfyConfig = await response.json();
        setConfig(data);
      } else {
        setFeedback({ type: 'error', text: 'Failed to load notification settings' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error loading notification settings' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user) {
      loadConfig();
    }
  }, [user]);

  const copyText = async (value: string, field: 'topic' | 'url') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(field);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setFeedback({ type: 'error', text: 'Failed to copy to clipboard' });
    }
  };

  const handleSendTest = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch('/api/notifications/test', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await response.json();
      if (response.ok) {
        setFeedback({ type: 'success', text: data.message || 'Test notification sent!' });
      } else {
        setFeedback({ type: 'error', text: data.error || 'Failed to send test notification' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error sending test notification' });
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerate = async () => {
    if (
      !window.confirm(
        'Regenerate your family ntfy topic? All family devices will need to subscribe to the new topic.'
      )
    ) {
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch('/api/notifications/ntfy/regenerate', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await response.json();
      if (response.ok) {
        setConfig(data);
        setFeedback({
          type: 'success',
          text: 'Topic regenerated! Re-subscribe on your family devices using the new topic.',
        });
      } else {
        setFeedback({ type: 'error', text: data.error || 'Failed to regenerate topic' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error regenerating topic' });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white p-6 rounded-lg shadow">
        <div className="animate-pulse space-y-3">
          <div className="h-6 bg-gray-200 rounded w-1/3" />
          <div className="h-4 bg-gray-200 rounded w-5/6" />
          <div className="h-4 bg-gray-200 rounded w-2/3" />
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white p-6 rounded-lg shadow">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-xl font-semibold text-gray-900">Approval Notifications (ntfy)</h3>
          <p className="text-sm text-gray-600 mt-1">
            Receive instant purchase approval requests with Approve / Decline buttons in the ntfy app.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg mb-4 text-sm ${
            feedback.type === 'success'
              ? 'bg-green-50 text-green-800 border border-green-200'
              : 'bg-red-50 text-red-800 border border-red-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {!config?.configured ? (
        <div className="bg-yellow-50 border border-yellow-200 p-4 rounded-lg text-sm text-yellow-800">
          {config?.message ||
            'Please save your Family Number and Surname above first to generate your private ntfy topic.'}
        </div>
      ) : (
        <div className="space-y-5">
          <div className="bg-blue-50 border border-blue-200 p-4 rounded-lg text-sm text-blue-900 space-y-2">
            <p className="font-medium">How to connect your phone (Android &amp; iOS):</p>
            <ol className="list-decimal list-inside space-y-1 text-blue-800">
              <li>
                Install the free <strong>ntfy</strong> app (App Store / Google Play / F-Droid).
              </li>
              <li>
                Tap <strong>Open in ntfy App</strong> below, or manually subscribe to the topic on
                server <code className="bg-blue-100 px-1 rounded">{config.ntfyBaseUrl}</code>.
              </li>
              <li>
                Share the same topic with other parents in Family #{config.family_number} so everyone
                receives approval requests.
              </li>
            </ol>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-gray-500 mb-1">
                Private Family Topic
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  readOnly
                  value={config.topic || ''}
                  className="flex-1 px-3 py-2 bg-gray-50 border border-gray-300 rounded-md font-mono text-sm text-gray-800"
                />
                <button
                  type="button"
                  onClick={() => config.topic && copyText(config.topic, 'topic')}
                  className="px-3 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-medium rounded-md transition-colors"
                >
                  {copied === 'topic' ? 'Copied!' : 'Copy'}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-gray-500 mb-1">
                Web / Subscription URL
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  readOnly
                  value={config.subscribeUrl || ''}
                  className="flex-1 px-3 py-2 bg-gray-50 border border-gray-300 rounded-md font-mono text-sm text-gray-800"
                />
                <button
                  type="button"
                  onClick={() => config.subscribeUrl && copyText(config.subscribeUrl, 'url')}
                  className="px-3 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 text-sm font-medium rounded-md transition-colors"
                >
                  {copied === 'url' ? 'Copied!' : 'Copy'}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 pt-2">
            {config.deepLink && (
              <a
                href={config.deepLink}
                className="inline-flex items-center px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-md transition-colors"
              >
                Open in ntfy App
              </a>
            )}
            {config.subscribeUrl && (
              <a
                href={config.subscribeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center px-4 py-2 bg-gray-700 hover:bg-gray-800 text-white text-sm font-medium rounded-md transition-colors"
              >
                Open in Browser
              </a>
            )}
            <button
              type="button"
              onClick={handleSendTest}
              disabled={busy}
              className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-green-400 text-white text-sm font-medium rounded-md transition-colors"
            >
              {busy ? 'Working...' : 'Send Test Notification'}
            </button>
            <button
              type="button"
              onClick={handleRegenerate}
              disabled={busy}
              className="px-4 py-2 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-sm font-medium rounded-md transition-colors"
            >
              Regenerate Topic
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
