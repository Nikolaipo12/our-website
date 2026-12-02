/* ============================================================
   Barangay Sta. Lucia — Firebase backend
   ------------------------------------------------------------
   This file upgrades the localStorage demo to a shared Firebase
   backend when js/firebase-config.js is filled in.

   It keeps the same BSL.* API used by the rest of the site, but
   data now lives in Firestore, accounts use Firebase Auth, and
   administrators receive FCM push notifications.

   When Firebase is not configured, this file leaves the original
   localStorage implementation in js/db.js untouched.
   ============================================================ */
(function (global) {
  "use strict";

  var local = global.BSL;
  if (!local) return;

  var config = global.BSL_FIREBASE_CONFIG || {};
  var SDK_VERSION = "10.12.2";
  var SDK_BASE = "https://www.gstatic.com/firebasejs/" + SDK_VERSION + "/";

  function configured(value) {
    return !!value && !/REPLACE|YOUR_|PASTE|EXAMPLE/i.test(String(value));
  }

  var firebaseReady =
    configured(config.apiKey) &&
    configured(config.projectId) &&
    configured(config.appId);

  if (!firebaseReady) {
    local.usesFirebase = false;
    local.ready = Promise.resolve(local);
    local.onData = function () {};
    return;
  }

  local.usesFirebase = true;

  var app = null;
  var auth = null;
  var db = null;
  var messaging = null;
  var currentUser = null;
  var currentProfile = null;
  var fcmToken = null;
  var messagingStarted = false;
  var foregroundHandlerAttached = false;
  var serviceWorkerRegistration = null;
  var listeners = [];
  var readyResolve = null;
  var readyFinished = false;
  var data = {
    users: [],
    requests: [],
    concerns: [],
    announcements: [],
    notifications: [],
    counters: {}
  };

  var readyPromise = new Promise(function (resolve) {
    readyResolve = resolve;
  });
  local.ready = readyPromise;

  // Never leave the page waiting forever if Firebase cannot be reached.
  global.setTimeout(function () {
    if (readyFinished) return;
    notifyError(new Error("Firebase is taking too long to respond. Check your connection and reload."));
    finishReady();
  }, 12000);

  function finishReady() {
    if (readyFinished) return;
    readyFinished = true;
    readyResolve(local);
  }

  function dispatch(name, detail) {
    try {
      global.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
    } catch (error) {
      /* older browsers without CustomEvent */
    }
  }

  function notifyData() {
    dispatch("bsl:data");
  }

  function notifyError(error) {
    dispatch("bsl:error", {
      message: error && error.message ? error.message : String(error)
    });
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function normaliseEmail(value) {
    return String(value == null ? "" : value).trim().toLowerCase();
  }

  function isEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
  }

  function cleanLine(value, maxLength, label) {
    var text = String(value == null ? "" : value)
      .replace(/\s+/g, " ")
      .trim();
    if (!text) throw new Error(label + " is required.");
    if (text.length > maxLength) {
      throw new Error(label + " must be " + maxLength + " characters or fewer.");
    }
    return text;
  }

  function cleanMessage(value, maxLength, label) {
    var text = String(value == null ? "" : value).trim();
    if (!text) throw new Error(label + " is required.");
    if (text.length > maxLength) {
      throw new Error(label + " must be " + maxLength + " characters or fewer.");
    }
    return text;
  }

  function validatePassword(password) {
    var value = String(password || "");
    if (value.length < 8) {
      throw new Error("Password must be at least 8 characters long.");
    }
    if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
      throw new Error("Password must include at least one letter and one number.");
    }
  }

  function publicUser(profile, uid) {
    if (!profile) return null;
    return {
      id: uid,
      firstName: profile.firstName || "",
      lastName: profile.lastName || "",
      fullName: (profile.firstName || "") + " " + (profile.lastName || ""),
      email: profile.email || "",
      phone: profile.phone || "",
      address: profile.address || "",
      role: profile.role === "admin" ? "admin" : "resident",
      createdAt: profile.createdAt || nowIso()
    };
  }

  function requireAdmin() {
    if (!currentUser || currentUser.role !== "admin") {
      throw new Error("Administrator access is required for this action.");
    }
  }

  function documentList(snapshot) {
    return snapshot.docs.map(function (item) {
      return Object.assign({ id: item.id }, item.data());
    });
  }

  function sortNewest(items) {
    return items.slice().sort(function (a, b) {
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
  }

  function findResident(userId) {
    for (var i = 0; i < data.users.length; i += 1) {
      if (data.users[i].id === userId) return data.users[i];
    }
    return null;
  }

  function friendlyAuthError(error) {
    var code = error && error.code ? error.code : "";
    if (
      code === "auth/user-not-found" ||
      code === "auth/wrong-password" ||
      code === "auth/invalid-credential"
    ) {
      return new Error("Incorrect email or password. Please try again.");
    }
    if (code === "auth/email-already-in-use") {
      return new Error("An account with this email already exists. Try logging in instead.");
    }
    if (code === "auth/weak-password") {
      return new Error("Password must be at least 8 characters long.");
    }
    if (code === "auth/invalid-email") {
      return new Error("Enter a valid email address.");
    }
    if (code === "auth/network-request-failed") {
      return new Error("Network error. Check your connection and try again.");
    }
    if (code === "auth/too-many-requests") {
      return new Error("Too many attempts. Please wait a moment and try again.");
    }
    if (code === "auth/operation-not-allowed") {
      return new Error(
        "Email/password sign-in is not enabled in Firebase. Enable it in the Firebase Console."
      );
    }
    if (code === "auth/unauthorized-domain") {
      return new Error(
        "This domain is not authorized in Firebase Authentication. Add it under Authentication → Settings → Authorized domains."
      );
    }
    if (code === "permission-denied" || code === "firestore/permission-denied") {
      return new Error(
        "Firestore denied this action. Deploy firestore.rules and make sure your user profile has the correct role."
      );
    }
    return new Error((error && error.message) || "Authentication failed. Please try again.");
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = src;
      script.async = false;
      script.onload = function () {
        resolve();
      };
      script.onerror = function () {
        reject(new Error("Could not load " + src));
      };
      document.head.appendChild(script);
    });
  }

  function loadSdk() {
    return loadScript(SDK_BASE + "firebase-app-compat.js")
      .then(function () {
        return Promise.all([
          loadScript(SDK_BASE + "firebase-auth-compat.js"),
          loadScript(SDK_BASE + "firebase-firestore-compat.js")
        ]);
      })
      .then(function () {
        return loadScript(SDK_BASE + "firebase-messaging-compat.js").catch(function () {
          return null;
        });
      });
  }

  function ensureProfile(firebaseUser) {
    var ref = db.collection("users").doc(firebaseUser.uid);

    return ref.get().then(function (snapshot) {
      if (snapshot.exists) return snapshot.data();

      var email = normaliseEmail(firebaseUser.email);
      var isDefaultAdmin =
        configured(config.defaultAdminEmail) &&
        email === normaliseEmail(config.defaultAdminEmail);
      var displayName = String(firebaseUser.displayName || "").trim();
      var nameParts = displayName ? displayName.split(/\s+/) : [];
      var profile = {
        firstName: isDefaultAdmin
          ? config.defaultAdminFirstName || "Barangay"
          : nameParts[0] || "Resident",
        lastName: isDefaultAdmin
          ? config.defaultAdminLastName || "Administrator"
          : nameParts.slice(1).join(" ") || "Account",
        email: email,
        phone: isDefaultAdmin ? config.defaultAdminPhone || "" : "",
        address: isDefaultAdmin ? config.defaultAdminAddress || "" : "",
        role: isDefaultAdmin ? "admin" : "resident",
        createdAt: nowIso()
      };

      return ref.set(profile).then(function () {
        return profile;
      });
    });
  }

  function loadPublicData() {
    return Promise.all([
      db
        .collection("announcements")
        .get()
        .then(function (snapshot) {
          data.announcements = documentList(snapshot);
        }),
      db
        .collection("counters")
        .doc("global")
        .get()
        .then(function (snapshot) {
          data.counters = snapshot.exists ? snapshot.data() : {};
        })
        .catch(function () {
          data.counters = {};
        })
    ]).then(function () {
      data.users = [];
      data.requests = [];
      data.concerns = [];
      data.notifications = [];
    });
  }

  function loadUserData() {
    var uid = currentUser.id;
    var jobs = [
      db
        .collection("announcements")
        .get()
        .then(function (snapshot) {
          data.announcements = documentList(snapshot);
        }),
      db
        .collection("counters")
        .doc("global")
        .get()
        .then(function (snapshot) {
          data.counters = snapshot.exists ? snapshot.data() : {};
        })
        .catch(function () {
          data.counters = {};
        })
    ];

    if (currentUser.role === "admin") {
      jobs.push(
        db.collection("users").get().then(function (snapshot) {
          data.users = documentList(snapshot);
        })
      );
      jobs.push(
        db.collection("requests").get().then(function (snapshot) {
          data.requests = documentList(snapshot);
        })
      );
      jobs.push(
        db.collection("concerns").get().then(function (snapshot) {
          data.concerns = documentList(snapshot);
        })
      );
      jobs.push(
        db.collection("notifications").get().then(function (snapshot) {
          data.notifications = documentList(snapshot);
        })
      );
    } else {
      data.users = [Object.assign({ id: uid }, currentProfile)];
      data.notifications = [];
      jobs.push(
        db
          .collection("requests")
          .where("userId", "==", uid)
          .get()
          .then(function (snapshot) {
            data.requests = documentList(snapshot);
          })
      );
      jobs.push(
        db
          .collection("concerns")
          .where("userId", "==", uid)
          .get()
          .then(function (snapshot) {
            data.concerns = documentList(snapshot);
          })
      );
    }

    return Promise.all(jobs);
  }

  function stopListeners() {
    listeners.forEach(function (unsubscribe) {
      try {
        unsubscribe();
      } catch (error) {
        /* ignore */
      }
    });
    listeners = [];
  }

  function listenCollection(ref, key) {
    var unsubscribe = ref.onSnapshot(
      function (snapshot) {
        data[key] = documentList(snapshot);
        if (key === "users" && currentUser) {
          var own = findResident(currentUser.id);
          if (own) {
            var previousRole = currentUser.role;
            currentProfile = own;
            currentUser = publicUser(own, own.id);
            if (previousRole !== currentUser.role) {
              // A role change affects what this account may read.
              global.location.reload();
              return;
            }
          }
        }
        notifyData();
      },
      function (error) {
        notifyError(error);
      }
    );
    listeners.push(unsubscribe);
  }

  function listenDocument(ref, key) {
    var unsubscribe = ref.onSnapshot(
      function (snapshot) {
        data[key] = snapshot.exists ? snapshot.data() : {};
        notifyData();
      },
      function (error) {
        notifyError(error);
      }
    );
    listeners.push(unsubscribe);
  }

  function startListeners() {
    stopListeners();

    listenCollection(db.collection("announcements"), "announcements");

    if (!currentUser) return;

    listenDocument(db.collection("counters").doc("global"), "counters");

    if (currentUser.role === "admin") {
      listenCollection(db.collection("users"), "users");
      listenCollection(db.collection("requests"), "requests");
      listenCollection(db.collection("concerns"), "concerns");
      listenCollection(db.collection("notifications"), "notifications");
    } else {
      listenCollection(
        db.collection("requests").where("userId", "==", currentUser.id),
        "requests"
      );
      listenCollection(
        db.collection("concerns").where("userId", "==", currentUser.id),
        "concerns"
      );
    }
  }

  function initMessaging() {
    if (messagingStarted || !messaging || !currentUser || currentUser.role !== "admin") {
      return;
    }
    if (!configured(config.vapidKey)) return;
    if (!("Notification" in global) || !("serviceWorker" in global.navigator)) return;
    if (Notification.permission === "denied") return;

    messagingStarted = true;

    var permissionPromise =
      Notification.permission === "granted"
        ? Promise.resolve("granted")
        : Notification.requestPermission();

    permissionPromise
      .then(function (permission) {
        if (permission !== "granted") {
          messagingStarted = false;
          return null;
        }
        return global.navigator.serviceWorker
          .register("firebase-messaging-sw.js")
          .then(function (registration) {
            serviceWorkerRegistration = registration;
            return messaging.getToken({
              vapidKey: config.vapidKey,
              serviceWorkerRegistration: registration
            });
          });
      })
      .then(function (token) {
        if (!token || !currentUser) return;
        fcmToken = token;
        return db
          .collection("fcmTokens")
          .doc(token)
          .set(
            {
              uid: currentUser.id,
              createdAt: nowIso(),
              userAgent: global.navigator.userAgent
            },
            { merge: true }
          );
      })
      .catch(function (error) {
        if (global.console && global.console.warn) {
          global.console.warn("Push notification registration failed:", error);
        }
      });

    if (!foregroundHandlerAttached) {
      foregroundHandlerAttached = true;
      messaging.onMessage(function (payload) {
        var title =
          (payload.notification && payload.notification.title) ||
          (payload.data && payload.data.title) ||
          "Barangay Sta. Lucia";
        var body =
          (payload.notification && payload.notification.body) ||
          (payload.data && payload.data.body) ||
          "A new barangay notification arrived.";
        var url = (payload.data && payload.data.url) || "admin.html#notifications";

        if (serviceWorkerRegistration && serviceWorkerRegistration.showNotification) {
          serviceWorkerRegistration.showNotification(title, {
            body: body,
            icon: "favicon-32.png",
            badge: "favicon-32.png",
            data: { url: url }
          });
        }
      });
    }
  }

  function removeFcmToken() {
    if (!fcmToken || !db) return Promise.resolve();
    var token = fcmToken;
    fcmToken = null;
    return db
      .collection("fcmTokens")
      .doc(token)
      .delete()
      .catch(function () {
        /* token may already be gone */
      });
  }

  function nextReference(prefix, counterKey) {
    var counterRef = db.collection("counters").doc("global");
    return db.runTransaction(function (transaction) {
      return transaction.get(counterRef).then(function (snapshot) {
        var values = snapshot.exists ? snapshot.data() : {};
        var next = (Number(values[counterKey]) || 0) + 1;
        var update = {};
        update[counterKey] = next;
        transaction.set(counterRef, update, { merge: true });
        data.counters[counterKey] = next;
        return next;
      });
    }).then(function (count) {
      var year = String(new Date().getFullYear()).slice(-2);
      return prefix + "-" + year + "-" + String(count).padStart(4, "0");
    });
  }

  function addNotification(input) {
    var ref = db.collection("notifications").doc();
    var notification = {
      type: input.type,
      recordId: input.recordId,
      referenceNo: input.referenceNo,
      title: input.title,
      message: input.message,
      residentName: input.residentName,
      residentId: input.residentId,
      createdAt: nowIso(),
      readBy: []
    };
    return ref.set(notification).then(function () {
      data.notifications.push(Object.assign({ id: ref.id }, notification));
      return notification;
    });
  }

  function removeNotificationsForRecord(recordId) {
    return db
      .collection("notifications")
      .where("recordId", "==", recordId)
      .get()
      .then(function (snapshot) {
        if (snapshot.empty) return;
        var batch = db.batch();
        snapshot.forEach(function (item) {
          batch.delete(item.ref);
        });
        return batch.commit();
      })
      .then(function () {
        data.notifications = data.notifications.filter(function (notification) {
          return notification.recordId !== recordId;
        });
      });
  }

  function markNotificationsForRecordRead(recordId, adminId) {
    return db
      .collection("notifications")
      .where("recordId", "==", recordId)
      .get()
      .then(function (snapshot) {
        if (snapshot.empty) return;
        var batch = db.batch();
        snapshot.forEach(function (item) {
          var values = item.data();
          var readBy = Array.isArray(values.readBy) ? values.readBy : [];
          if (readBy.indexOf(adminId) !== -1) return;
          batch.update(item.ref, {
            readBy: firebase.firestore.FieldValue.arrayUnion(adminId)
          });
        });
        return batch.commit();
      })
      .then(function () {
        data.notifications.forEach(function (notification) {
          if (notification.recordId !== recordId) return;
          if (!Array.isArray(notification.readBy)) notification.readBy = [];
          if (notification.readBy.indexOf(adminId) === -1) {
            notification.readBy.push(adminId);
          }
        });
      });
  }

  function loginUser(emailInput, password, remember) {
    if (!auth || !db) {
      return Promise.reject(new Error("Still connecting to Firebase. Please wait a moment and try again."));
    }

    var email = normaliseEmail(emailInput);
    if (!isEmail(email)) {
      return Promise.reject(new Error("Enter a valid email address."));
    }
    if (!password) {
      return Promise.reject(new Error("Enter your password."));
    }

    var persistence = remember
      ? firebase.auth.Auth.Persistence.LOCAL
      : firebase.auth.Auth.Persistence.SESSION;

    return auth
      .setPersistence(persistence)
      .then(function () {
        return auth.signInWithEmailAndPassword(email, password);
      })
      .then(function (credential) {
        return ensureProfile(credential.user).then(function (profile) {
          currentProfile = profile;
          currentUser = publicUser(profile, credential.user.uid);
          return loadUserData().then(function () {
            startListeners();
            notifyData();
            initMessaging();
            return currentUser;
          });
        });
      })
      .catch(function (error) {
        throw friendlyAuthError(error);
      });
  }

  function registerUser(input) {
    if (!auth || !db) {
      throw new Error("Still connecting to Firebase. Please wait a moment and try again.");
    }

    var firstName = cleanLine(input.firstName, 60, "First name");
    var lastName = cleanLine(input.lastName, 60, "Last name");
    var email = normaliseEmail(input.email);
    var phone = cleanLine(input.phone, 40, "Mobile number");
    var address = cleanLine(input.address, 200, "Address");
    var password = String(input.password || "");

    if (!isEmail(email)) {
      throw new Error("Enter a valid email address, for example maria@example.com.");
    }
    if (phone.replace(/\D/g, "").length < 7) {
      throw new Error("Enter a valid mobile or contact number.");
    }
    validatePassword(password);

    return auth
      .createUserWithEmailAndPassword(email, password)
      .then(function (credential) {
        return credential.user
          .updateProfile({ displayName: firstName + " " + lastName })
          .then(function () {
            var profile = {
              firstName: firstName,
              lastName: lastName,
              email: email,
              phone: phone,
              address: address,
              role: "resident",
              createdAt: nowIso()
            };
            return db
              .collection("users")
              .doc(credential.user.uid)
              .set(profile)
              .then(function () {
                currentProfile = profile;
                currentUser = publicUser(profile, credential.user.uid);
                return loadUserData().then(function () {
                  startListeners();
                  notifyData();
                  return currentUser;
                });
              });
          });
      })
      .catch(function (error) {
        throw friendlyAuthError(error);
      });
  }

  function logout() {
    return removeFcmToken()
      .then(function () {
        return auth.signOut();
      })
      .then(function () {
        currentUser = null;
        currentProfile = null;
        messagingStarted = false;
        fcmToken = null;
        stopListeners();
        data.users = [];
        data.requests = [];
        data.concerns = [];
        data.notifications = [];
        startListeners();
        notifyData();
      });
  }

  function createRequest(userId, input) {
    if (!currentUser || currentUser.id !== userId) {
      return Promise.reject(new Error("Please log in again before submitting a request."));
    }

    var type;
    var purpose;
    var contactNumber;
    var address;

    try {
      type = cleanLine(input.type, 80, "Type of request");
      purpose = cleanMessage(input.purpose, 1000, "Purpose");
      contactNumber = cleanLine(input.contactNumber || currentUser.phone, 40, "Contact number");
      address = cleanLine(input.address || currentUser.address, 200, "Address");
    } catch (error) {
      return Promise.reject(error);
    }

    return nextReference("REQ", "request").then(function (referenceNo) {
      var ref = db.collection("requests").doc();
      var request = {
        referenceNo: referenceNo,
        userId: userId,
        type: type,
        purpose: purpose,
        contactNumber: contactNumber,
        address: address,
        status: "Pending",
        createdAt: nowIso(),
        updatedAt: nowIso()
      };

      return ref.set(request).then(function () {
        var saved = Object.assign({ id: ref.id }, request);
        data.requests.push(saved);
        return addNotification({
          type: "request",
          recordId: ref.id,
          referenceNo: referenceNo,
          title: "New service request",
          message:
            currentUser.fullName + " requested " + type + " (" + referenceNo + ").",
          residentName: currentUser.fullName,
          residentId: userId
        }).then(function () {
          notifyData();
          return saved;
        });
      });
    });
  }

  function createConcern(userId, input) {
    if (!currentUser || currentUser.id !== userId) {
      return Promise.reject(new Error("Please log in again before submitting a concern."));
    }

    var name;
    var contact;
    var category;
    var subject;
    var message;

    try {
      name = cleanLine(input.name || currentUser.fullName, 120, "Name");
      contact = cleanLine(input.contact || currentUser.phone, 80, "Contact information");
      category = cleanLine(input.category, 60, "Type of concern");
      subject = cleanLine(input.subject, 120, "Subject");
      message = cleanMessage(input.message, 2000, "Message");
    } catch (error) {
      return Promise.reject(error);
    }

    return nextReference("CON", "concern").then(function (referenceNo) {
      var ref = db.collection("concerns").doc();
      var concern = {
        referenceNo: referenceNo,
        userId: userId,
        name: name,
        contact: contact,
        category: category,
        subject: subject,
        message: message,
        status: "Open",
        response: "",
        createdAt: nowIso(),
        updatedAt: nowIso()
      };

      return ref.set(concern).then(function () {
        var saved = Object.assign({ id: ref.id }, concern);
        data.concerns.push(saved);
        return addNotification({
          type: "concern",
          recordId: ref.id,
          referenceNo: referenceNo,
          title: "New concern",
          message: name + " submitted a concern: " + subject + " (" + referenceNo + ").",
          residentName: name,
          residentId: userId
        }).then(function () {
          notifyData();
          return saved;
        });
      });
    });
  }

  function listRequests(userId) {
    return sortNewest(
      data.requests.filter(function (request) {
        return request.userId === userId;
      })
    );
  }

  function listConcerns(userId) {
    return sortNewest(
      data.concerns.filter(function (concern) {
        return concern.userId === userId;
      })
    );
  }

  function cancelRequest(userId, requestId) {
    var request = data.requests.filter(function (item) {
      return item.id === requestId && item.userId === userId;
    })[0];

    if (!request) {
      return Promise.reject(new Error("That request could not be found."));
    }
    if (request.status !== "Pending") {
      return Promise.reject(
        new Error(
          "Only requests that are still pending can be cancelled. Please contact the barangay hall."
        )
      );
    }

    return db
      .collection("requests")
      .doc(requestId)
      .delete()
      .then(function () {
        data.requests = data.requests.filter(function (item) {
          return item.id !== requestId;
        });
        return removeNotificationsForRecord(requestId);
      })
      .then(function () {
        notifyData();
        return request;
      });
  }

  function cancelConcern(userId, concernId) {
    var concern = data.concerns.filter(function (item) {
      return item.id === concernId && item.userId === userId;
    })[0];

    if (!concern) {
      return Promise.reject(new Error("That concern could not be found."));
    }
    if (concern.status !== "Open") {
      return Promise.reject(
        new Error(
          "Only concerns that are still open can be cancelled. Please contact the barangay hall."
        )
      );
    }

    return db
      .collection("concerns")
      .doc(concernId)
      .delete()
      .then(function () {
        data.concerns = data.concerns.filter(function (item) {
          return item.id !== concernId;
        });
        return removeNotificationsForRecord(concernId);
      })
      .then(function () {
        notifyData();
        return concern;
      });
  }

  function listResidents() {
    requireAdmin();
    return data.users
      .map(function (user) {
        return publicUser(user, user.id);
      })
      .sort(function (a, b) {
        return new Date(a.createdAt) - new Date(b.createdAt);
      });
  }

  function listAllRequests() {
    requireAdmin();
    return sortNewest(
      data.requests.map(function (request) {
        var resident = findResident(request.userId);
        return {
          id: request.id,
          referenceNo: request.referenceNo,
          userId: request.userId,
          residentName: resident
            ? resident.firstName + " " + resident.lastName
            : "Unknown resident",
          residentEmail: resident ? resident.email : "",
          type: request.type,
          purpose: request.purpose,
          contactNumber: request.contactNumber,
          address: request.address,
          status: request.status,
          createdAt: request.createdAt,
          updatedAt: request.updatedAt
        };
      })
    );
  }

  function listAllConcerns() {
    requireAdmin();
    return sortNewest(
      data.concerns.map(function (concern) {
        var resident = findResident(concern.userId);
        return {
          id: concern.id,
          referenceNo: concern.referenceNo,
          userId: concern.userId,
          residentName: resident
            ? resident.firstName + " " + resident.lastName
            : "Unknown resident",
          residentEmail: resident ? resident.email : "",
          name: concern.name,
          contact: concern.contact,
          category: concern.category,
          subject: concern.subject,
          message: concern.message,
          status: concern.status,
          response: concern.response || "",
          createdAt: concern.createdAt,
          updatedAt: concern.updatedAt
        };
      })
    );
  }

  function listNotifications() {
    requireAdmin();
    return sortNewest(data.notifications).map(function (notification) {
      var readBy = Array.isArray(notification.readBy) ? notification.readBy : [];
      return {
        id: notification.id,
        type: notification.type,
        recordId: notification.recordId,
        referenceNo: notification.referenceNo,
        title: notification.title,
        message: notification.message,
        residentName: notification.residentName,
        residentId: notification.residentId,
        createdAt: notification.createdAt,
        read: readBy.indexOf(currentUser.id) !== -1
      };
    });
  }

  function countUnreadNotifications() {
    requireAdmin();
    return data.notifications.filter(function (notification) {
      var readBy = Array.isArray(notification.readBy) ? notification.readBy : [];
      return readBy.indexOf(currentUser.id) === -1;
    }).length;
  }

  function markNotificationRead(adminUserId, notificationId) {
    requireAdmin();
    var notification = data.notifications.filter(function (item) {
      return item.id === notificationId;
    })[0];
    if (!notification) {
      return Promise.reject(new Error("That notification could not be found."));
    }

    return db
      .collection("notifications")
      .doc(notificationId)
      .update({
        readBy: firebase.firestore.FieldValue.arrayUnion(currentUser.id)
      })
      .then(function () {
        if (!Array.isArray(notification.readBy)) notification.readBy = [];
        if (notification.readBy.indexOf(currentUser.id) === -1) {
          notification.readBy.push(currentUser.id);
        }
        notifyData();
        return true;
      });
  }

  function markAllNotificationsRead(adminUserId) {
    requireAdmin();
    var unread = data.notifications.filter(function (notification) {
      var readBy = Array.isArray(notification.readBy) ? notification.readBy : [];
      return readBy.indexOf(currentUser.id) === -1;
    });

    if (!unread.length) return Promise.resolve(true);

    var batch = db.batch();
    unread.forEach(function (notification) {
      batch.update(db.collection("notifications").doc(notification.id), {
        readBy: firebase.firestore.FieldValue.arrayUnion(currentUser.id)
      });
    });

    return batch.commit().then(function () {
      unread.forEach(function (notification) {
        if (!Array.isArray(notification.readBy)) notification.readBy = [];
        if (notification.readBy.indexOf(currentUser.id) === -1) {
          notification.readBy.push(currentUser.id);
        }
      });
      notifyData();
      return true;
    });
  }

  function updateRequestStatus(adminUserId, requestId, status) {
    requireAdmin();
    if (local.REQUEST_STATUSES.indexOf(status) === -1) {
      return Promise.reject(new Error("Choose a valid request status."));
    }

    var request = data.requests.filter(function (item) {
      return item.id === requestId;
    })[0];
    if (!request) {
      return Promise.reject(new Error("That service request could not be found."));
    }

    return db
      .collection("requests")
      .doc(requestId)
      .update({ status: status, updatedAt: nowIso() })
      .then(function () {
        request.status = status;
        request.updatedAt = nowIso();
        return markNotificationsForRecordRead(requestId, currentUser.id);
      })
      .then(function () {
        notifyData();
        return request;
      });
  }

  function deleteRequestAsAdmin(adminUserId, requestId) {
    requireAdmin();
    return db
      .collection("requests")
      .doc(requestId)
      .delete()
      .then(function () {
        data.requests = data.requests.filter(function (item) {
          return item.id !== requestId;
        });
        return removeNotificationsForRecord(requestId);
      })
      .then(function () {
        notifyData();
        return true;
      });
  }

  function updateConcernStatus(adminUserId, concernId, status, response) {
    requireAdmin();
    if (local.CONCERN_STATUSES.indexOf(status) === -1) {
      return Promise.reject(new Error("Choose a valid concern status."));
    }

    var reply = String(response == null ? "" : response).trim();
    if (reply.length > 2000) {
      return Promise.reject(new Error("The response must be 2000 characters or fewer."));
    }

    var concern = data.concerns.filter(function (item) {
      return item.id === concernId;
    })[0];
    if (!concern) {
      return Promise.reject(new Error("That concern could not be found."));
    }

    return db
      .collection("concerns")
      .doc(concernId)
      .update({
        status: status,
        response: reply,
        updatedAt: nowIso()
      })
      .then(function () {
        concern.status = status;
        concern.response = reply;
        concern.updatedAt = nowIso();
        return markNotificationsForRecordRead(concernId, currentUser.id);
      })
      .then(function () {
        notifyData();
        return concern;
      });
  }

  function deleteConcernAsAdmin(adminUserId, concernId) {
    requireAdmin();
    return db
      .collection("concerns")
      .doc(concernId)
      .delete()
      .then(function () {
        data.concerns = data.concerns.filter(function (item) {
          return item.id !== concernId;
        });
        return removeNotificationsForRecord(concernId);
      })
      .then(function () {
        notifyData();
        return true;
      });
  }

  function setUserRole(adminUserId, targetUserId, role) {
    requireAdmin();
    if (role !== "admin" && role !== "resident") {
      return Promise.reject(new Error("Choose a valid account role."));
    }
    if (currentUser.id === targetUserId && role !== "admin") {
      return Promise.reject(
        new Error(
          "You cannot remove your own administrator access. Ask another administrator to do it."
        )
      );
    }

    var target = findResident(targetUserId);
    if (!target) {
      return Promise.reject(new Error("That resident account could not be found."));
    }

    if (role === "resident" && target.role === "admin") {
      var adminCount = data.users.filter(function (user) {
        return user.role === "admin";
      }).length;
      if (adminCount <= 1) {
        return Promise.reject(new Error("At least one administrator is required."));
      }
    }

    return db
      .collection("users")
      .doc(targetUserId)
      .update({ role: role })
      .then(function () {
        target.role = role;
        notifyData();
        return publicUser(target, targetUserId);
      });
  }

  function listAnnouncements() {
    return data.announcements
      .slice()
      .sort(function (a, b) {
        var byDate = new Date(b.publishedAt) - new Date(a.publishedAt);
        if (byDate !== 0) return byDate;
        return new Date(b.createdAt) - new Date(a.createdAt);
      })
      .map(function (announcement) {
        return Object.assign({}, announcement);
      });
  }

  function validateAnnouncementInput(input) {
    var title = cleanLine(input.title, 120, "Title");
    var category = cleanLine(input.category, 40, "Category");
    var body = cleanMessage(input.body, 3000, "Announcement text");
    var publishedAt = String(input.publishedAt || "").trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(publishedAt)) {
      throw new Error("Choose a valid date for the announcement.");
    }
    if (local.ANNOUNCEMENT_CATEGORIES.indexOf(category) === -1) {
      throw new Error("Choose a valid announcement category.");
    }

    return {
      title: title,
      category: category,
      body: body,
      publishedAt: publishedAt
    };
  }

  function createAnnouncement(adminUserId, input) {
    requireAdmin();
    var values;

    try {
      values = validateAnnouncementInput(input);
    } catch (error) {
      return Promise.reject(error);
    }

    return nextReference("ANN", "announcement").then(function (referenceNo) {
      var ref = db.collection("announcements").doc();
      var timestamp = nowIso();
      var announcement = {
        title: values.title,
        category: values.category,
        body: values.body,
        publishedAt: values.publishedAt,
        authorId: currentUser.id,
        authorName: currentUser.fullName,
        referenceNo: referenceNo,
        createdAt: timestamp,
        updatedAt: timestamp
      };

      return ref.set(announcement).then(function () {
        var saved = Object.assign({ id: ref.id }, announcement);
        data.announcements.push(saved);
        notifyData();
        return saved;
      });
    });
  }

  function updateAnnouncement(adminUserId, announcementId, input) {
    requireAdmin();
    var values;

    try {
      values = validateAnnouncementInput(input);
    } catch (error) {
      return Promise.reject(error);
    }

    var announcement = data.announcements.filter(function (item) {
      return item.id === announcementId;
    })[0];
    if (!announcement) {
      return Promise.reject(new Error("That announcement could not be found."));
    }

    return db
      .collection("announcements")
      .doc(announcementId)
      .update({
        title: values.title,
        category: values.category,
        body: values.body,
        publishedAt: values.publishedAt,
        updatedAt: nowIso(),
        updatedByName: currentUser.fullName
      })
      .then(function () {
        announcement.title = values.title;
        announcement.category = values.category;
        announcement.body = values.body;
        announcement.publishedAt = values.publishedAt;
        announcement.updatedAt = nowIso();
        announcement.updatedByName = currentUser.fullName;
        notifyData();
        return announcement;
      });
  }

  function deleteAnnouncement(adminUserId, announcementId) {
    requireAdmin();
    return db
      .collection("announcements")
      .doc(announcementId)
      .delete()
      .then(function () {
        data.announcements = data.announcements.filter(function (item) {
          return item.id !== announcementId;
        });
        notifyData();
        return true;
      });
  }

  function claimAdmin(userId) {
    return Promise.reject(
      new Error(
        "Administrator roles are managed in Firestore. Set users/{uid}.role to \"admin\" in the Firebase Console."
      )
    );
  }

  function resetDatabase() {
    return logout();
  }

  /* ---------- Publish the Firebase implementation ---------- */

  local.getCurrentUser = function () {
    return currentUser;
  };
  local.registerUser = registerUser;
  local.loginUser = loginUser;
  local.logout = logout;
  local.createRequest = createRequest;
  local.createConcern = createConcern;
  local.listRequests = listRequests;
  local.listConcerns = listConcerns;
  local.cancelRequest = cancelRequest;
  local.cancelConcern = cancelConcern;
  local.hasAdmin = function () {
    return currentUser ? currentUser.role === "admin" : false;
  };
  local.claimAdmin = claimAdmin;
  local.listResidents = listResidents;
  local.listAllRequests = listAllRequests;
  local.listAllConcerns = listAllConcerns;
  local.listNotifications = listNotifications;
  local.countUnreadNotifications = countUnreadNotifications;
  local.markNotificationRead = markNotificationRead;
  local.markAllNotificationsRead = markAllNotificationsRead;
  local.updateRequestStatus = updateRequestStatus;
  local.updateConcernStatus = updateConcernStatus;
  local.deleteRequestAsAdmin = deleteRequestAsAdmin;
  local.deleteConcernAsAdmin = deleteConcernAsAdmin;
  local.setUserRole = setUserRole;
  local.listAnnouncements = listAnnouncements;
  local.createAnnouncement = createAnnouncement;
  local.updateAnnouncement = updateAnnouncement;
  local.deleteAnnouncement = deleteAnnouncement;
  local.resetDatabase = resetDatabase;
  local.onData = function (callback) {
    if (typeof callback !== "function") return function () {};
    global.addEventListener("bsl:data", callback);
    return function () {
      global.removeEventListener("bsl:data", callback);
    };
  };

  /* ---------- Start Firebase ---------- */

  loadSdk()
    .then(function () {
      app = firebase.initializeApp(config);
      auth = firebase.auth();
      db = firebase.firestore();

      try {
        if (
          firebase.messaging &&
          (!firebase.messaging.isSupported || firebase.messaging.isSupported())
        ) {
          messaging = firebase.messaging();
        }
      } catch (error) {
        messaging = null;
      }

      auth.onAuthStateChanged(function (firebaseUser) {
        if (!firebaseUser) {
          currentUser = null;
          currentProfile = null;
          messagingStarted = false;
          stopListeners();
          loadPublicData()
            .then(function () {
              startListeners();
              finishReady();
              notifyData();
            })
            .catch(function (error) {
              notifyError(error);
              finishReady();
            });
          return;
        }

        ensureProfile(firebaseUser)
          .then(function (profile) {
            currentProfile = profile;
            currentUser = publicUser(profile, firebaseUser.uid);
            return loadUserData();
          })
          .then(function () {
            startListeners();
            finishReady();
            notifyData();
            initMessaging();
          })
          .catch(function (error) {
            notifyError(error);
            finishReady();
          });
      });
    })
    .catch(function (error) {
      notifyError(error);
      finishReady();
    });
})(window);
