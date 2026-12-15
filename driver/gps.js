import { getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, addDoc, serverTimestamp, doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const start = document.getElementById("gpsStart");
const stop = document.getElementById("gpsStop");
const status = document.getElementById("gpsStatus");
let watchId = null;
let retryTimer = null;
let currentUser = null;
let driverProfile = null;
let gpsMap = null;
let gpsRoute = null;
let gpsPath = [];
let trackingSessionId = null;
let trackingStartedAt = null;
let lastGpsPoint = null;
let saving = false;
let pendingPosition = null;
const activeStudents = new Map();

function setStatus(message) {
  if (status) status.textContent = message;
  if (start) start.disabled = activeStudents.size === 0 || watchId !== null;
  if (stop) stop.disabled = watchId === null;
}

function updateGpsMap(position) {
  if (!window.L || !document.getElementById("driverGpsMap")) return;
  if (!gpsMap) {
    gpsMap = L.map("driverGpsMap").setView([position.latitude, position.longitude], 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "© OpenStreetMap"
    }).addTo(gpsMap);
    gpsRoute = L.polyline([], { color: "#0878e8", weight: 6, opacity: 0.95 }).addTo(gpsMap);
  }
  gpsPath.push([position.latitude, position.longitude]);
  gpsRoute.setLatLngs(gpsPath);
  gpsMap.setView([position.latitude, position.longitude], Math.max(gpsMap.getZoom(), 15));
  if (!lastGpsPoint) {
    L.circleMarker([position.latitude, position.longitude], {
      radius: 7, color: "#0878e8", fillColor: "#0878e8", fillOpacity: 1
    }).addTo(gpsMap).bindPopup("Journey start");
  }
  lastGpsPoint = position;
}

function stopGpsWatch(message = "GPS tracking is stopped.") {
  if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
  setStatus(message);
}

function scheduleGpsRetry(error) {
  watchId = null;
  if (error && error.code === 1) {
    setStatus("Location permission is denied. Allow location access for this driver app, then press Resume GPS.");
    return;
  }
  setStatus("GPS signal interrupted. Retrying automatically in 5 seconds… " + (error?.message || ""));
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (activeStudents.size > 0 && currentUser && document.visibilityState !== "prerender") startGpsWatch(true);
  }, 5000);
}

async function savePosition(position) {
  if (!currentUser || activeStudents.size === 0) return;
  const c = position.coords;
  if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) {
    setStatus("GPS returned invalid coordinates. Waiting for a valid location fix…");
    return;
  }
  const recordedAt = new Date(position.timestamp || Date.now()).toISOString();
  const speedKmh = c.speed == null || !Number.isFinite(c.speed)
    ? null : Math.round(c.speed * 3.6 * 10) / 10;
  const point = { latitude: c.latitude, longitude: c.longitude };
  updateGpsMap(point);

  const studentsAtThisPoint = [...activeStudents.entries()];
  for (const [studentId, studentName] of studentsAtThisPoint) {
    if (!activeStudents.has(studentId)) continue;
    await addDoc(collection(db, "movement_history"), {
      type: "vehicle-location",
      studentId,
      studentName,
      driverUid: currentUser.uid,
      schoolId: driverProfile.schoolId,
      driverName: driverProfile.name || currentUser.displayName || "Driver",
      driverEmail: currentUser.email || "",
      driverPhone: driverProfile.phone || "",
      driverVehicle: driverProfile.vehicle || "",
      vehicle: driverProfile.vehicle || "",
      route: driverProfile.route || "",
      latitude: c.latitude,
      longitude: c.longitude,
      accuracy: Number.isFinite(c.accuracy) ? c.accuracy : null,
      speed: c.speed == null ? null : c.speed,
      speedKmh,
      recordedAt,
      trackingSessionId,
      trackingStartedAt,
      createdAt: serverTimestamp()
    });
  }
  setStatus("GPS RECORDING · " + activeStudents.size + " student(s) · " +
    (speedKmh == null ? "Speed unavailable" : speedKmh + " km/h") +
    " · " + new Date(recordedAt).toLocaleTimeString() +
    " · Accuracy " + (Number.isFinite(c.accuracy) ? Math.round(c.accuracy) + " m" : "unavailable") +
    ". Keep the app open during the trip.");
}

