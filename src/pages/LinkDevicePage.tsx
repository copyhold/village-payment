import { useState, useEffect } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { startRegistration } from '@simplewebauthn/browser';
import { useAuth } from '../auth-context';

function detectDefaultDeviceName(): string {
  const ua = navigator.userAgent;
  let os = 'Device';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'Mac';
  else if (/Windows/i.test(ua)) os = 'Windows PC';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return browser ? `${os} (${browser})` : os;
}

export function LinkDevicePage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState<string>(() => detectDefaultDeviceName());
  const [validating, setValidating] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [alreadySynced, setAlreadySynced] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get('token');
    setToken(t);

    if (!t) {
      setError('No device link token provided.');
      setValidating(false);
      return;
    }

    (async () => {
      try {
        const res = await fetch(`/api/device-link/validate/${encodeURIComponent(t)}`);
        const data = await res.json();
        if (res.ok && data.valid) {
          setUsername(data.username);
        } else {
          setError(data.error || 'Invalid or expired device link.');
        }
      } catch {
        setError('Failed to validate device link.');
      } finally {
        setValidating(false);
      }
    })();
  }, []);

  const handleLinkDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;

    setSubmitting(true);
    setError(null);

    try {
      const startRes = await fetch('/api/device-link/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const startData = await startRes.json();
      if (!startRes.ok) {
        throw new Error(startData.error || 'Failed to start passkey registration.');
      }

      const attestation = await startRegistration(startData);

      const finishRes = await fetch('/api/device-link/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          token,
          response: attestation,
          deviceName: deviceName.trim() || 'Linked Device',
        }),
      });
      const finishData = await finishRes.json();
      if (!finishRes.ok) {
        throw new Error(finishData.error || 'Failed to finish passkey registration.');
      }

      login(finishData.user);
      navigate({ to: '/user' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to link device.';
      const name = err instanceof Error ? err.name : '';
      if (name === 'InvalidStateError' || /previously registered/i.test(msg)) {
        setAlreadySynced(true);
        setError(null);
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col items-center justify-center py-12 px-4">
      <div className="max-w-md w-full bg-white rounded-lg shadow-md p-6">
        <h1 className="text-2xl font-bold text-gray-900 text-center mb-2">Link This Device</h1>

        {validating ? (
          <div className="py-8 text-center text-gray-600">Validating device link...</div>
        ) : error && !username ? (
          <div className="space-y-4 mt-4">
            <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
              {error}
            </div>
            <Link
              to="/user"
              className="block w-full text-center py-2 px-4 bg-gray-600 hover:bg-gray-700 text-white rounded-md font-medium"
            >
              Back to Login
            </Link>
          </div>
        ) : (
          <form onSubmit={handleLinkDevice} className="space-y-5 mt-4">
            <div className="p-4 bg-indigo-50 border border-indigo-200 rounded-lg text-sm text-indigo-900">
              Registering a passkey on this device for account{' '}
              <strong className="font-semibold">{username}</strong>.
            </div>

            <div>
              <label htmlFor="deviceName" className="block text-sm font-medium text-gray-700 mb-1">
                Device Name
              </label>
              <input
                id="deviceName"
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                maxLength={60}
                placeholder="e.g. Work Laptop or iPad"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {alreadySynced && (
              <div className="p-4 bg-green-50 border border-green-200 rounded-lg text-sm text-green-900 space-y-3">
                <p>
                  <strong>Good news!</strong> This browser already has a synced passkey for{' '}
                  <strong>{username}</strong> (via Google Password Manager or iCloud Keychain). You
                  don&apos;t need to register it again — just sign in directly!
                </p>
                <Link
                  to="/user"
                  className="block w-full text-center py-2 px-4 bg-green-600 hover:bg-green-700 text-white rounded-md font-medium"
                >
                  Go to Login
                </Link>
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white font-medium rounded-md transition-colors"
            >
              {submitting ? 'Setting up passkey...' : 'Register Passkey & Sign In'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
