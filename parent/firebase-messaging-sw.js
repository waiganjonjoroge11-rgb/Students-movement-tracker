importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyDY1k8XnAEocRbO47oh_m60EA90Lqvhews",
  authDomain: "student-movement-tracker.firebaseapp.com",
  projectId: "student-movement-tracker",
  storageBucket: "student-movement-tracker.firebasestorage.app",
  messagingSenderId: "766453953545",
  appId: "1:766453953545:web:caf414891525a765a3b4d8"
});

const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || "Student movement update";
  const options = {
    body: payload.notification?.body || "Your child's transport status has changed.",
    icon: "/favicon.ico",
    data: { url: payload.fcmOptions?.link || "/" },
    tag: payload.data?.recordId || "student-movement-update"
  };
  self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && "focus" in client) return client.focus();
    }
    return clients.openWindow ? clients.openWindow(target) : undefined;
  }));
});
