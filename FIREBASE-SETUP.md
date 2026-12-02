# Firebase setup — cross-device accounts, data, and push notifications

The site can run in two modes:

| Mode | When it is used | What it gives you |
| --- | --- | --- |
| **Firebase** | `js/firebase-config.js` contains a real Firebase web config and VAPID key | Shared accounts and data on every device, live updates, and push notifications even when the admin page is closed |
| **Local demo** | The config still contains `REPLACE_WITH_...` placeholders | The original browser-only `localStorage` demo, useful for testing the UI without a Firebase project |

The local demo remains the fallback until you complete the steps below.

---

## 1. Create the Firebase project

1. Open <https://console.firebase.google.com/>.
2. Click **Add project**, give it a name (for example `barangay-sta-lucia`), and continue.
3. Google Analytics is optional. You can disable it for this project.

## 2. Add a web app

1. In the Firebase Console, open **Project settings** (gear icon).
2. Under **Your apps**, click the **Web** icon (`</>`).
3. Register the app with a nickname such as `barangay-website`.
4. Copy the generated `firebaseConfig` values.

Open `js/firebase-config.js` and replace the placeholders:

```js
global.BSL_FIREBASE_CONFIG = {
  apiKey: "...",
  authDomain: "your-project-id.firebaseapp.com",
  projectId: "your-project-id",
  storageBucket: "your-project-id.appspot.com",
  messagingSenderId: "...",
  appId: "...",

  vapidKey: "...", // see step 5

  defaultAdminEmail: "nikkolai@gmail.com",
  defaultAdminFirstName: "Nikkolai",
  defaultAdminLastName: "Pabalate",
  defaultAdminPhone: "09935503423",
  defaultAdminAddress: "Barangay Sta. Lucia, Santa Ana, Pampanga"
};
```

> If you change `defaultAdminEmail`, also change `defaultAdminEmail()` in `firestore.rules` to the same address.

## 3. Enable Authentication

1. In the Console, open **Build → Authentication**.
2. Click **Get started**.
3. Open the **Sign-in method** tab.
4. Enable **Email/Password**.
5. Leave **Email link (passwordless sign-in)** disabled.

## 4. Create the Firestore database

1. Open **Build → Firestore Database**.
2. Click **Create database**.
3. Choose **Production mode** (the rules in this project will be deployed next).
4. Pick a location close to your users, then create the database.

## 5. Enable Cloud Messaging and get a VAPID key

1. Open **Project settings → Cloud Messaging**.
2. Under **Web Push certificates**, click **Generate key pair**.
3. Copy the key pair value into `vapidKey` in `js/firebase-config.js`.

Web push requires **HTTPS** in production. `http://localhost` is allowed for local testing. Opening the HTML files directly with `file://` will not work for push notifications.

If `vapidKey` is left blank, the site still uses Firebase for shared accounts and data, but it will not register for push notifications.

## 6. Install and sign in to the Firebase CLI

Install Node.js 20 or newer, then run:

```bash
npm install -g firebase-tools
firebase login
```

From the project folder (`barangay-sta-lucia`), connect the folder to your Firebase project:

```bash
firebase use --add
```

Choose the project you created and give it an alias such as `default`.

## 7. Deploy the Firestore rules and Cloud Functions

Cloud Functions require the **Blaze (pay-as-you-go)** plan. The free usage tier is normally enough for a small barangay site, but a billing account must be attached.

In the Firebase Console, upgrade the project to **Blaze**, then run:

```bash
cd functions
npm install
cd ..
firebase deploy --only firestore:rules,functions
```

This deploys:

- `firestore.rules` — who may read and write each collection
- `functions/index.js` — sends FCM push messages to every administrator when a new request or concern is created

You can also deploy the website itself with Firebase Hosting:

```bash
firebase deploy --only hosting
```

## 8. Create the first administrator

The demo administrator is:

| Field | Value |
| --- | --- |
| Email | `nikkolai@gmail.com` |
| Password | `Nikkolai2026` |

You can create this account in either of two ways:

### Option A — create it in the Firebase Console

