/* Firebase Cloud Messaging service worker.
   This file must stay at the project root so it can receive push
   notifications for the whole barangay site. */

importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");
importScripts("js/firebase-config.js");

var config = self.BSL_FIREBASE_CONFIG || {};

if (config.apiKey && String(config.apiKey).indexOf("REPLACE") === -1) {
  firebase.initializeApp(config);

  var messaging = firebase.messaging();

  messaging.onBackgroundMessage(function (payload) {
    var notification = payload.notification || {};
    var data = payload.data || {};

    var title = notification.title || data.title || "Barangay Sta. Lucia";
    var body =
      notification.body ||
      data.body ||
      "A new barangay notification arrived. Open the admin panel to review it.";

    self.registration.showNotification(title, {
      body: body,
      icon: "favicon-32.png",
      badge: "favicon-32.png",
      tag: data.referenceNo || "barangay-" + Date.now(),
      data: {
        url: data.url || "admin.html#notifications"
      }
    });
  });
}

self.addEventListener("notificationclick", function (event) {
  event.notification.close();

  var targetUrl = new URL(
    (event.notification.data && event.notification.data.url) || "admin.html#notifications",
    self.registration.scope || self.location.origin + "/"
  ).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(function (clientList) {
        var targetBase = targetUrl.split("#")[0];
        for (var i = 0; i < clientList.length; i += 1) {
          var client = clientList[i];
          if (client.url.split("#")[0] === targetBase && "focus" in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});
