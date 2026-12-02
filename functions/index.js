/* ============================================================
   Barangay Sta. Lucia — Cloud Functions
   ------------------------------------------------------------
   Sends Firebase Cloud Messaging push notifications to every
   administrator when a resident submits a service request or
   concern.

   Deploy with:
     firebase deploy --only functions
   ============================================================ */

const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp();

const db = getFirestore();

function residentName(profile) {
  if (!profile) return "A resident";
  return [profile.firstName, profile.lastName].filter(Boolean).join(" ") || "A resident";
}

async function adminTokens() {
  const admins = await db.collection("users").where("role", "==", "admin").get();
  if (admins.empty) return [];

  const tokenSets = await Promise.all(
    admins.docs.map(async (admin) => {
      const tokens = await db.collection("fcmTokens").where("uid", "==", admin.id).get();
      return tokens.docs.map((token) => token.id);
    })
  );

  return Array.from(new Set(tokenSets.flat().filter(Boolean)));
}

async function sendToAdmins(title, body, data) {
  const tokens = await adminTokens();
  if (!tokens.length) return;

  const response = await getMessaging().sendEachForMulticast({
    tokens: tokens,
    notification: {
      title: title,
      body: body
    },
    data: data
  });

  const invalidTokens = [];
  response.responses.forEach((result, index) => {
    if (result.success) return;
    const code = result.error && result.error.code;
    if (
      code === "messaging/registration-token-not-registered" ||
      code === "messaging/invalid-registration-token" ||
      code === "messaging/invalid-argument"
    ) {
      invalidTokens.push(tokens[index]);
    }
  });

  await Promise.all(
    invalidTokens.map((token) =>
      db.collection("fcmTokens").doc(token).delete().catch(() => undefined)
    )
  );
}

exports.notifyAdminsOnRequest = onDocumentCreated("requests/{requestId}", async (event) => {
  const snapshot = event.data;
  if (!snapshot) return;

  const request = snapshot.data();
  const profileSnapshot = request.userId
    ? await db.collection("users").doc(request.userId).get()
    : null;
  const profile = profileSnapshot && profileSnapshot.exists ? profileSnapshot.data() : null;
  const name = residentName(profile);

  await sendToAdmins(
    "New service request",
    name + " requested " + (request.type || "a service") + " (" + (request.referenceNo || "new") + ").",
    {
      title: "New service request",
      body: name + " requested " + (request.type || "a service") + ".",
      type: "request",
      recordId: event.params.requestId,
      referenceNo: request.referenceNo || "",
      url: "admin.html#notifications"
    }
  );
});

exports.notifyAdminsOnConcern = onDocumentCreated("concerns/{concernId}", async (event) => {
  const snapshot = event.data;
  if (!snapshot) return;

  const concern = snapshot.data();
  const name = concern.name || "A resident";

  await sendToAdmins(
    "New concern",
    name + " submitted a concern: " + (concern.subject || "view details") + ".",
    {
      title: "New concern",
      body: name + " submitted a concern: " + (concern.subject || "view details") + ".",
      type: "concern",
      recordId: event.params.concernId,
      referenceNo: concern.referenceNo || "",
      url: "admin.html#notifications"
    }
  );
});
