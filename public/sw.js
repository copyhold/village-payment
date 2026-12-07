self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = {
      title: 'VPCS Notification',
      body: event.data.text() || 'You have a new notification',
    };
  }

  const options = {
    body: payload.body || '',
    icon: payload.icon || '/icon-192x192.png',
    badge: payload.badge || '/badge-72x72.png',
    tag: payload.tag || 'vpcs-notification',
    requireInteraction: Boolean(payload.requireInteraction),
    data: payload.data || {},
  };

  if (Array.isArray(payload.actions) && payload.actions.length > 0) {
    options.actions = payload.actions;
  }

  event.waitUntil(
    self.registration
      .showNotification(payload.title || 'VPCS', options)
      .catch(() =>
        self.registration.showNotification(payload.title || 'VPCS', {
          body: payload.body || '',
          data: payload.data || {},
        })
      )
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const action = event.action;
  const data = event.notification.data || {};

  if ((action === 'approve' || action === 'decline') && data.transactionId) {
    const headers = { 'Content-Type': 'application/json' };
    if (data.actionToken) {
      headers['Authorization'] = `Bearer ${data.actionToken}`;
    }

    event.waitUntil(
      fetch(`/api/approvals/${data.transactionId}/respond`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          action,
          reason: action === 'decline' ? 'Declined via notification' : null,
        }),
      })
        .then(async (res) => {
          const result = await res.json().catch(() => ({}));
          if (res.ok) {
            return self.registration.showNotification(
              action === 'approve' ? 'VPCS: Purchase Approved' : 'VPCS: Purchase Declined',
              {
                body: result.message || `Entry ${action}d.`,
                icon: '/icon-192x192.png',
                badge: '/badge-72x72.png',
                tag: `tx-result-${data.transactionId}`,
              }
            );
          }
          throw new Error(result.error || `HTTP ${res.status}`);
        })
        .catch(() =>
          self.registration.showNotification('VPCS Family Dashboard', {
            body: 'Could not submit response from notification. Tap to open dashboard.',
            icon: '/icon-192x192.png',
            badge: '/badge-72x72.png',
            data: { url: '/dashboard' },
          })
        )
    );
    return;
  }

  const targetUrl = data.url || '/dashboard';
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin) && 'focus' in client) {
            client.navigate(targetUrl);
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});