async function drainPositionQueue() {
  if (saving || !pendingPosition) return;
  saving = true;
  try {
    while (pendingPosition && activeStudents.size > 0) {
      const next = pendingPosition;
      pendingPosition = null;
      await savePosition(next);
    }
  } catch (error) {
    setStatus("GPS location was received but could not be saved: " + error.message +
      ". Check internet connection and Firestore access.");
  } finally {
    saving = false;
    if (pendingPosition && activeStudents.size > 0) drainPositionQueue();
  }
}

function startGpsWatch(isRetry = false) {
  if (watchId !== null || activeStudents.size === 0) return;
  if (!currentUser || !driverProfile?.schoolId || driverProfile.role !== "driver") {
    setStatus("GPS cannot start: sign in with a driver account assigned to a school.");
    return;
  }
  if (!("geolocation" in navigator)) {
    setStatus("This device/browser does not support GPS location.");
    return;
  }
  if (!window.isSecureContext) {
    setStatus("GPS requires the secure HTTPS driver website.");
    return;
  }
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
  if (!trackingSessionId) {
    gpsPath = [];
    lastGpsPoint = null;
    trackingSessionId = "gps-" + Date.now() + "-" + currentUser.uid.slice(0, 8);
    trackingStartedAt = new Date().toISOString();
    if (gpsRoute) gpsRoute.setLatLngs([]);
  }
  setStatus(isRetry ? "Reconnecting to GPS…" : "A student has been picked up. Waiting for the first GPS location…");
  try {
    watchId = navigator.geolocation.watchPosition(position => {
      pendingPosition = position;
      drainPositionQueue();
    }, error => {
      scheduleGpsRetry(error);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
    if (watchId === null) scheduleGpsRetry({ message: "The device did not start GPS." });
    else setStatus("GPS requested. Waiting for a location fix…");
  } catch (error) {
    scheduleGpsRetry(error);
  }
}

function handleStudentMovement(event) {
  const detail = event.detail || {};
  const studentId = detail.studentId;
  if (detail.action === "end-trip") {
    activeStudents.clear();
    pendingPosition = null;
    trackingSessionId = null;
    trackingStartedAt = null;
    stopGpsWatch("Trip ended. GPS tracking has stopped.");
    return;
  }
  if (!studentId) return;
  if (detail.action === "picked") {
    activeStudents.set(studentId, detail.studentName || studentId);
    if (activeStudents.size === 1) startGpsWatch();
    else setStatus("GPS recording for " + activeStudents.size + " picked-up student(s).");
  } else if (detail.action === "dropped") {
    activeStudents.delete(studentId);
    if (activeStudents.size === 0) {
      pendingPosition = null;
      trackingSessionId = null;
      trackingStartedAt = null;
      stopGpsWatch("All picked-up students have been dropped. GPS tracking stopped.");
    } else {
      setStatus("Student dropped. GPS continues for " + activeStudents.size + " remaining student(s).");
    }
  }
}

window.addEventListener("student-movement:gps", handleStudentMovement);
start?.addEventListener("click", () => {
  if (activeStudents.size) startGpsWatch();
  else setStatus("GPS starts automatically when a student is marked as picked up.");
});
stop?.addEventListener("click", () => stopGpsWatch("GPS manually paused. Press Resume GPS to continue."));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && activeStudents.size > 0 && watchId === null && retryTimer === null) {
    startGpsWatch(true);
  }
});
window.addEventListener("pageshow", () => {
  if (activeStudents.size > 0 && watchId === null && retryTimer === null) startGpsWatch(true);
});

onAuthStateChanged(auth, async user => {
  currentUser = user;
  driverProfile = null;
  activeStudents.clear();
  pendingPosition = null;
  trackingSessionId = null;
  trackingStartedAt = null;
  stopGpsWatch(user ? "Verifying driver account…" : "Sign in to enable GPS tracking.");
  if (!user) return;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    driverProfile = snap.exists() ? snap.data() : null;
    if (!driverProfile?.schoolId || driverProfile.role !== "driver" || driverProfile.active === false) {
      setStatus("This account is not an active driver assigned to a school. GPS is unavailable.");
      stopGpsWatch(null);
    } else {
      setStatus("GPS is ready. It starts automatically when a student is picked up.");
    }
  } catch (error) {
    setStatus("Could not verify driver account: " + error.message);
    stopGpsWatch(null);
  }
});