1. Open **Authentication → Users**.
2. Click **Add user**.
3. Enter `nikkolai@gmail.com` and a password (use `Nikkolai2026` for the demo, or a stronger password).
4. Open `login.html` on the site and sign in with that email and password.
5. The first sign-in creates `users/{uid}` in Firestore with `role: "admin"` because the email matches `defaultAdminEmail`.

### Option B — register through the site, then promote the account

1. Register normally at `login.html`.
2. Open **Firestore Database → users** in the Console.
3. Find the document whose `email` matches your administrator email.
4. Change `role` from `resident` to `admin`.
5. Sign out and sign in again.

> For a real deployment, change the demo password immediately and update `defaultAdminEmail` to an address you control. The default-admin convenience only applies when an Auth account exists but has no Firestore profile yet.

A new Firestore database starts with **no announcements**. After signing in as the administrator, open the admin panel and publish a few announcements so the public home page and announcements page have content.

## 9. Test cross-device notifications

1. Sign in as an administrator on one device/browser.
2. Allow notifications when the browser asks.
3. Sign in as a resident on a second device/browser.
4. Submit a service request from `services.html` or a concern from `concerns.html`.
5. The administrator should see:
   - a new item in the admin notification inbox,
   - an updated bell badge,
   - a browser push notification, even if the admin tab is closed (after the service worker is registered and the browser is allowed to run in the background).

The first time an administrator signs in, the browser may ask for notification permission. If it was dismissed, open the site settings for the page and allow notifications, then sign out and back in.

Browser notes:

- **Chrome, Edge, Firefox (desktop):** push works while the browser is running, even if the admin tab is closed.
- **Android Chrome:** push works after the administrator signs in and allows notifications.
- **iPhone/iPad:** web push requires iOS 16.4 or newer and the site must be added to the Home Screen first.

## 10. What is stored where

| Firestore collection | Contents |
| --- | --- |
| `users/{uid}` | Resident/admin profile, role, contact details |
| `requests/{id}` | Service requests |
| `concerns/{id}` | Concerns and suggestions |
| `announcements/{id}` | Public announcements |
| `notifications/{id}` | Admin inbox items; `readBy` tracks which admins have read each item |
| `counters/global` | Reference-number counters for requests, concerns, and announcements |
| `fcmTokens/{token}` | Web push tokens registered by administrator devices |

Firebase Authentication stores the email/password accounts. Passwords are never stored in Firestore.

## 11. Troubleshooting

### The site still behaves like the local demo

`js/firebase-config.js` still contains placeholder values. Replace every `REPLACE_WITH_...` value and reload.

### `auth/operation-not-allowed`

Email/Password sign-in is not enabled. Enable it under **Authentication → Sign-in method**.

### `Missing or insufficient permissions`

The Firestore rules were not deployed, or the signed-in user has no `users/{uid}` document with the expected `role`. Deploy the rules with:

```bash
firebase deploy --only firestore:rules
```

### Push notifications do not arrive

- The site must be served over HTTPS or `localhost`.
- Notification permission must be **Allow** for the site.
- The service worker must be reachable at `/firebase-messaging-sw.js`.
- Cloud Functions must be deployed and the project must be on the Blaze plan.
- Check **Functions → Logs** in the Firebase Console for errors.
- The admin must sign in again after changing notification permission so the FCM token is registered.

### A notification arrives but the admin inbox is empty

The inbox reads the `notifications` collection. If the notification document was not created, check the browser console and the Firestore rules. The Cloud Function only sends the push; the website creates the `notifications` document when the resident submits the form.

### The default admin cannot sign in

Create the account under **Authentication → Users** first, or register through the site and then set `role: "admin"` on the matching `users` document.

## 12. Security notes

- Change the demo administrator password before using real resident data.
- Keep `firestore.rules` and `defaultAdminEmail` in sync.
- Do not commit real API keys if your repository is public; Firebase web API keys are not secrets, but the project rules still matter.
- The rules prevent residents from reading other residents' requests/concerns and from changing their own role. Administrators can read and manage all records.
- For production, consider adding Firebase App Check and stricter validation rules.
