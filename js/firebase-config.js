/* ============================================================
   Firebase configuration
   ------------------------------------------------------------
   Fill in the values from your Firebase project:

   Firebase Console -> Project settings -> Your apps -> Web app

   Then enable:
     - Authentication -> Sign-in method -> Email/Password
     - Firestore Database
     - Cloud Messaging -> Web Push certificates (VAPID key)

   The site falls back to the original localStorage demo database
   while these values are left as placeholders.
   ============================================================ */
(function (global) {
  "use strict";

  global.BSL_FIREBASE_CONFIG = {
    apiKey: "REPLACE_WITH_FIREBASE_API_KEY",
    authDomain: "REPLACE_WITH_PROJECT_ID.firebaseapp.com",
    projectId: "REPLACE_WITH_PROJECT_ID",
    storageBucket: "REPLACE_WITH_PROJECT_ID.appspot.com",
    messagingSenderId: "REPLACE_WITH_MESSAGING_SENDER_ID",
    appId: "REPLACE_WITH_FIREBASE_APP_ID",

    // Cloud Messaging -> Web Push certificates -> Key pair
    vapidKey: "REPLACE_WITH_FCM_VAPID_KEY",

    // Used only when a Firebase Auth account has no Firestore profile yet.
    // Change this to the email of the account that should become the first
    // administrator, and keep firestore.rules in sync with the same address.
    defaultAdminEmail: "nikkolai@gmail.com",
    defaultAdminFirstName: "Nikkolai",
    defaultAdminLastName: "Pabalate",
    defaultAdminPhone: "09935503423",
    defaultAdminAddress: "Barangay Sta. Lucia, Santa Ana, Pampanga"
  };
})(typeof self !== "undefined" ? self : window);
