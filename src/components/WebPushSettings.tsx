import { useState, useEffect, useCallback } from 'react';

interface PushSubRecord {
  id: number;
  endpoint: string;
  deviceName: string;
  lastUsed: string | null;
  createdAt: string | null;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function detectDeviceName(): string {
  const ua = navigator.userAgent;
  let os = 'Device';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'Mac';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return browser ? `${os} (${browser})` : os;
}

function isAndroidChromeBrowser(): boolean {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent) && /Chrome\//i.test(navigator.userAgent);
}

function isIosBrowserNotStandalone(): boolean {
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as unknown as { standalone?: boolean }).standalone);
  return isIos && !isStandalone;
}

export function WebPushSettings() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [supported, setSupported] = useState(true);
  const [needsIosInstall, setNeedsIosInstall] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>('default');
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<PushSubRecord[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadSubscriptions = useCallback(async () => {
    const res = await fetch('/api/push/subscriptions', { credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      setSubscriptions(data.subscriptions || []);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        if (isIosBrowserNotStandalone()) {
          if (!cancelled) {
            setNeedsIosInstall(true);
            setLoading(false);
          }
          return;
        }

        if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
          if (!cancelled) {
            setSupported(false);
            setLoading(false);
          }
          return;
        }

        setPermission(Notification.permission);

        // Register SW and wait for it to become ready
        await navigator.serviceWorker.register('/sw.js');
        const readyReg = await navigator.serviceWorker.ready;
        const existingSub = await readyReg.pushManager.getSubscription();
        if (!cancelled) {
          setCurrentEndpoint(existingSub?.endpoint || null);
        }

        const keyRes = await fetch('/api/push/vapid-public-key');
        if (keyRes.ok) {
          const keyData = await keyRes.json();
          if (!cancelled) setVapidPublicKey(keyData.publicKey || null);
        }

        await loadSubscriptions();
      } catch (err) {
        console.error('Error initializing Web Push:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loadSubscriptions]);

  const handleEnable = async () => {
    if (!vapidPublicKey) {
      setFeedback({ type: 'error', text: 'Push notifications are not configured on the server yet.' });
      return;
    }

    setBusy(true);
    setFeedback(null);

    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setFeedback({
          type: 'error',
          text: 'Notification permission was denied. Please allow notifications in your browser settings.',
        });
        return;
      }

      await navigator.serviceWorker.register('/sw.js');
      const readyReg = await navigator.serviceWorker.ready;

      // Clear any stale subscription (e.g., from an older VAPID key) before subscribing
      const existing = await readyReg.pushManager.getSubscription();
      if (existing) {
        await existing.unsubscribe().catch(() => {});
      }

      const sub = await readyReg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });

      const p256dh = sub.getKey('p256dh');
      const auth = sub.getKey('auth');
      if (!p256dh || !auth) {
        throw new Error('Browser did not provide push encryption keys.');
      }

      const saveRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          subscription: {
            endpoint: sub.endpoint,
            keys: {
              p256dh: arrayBufferToBase64Url(p256dh),
              auth: arrayBufferToBase64Url(auth),
            },
          },
          deviceName: detectDeviceName(),
          userAgent: navigator.userAgent,
        }),
      });

      const saveData = await saveRes.json();
      if (!saveRes.ok) {
        throw new Error(saveData.error || 'Failed to save push subscription.');
      }

      setCurrentEndpoint(sub.endpoint);
      await loadSubscriptions();
      setFeedback({ type: 'success', text: 'Push notifications enabled on this device!' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to enable push notifications.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/push/test', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (res.ok) {
        setFeedback({ type: 'success', text: data.message || 'Test notification sent!' });
      } else {
        setFeedback({ type: 'error', text: data.error || 'Failed to send test notification.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error sending test notification.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (sub: PushSubRecord) => {
    setBusy(true);
    setFeedback(null);
    try {
      if (sub.endpoint === currentEndpoint && 'serviceWorker' in navigator) {
        const readyReg = await navigator.serviceWorker.ready;
        const localSub = await readyReg.pushManager.getSubscription();
        if (localSub) {
          await localSub.unsubscribe().catch(() => {});
        }
        setCurrentEndpoint(null);
      }

      const res = await fetch(`/api/push/subscriptions/${sub.id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        await loadSubscriptions();
        setFeedback({ type: 'success', text: 'Device notification subscription removed.' });
      } else {
        const data = await res.json();
        setFeedback({ type: 'error', text: data.error || 'Failed to remove subscription.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error removing subscription.' });
    } finally {
      setBusy(false);
    }
  };

  const isThisDeviceSubscribed = Boolean(
    currentEndpoint && subscriptions.some((s) => s.endpoint === currentEndpoint)
  );
  const showAndroidChromeTip =
    isAndroidChromeBrowser() || subscriptions.some((s) => /Android/i.test(s.deviceName));

  return (
    <div className="bg-white p-6 rounded-lg shadow space-y-4">
      <div>
        <h2 className="text-xl font-semibold text-gray-900">Push Notifications</h2>
        <p className="text-sm text-gray-600 mt-1">
          Receive instant browser push alerts on your phone or desktop when a purchase needs approval.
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

      {loading ? (
        <div className="text-sm text-gray-500">Checking push notification status...</div>
      ) : needsIosInstall ? (
        <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-900 space-y-2">
          <div className="font-semibold">One-time step required on iPhone / iPad:</div>
          <ol className="list-decimal list-inside space-y-1 text-blue-800">
            <li>
              Tap the <strong>Share</strong> button in Safari.
            </li>
            <li>
              Tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.
            </li>
            <li>
              Open <strong>VPCS</strong> from your Home Screen and tap <strong>Enable Push Notifications</strong>.
            </li>
          </ol>
        </div>
      ) : !supported ? (
        <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg text-sm text-yellow-800">
          Web Push notifications are not supported in this browser.
        </div>
      ) : (
        <div className="space-y-4">
          {permission === 'denied' && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
              Notifications are blocked for this site. Enable them in your browser&apos;s site
              settings, then click the button below.
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={handleEnable}
              disabled={busy}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white text-sm font-medium rounded-md transition-colors"
            >
              {busy
                ? 'Working...'
                : isThisDeviceSubscribed
                ? 'Re-sync This Device'
                : 'Enable Push Notifications on This Device'}
            </button>

            {subscriptions.length > 0 && (
              <button
                type="button"
                onClick={handleTest}
                disabled={busy}
                className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-green-400 text-white text-sm font-medium rounded-md transition-colors"
              >
                Send Test Notification
              </button>
            )}
          </div>

          {showAndroidChromeTip && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">
              <strong>Android Chrome tip:</strong> If Chrome shows a <em>&ldquo;Possible spam&rdquo;</em>{' '}
              warning on your first alert, tap <strong>Show notification</strong> and then{' '}
              <strong>Always allow</strong> once so <strong>Approve / Decline</strong> buttons appear
              immediately.
            </div>
          )}

          {subscriptions.length > 0 && (
            <div className="divide-y divide-gray-200 border-t pt-2">
              {subscriptions.map((sub) => (
                <div key={sub.id} className="py-2.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-gray-900 text-sm">
                      {sub.deviceName}
                      {sub.endpoint === currentEndpoint && (
                        <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700">
                          This device
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-gray-500">
                      {sub.lastUsed
                        ? `Last active: ${new Date(sub.lastUsed + 'Z').toLocaleString()}`
                        : 'Subscribed'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemove(sub)}
                    disabled={busy}
                    className="text-sm text-red-600 hover:text-red-800 font-medium disabled:opacity-40"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
