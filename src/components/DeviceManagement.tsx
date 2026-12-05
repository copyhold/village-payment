import { useState, useEffect, useCallback } from 'react';
import { QRCodeSVG } from 'qrcode.react';

interface DeviceRecord {
  id: number;
  device_name: string;
  transports: string[];
  created_at: string | null;
}

export function DeviceManagement() {
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [creatingLink, setCreatingLink] = useState(false);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadDevices = useCallback(async () => {
    try {
      const res = await fetch('/api/devices', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setDevices(data.devices || []);
      }
    } catch (err) {
      console.error('Error loading devices:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  const handleCreateLink = async () => {
    setCreatingLink(true);
    setFeedback(null);
    setCopied(false);
    try {
      const res = await fetch('/api/device-link/create', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (res.ok) {
        setLinkUrl(data.linkUrl);
        setExpiresAt(data.expiresAt);
      } else {
        setFeedback({ type: 'error', text: data.error || 'Failed to generate device link' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error generating device link' });
    } finally {
      setCreatingLink(false);
    }
  };

  const handleCopy = async () => {
    if (!linkUrl) return;
    try {
      await navigator.clipboard.writeText(linkUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setFeedback({ type: 'error', text: 'Failed to copy link' });
    }
  };

  const handleRemove = async (id: number) => {
    if (!window.confirm('Remove this passkey device from your account?')) return;
    setRemovingId(id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/devices/${id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (res.ok) {
        setFeedback({ type: 'success', text: 'Device removed.' });
        await loadDevices();
      } else {
        setFeedback({ type: 'error', text: data.error || 'Failed to remove device' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error removing device' });
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="bg-white p-6 rounded-lg shadow space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">Your Passkey Devices</h2>
          <p className="text-sm text-gray-600 mt-1">
            Link another phone, tablet, or laptop to log into this same account with its own passkey.
          </p>
        </div>
        <button
          type="button"
          onClick={handleCreateLink}
          disabled={creatingLink}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white text-sm font-medium rounded-md transition-colors"
        >
          {creatingLink ? 'Generating...' : 'Link Another Device'}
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

      {linkUrl && (
        <div className="p-4 bg-indigo-50 border border-indigo-200 rounded-lg">
          <div className="flex flex-col sm:flex-row items-center gap-5">
            <div className="bg-white p-2 rounded-lg border border-indigo-200 shadow-sm shrink-0">
              <QRCodeSVG value={linkUrl} size={168} level="M" includeMargin />
            </div>
            <div className="flex-1 w-full space-y-2">
              <div className="text-sm font-medium text-indigo-900">
                One-time device link (expires at{' '}
                {expiresAt ? new Date(expiresAt * 1000).toLocaleTimeString() : 'in 10 min'}):
              </div>
              <p className="text-xs text-indigo-700">
                Scan this QR code with your other phone&apos;s camera, or copy and open the link in
                the browser to register a passkey and sign in automatically.
              </p>
              <div className="flex gap-2 pt-1">
                <input
                  type="text"
                  readOnly
                  value={linkUrl}
                  className="flex-1 min-w-0 px-3 py-2 bg-white border border-indigo-300 rounded-md font-mono text-xs text-gray-800"
                />
                <button
                  type="button"
                  onClick={handleCopy}
                  className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-md shrink-0"
                >
                  {copied ? 'Copied!' : 'Copy'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-gray-500">Loading devices...</div>
      ) : devices.length === 0 ? (
        <div className="text-sm text-gray-500">No passkey devices registered.</div>
      ) : (
        <div className="divide-y divide-gray-200 border-t">
          {devices.map((device) => (
            <div key={device.id} className="py-3 flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-gray-900">{device.device_name}</div>
                <div className="text-xs text-gray-500">
                  {device.created_at
                    ? `Added ${new Date(device.created_at + 'Z').toLocaleString()}`
                    : 'Registered passkey'}
                  {device.transports.length > 0 && ` • ${device.transports.join(', ')}`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRemove(device.id)}
                disabled={devices.length <= 1 || removingId === device.id}
                title={
                  devices.length <= 1
                    ? 'Cannot remove your only passkey'
                    : 'Remove this passkey'
                }
                className="text-sm font-medium text-red-600 hover:text-red-800 disabled:text-gray-400 disabled:cursor-not-allowed"
              >
                {removingId === device.id ? 'Removing...' : 'Remove'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
