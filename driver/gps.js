import { getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, onIdTokenChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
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
let lastSpeedSample = null;
let saving = false;
let pendingPosition = null;
const activeStudents = new Map();
const studentDistance = new Map();
const RATE_PER_KM_KSH = 100;
function distanceKm(a,b){const rad=v=>v*Math.PI/180,dLat=rad(b.latitude-a.latitude),dLon=rad(b.longitude-a.longitude),lat1=rad(a.latitude),lat2=rad(b.latitude),h=Math.sin(dLat/2)**2+Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLon/2)**2;return 6371*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h));}
const ACTIVE_SESSION_KEY = "smt-driver-active-session-v1";
function persistActiveSession() {
  try {
    if (!currentUser || activeStudents.size === 0) {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      return;
    }
    localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify({
      uid: currentUser.uid,
      students: [...activeStudents.entries()],
      studentDistance: [...studentDistance.entries()],
      trackingSessionId,
      trackingStartedAt
    }));
  } catch (error) {
    console.warn("Could not persist active GPS session:", error);
  }
}
function restoreActiveSession(uid) {
  try {
    const saved = JSON.parse(localStorage.getItem(ACTIVE_SESSION_KEY) || "null");
    if (!saved || saved.uid !== uid || !Array.isArray(saved.students)) return false;
    for (const entry of saved.students) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
        activeStudents.set(entry[0], entry[1]);
      }
    }
    studentDistance.clear();
    for (const entry of (Array.isArray(saved.studentDistance) ? saved.studentDistance : [])) if (Array.isArray(entry) && typeof entry[0] === "string" && entry[1] && Number.isFinite(Number(entry[1].distanceKm))) studentDistance.set(entry[0], entry[1]);
    for (const [id] of activeStudents) if (!studentDistance.has(id)) studentDistance.set(id, { distanceKm: 0, lastPoint: null, lastTimestamp: null });
    if (!activeStudents.size) return false;
    trackingSessionId = typeof saved.trackingSessionId === "string" ? saved.trackingSessionId : null;
    trackingStartedAt = typeof saved.trackingStartedAt === "string" ? saved.trackingStartedAt : null;
    return true;
  } catch (error) {
    console.warn("Could not restore active GPS session:", error);
    localStorage.removeItem(ACTIVE_SESSION_KEY);
    return false;
  }
}
let nativeApp = false;
let nativeParentOrigin = "";

async function notifyNativeGps(action) {
  if (!nativeApp || !currentUser) return;
  try {
    const token = await currentUser.getIdToken();
    window.parent.postMessage({
      type: "smt-native-gps-session",
      action,
      token,
      driverUid: currentUser.uid,
      driverEmail: currentUser.email || "",
      profile: driverProfile || {},
      students: [...activeStudents.entries()].map(([studentId, studentName]) => ({ studentId, studentName })),
      trackingSessionId,
      trackingStartedAt
    }, nativeParentOrigin);
  } catch (error) {
    setStatus("Could not start native background GPS: " + error.message);
  }
}

window.addEventListener("message", event => {
  if (event.source !== window.parent) return;
  const data = event.data || {};
  if (data.type === "smt-native-gps-ready") {
    if (!/^https?:\/\/localhost(?::\d+)?$/.test(event.origin)) return;
    nativeParentOrigin = event.origin;
    nativeApp = true;
    if (activeStudents.size > 0) notifyNativeGps("start");
    return;
  }
  if (!nativeApp || event.origin !== nativeParentOrigin) return;
  if (data.type !== "smt-native-gps-position" || !data.position) return;
  const p = data.position;
  const point = { latitude: Number(p.latitude), longitude: Number(p.longitude) };
  if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) return;
  const speedKmh = Number.isFinite(Number(p.speed)) && Number(p.speed) >= 0
    ? Math.round(Number(p.speed) * 36) / 10 : null;
  updateGpsMap(point, speedKmh, p.recordedAt || new Date().toISOString());
  setStatus("BACKGROUND GPS RECORDING · " + activeStudents.size + " student(s) · " +
    (speedKmh == null ? "Speed unavailable" : speedKmh + " km/h") +
    " · " + new Date(p.recordedAt || Date.now()).toLocaleTimeString());
});


function setStatus(message) {
  if (status) status.textContent = message;
  if (start) start.disabled = activeStudents.size === 0 || watchId !== null;
  if (stop) stop.disabled = watchId === null;
}

function updateGpsMap(position, speedKmh = null, recordedAt = null) {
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
  const speedLabel = speedKmh == null ? "Speed unavailable" : speedKmh.toFixed(1) + " km/h";
  const timeLabel = recordedAt ? new Date(recordedAt).toLocaleTimeString() : "Time unavailable";
  L.circleMarker([position.latitude, position.longitude], { radius: 5, color: "#075eb5", fillColor: "#ffffff", fillOpacity: 1, weight: 2 }).addTo(gpsMap).bindPopup("<b>" + speedLabel + "</b><br>" + timeLabel);
  lastGpsPoint = position;
}

function stopGpsWatch(message = "GPS tracking is stopped.") {
  if (nativeApp && watchId === "native") notifyNativeGps("stop");
  if (watchId !== null && watchId !== "native" && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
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
  const recordedMs = Number(position.timestamp) || Date.now();
  const recordedAt = new Date(recordedMs).toISOString();
  let speedKmh = Number.isFinite(c.speed) && c.speed >= 0 ? c.speed * 3.6 : null;
  // Derive speed from consecutive accurate GPS fixes when the device omits coords.speed.
  const accuracy = Number.isFinite(c.accuracy) ? c.accuracy : null;
  const sample = { latitude: c.latitude, longitude: c.longitude, timestamp: recordedMs };
  if (speedKmh == null && accuracy !== null && accuracy <= 100 && lastSpeedSample) {
    const elapsedSeconds = (recordedMs - lastSpeedSample.timestamp) / 1000;
    if (elapsedSeconds >= 1 && elapsedSeconds <= 120) {
      const toRad = value => value * Math.PI / 180;
      const dLat = toRad(sample.latitude - lastSpeedSample.latitude);
      const dLon = toRad(sample.longitude - lastSpeedSample.longitude);
      const lat1 = toRad(lastSpeedSample.latitude);
      const lat2 = toRad(sample.latitude);
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
      const distanceMetres = 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      speedKmh = distanceMetres < 5 ? 0 : distanceMetres / elapsedSeconds * 3.6;
      if (!Number.isFinite(speedKmh) || speedKmh > 180) speedKmh = null;
    }
  }
  if (accuracy !== null && accuracy <= 100) lastSpeedSample = sample;
  speedKmh = speedKmh == null ? null : Math.round(speedKmh * 10) / 10;
  const point = { latitude: c.latitude, longitude: c.longitude };
  updateGpsMap(point, speedKmh, recordedAt);

  const studentsAtThisPoint = [...activeStudents.entries()];
  for (const [studentId, studentName] of studentsAtThisPoint) {
    if (!activeStudents.has(studentId)) continue;
    const meter = studentDistance.get(studentId) || { distanceKm: 0, lastPoint: null, lastTimestamp: null };
    if (accuracy !== null && accuracy <= 35) {
      if (meter.lastPoint && meter.lastTimestamp) {
        const elapsed = (recordedMs - meter.lastTimestamp) / 1000;
        const segment = distanceKm(meter.lastPoint, point);
        const speed = elapsed > 0 ? segment * 3600 / elapsed : Infinity;
        if (elapsed >= 1 && elapsed <= 120 && segment >= 0.005 && speed <= 120) meter.distanceKm += segment;
      }
      meter.lastPoint = point;
      meter.lastTimestamp = recordedMs;
    }
    studentDistance.set(studentId, meter);
    persistActiveSession();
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
      accuracy,
      speed: speedKmh == null ? null : speedKmh / 3.6,
      speedKmh,
      recordedAt,
      trackingSessionId,
      trackingStartedAt,
      distanceKm: Math.round(meter.distanceKm * 1000) / 1000,
      transportRateKshPerKm: RATE_PER_KM_KSH,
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
  if (!currentUser || !driverProfile?.schoolId || !["driver", "child_minder"].includes(driverProfile.role)) {
    setStatus("GPS cannot start: sign in with an active driver or child minder account assigned to a school.");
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
    lastSpeedSample = null;
    trackingSessionId = "gps-" + Date.now() + "-" + currentUser.uid.slice(0, 8);
    trackingStartedAt = new Date().toISOString();
    if (gpsRoute) gpsRoute.setLatLngs([]);
  }
  if (nativeApp) {
    watchId = "native";
    notifyNativeGps("start");
    setStatus("Starting Android background GPS service…");
    return;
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

async function saveDistanceSummary(studentId, studentName, endReason) {
  if (!currentUser || !driverProfile?.schoolId || !activeStudents.has(studentId)) return;
  const meter = studentDistance.get(studentId) || { distanceKm: 0 };
  const km = Math.round(Math.max(0, Number(meter.distanceKm) || 0) * 1000) / 1000;
  if (km <= 0) return;
  await addDoc(collection(db, "movement_history"), {
    type: "transport-distance-summary", studentId, studentName,
    driverUid: currentUser.uid, schoolId: driverProfile.schoolId,
    driverName: driverProfile.name || currentUser.displayName || "Driver",
    vehicle: driverProfile.vehicle || "", route: driverProfile.route || "",
    trackingSessionId, trackingStartedAt, endedAt: new Date().toISOString(),
    endReason, distanceKm: km, rateKshPerKm: RATE_PER_KM_KSH,
    amountKsh: Math.round(km * RATE_PER_KM_KSH), currency: "KES",
    billingStatus: "pending-school-review",
    calculation: "GPS distance while student was on board", createdAt: serverTimestamp()
  });
}
async function handleStudentMovement(event) {
  const detail = event.detail || {};
  const studentId = detail.studentId;
  if (detail.action === "end-trip") {
    notifyNativeGps("stop");
    for (const [id, name] of activeStudents.entries()) await saveDistanceSummary(id, name, "journey-ended");
    activeStudents.clear();
    studentDistance.clear();
    persistActiveSession();
    pendingPosition = null;
    trackingSessionId = null;
    trackingStartedAt = null;
    lastSpeedSample = null;
    stopGpsWatch("Trip ended. GPS tracking has stopped.");
    return;
  }
  if (!studentId) return;
  if (detail.action === "picked") {
    activeStudents.set(studentId, detail.studentName || studentId);
    studentDistance.set(studentId, { distanceKm: 0, lastPoint: null, lastTimestamp: null });
    persistActiveSession();
    if (activeStudents.size === 1) startGpsWatch();
    else {
      if (nativeApp) notifyNativeGps("start");
      setStatus("GPS recording for " + activeStudents.size + " picked-up student(s).");
    }
  } else if (detail.action === "dropped") {
    await saveDistanceSummary(studentId, activeStudents.get(studentId) || detail.studentName || studentId, "dropped-off");
    activeStudents.delete(studentId);
    studentDistance.delete(studentId);
    persistActiveSession();
    if (nativeApp) notifyNativeGps(activeStudents.size === 0 ? "stop" : "start");
    if (activeStudents.size === 0) {
      pendingPosition = null;
      trackingSessionId = null;
      trackingStartedAt = null;
      lastSpeedSample = null;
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

onIdTokenChanged(auth, user => {
  if (user && activeStudents.size > 0) {
    currentUser = user;
    notifyNativeGps("start");
  }
});

onAuthStateChanged(auth, async user => {
  const previousUid = currentUser?.uid || null;
  if (previousUid && user?.uid !== previousUid) localStorage.removeItem(ACTIVE_SESSION_KEY);
  currentUser = user;
  driverProfile = null;
  activeStudents.clear();
  studentDistance.clear();
  pendingPosition = null;
  trackingSessionId = null;
  trackingStartedAt = null;
  lastSpeedSample = null;
  stopGpsWatch(user ? "Verifying driver account…" : "Sign in to enable GPS tracking.");
  if (!user) {
    localStorage.removeItem(ACTIVE_SESSION_KEY);
    return;
  }
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    driverProfile = snap.exists() ? snap.data() : null;
    if (!driverProfile?.schoolId || !["driver", "child_minder"].includes(driverProfile.role) || driverProfile.active === false) {
      setStatus("This account is not an active driver or child minder assigned to a school. GPS is unavailable.");
      stopGpsWatch(null);
    } else {
      const restored = restoreActiveSession(user.uid);
      setStatus(restored
        ? "Restored active journey. Reconnecting GPS for " + activeStudents.size + " student(s)…"
        : "GPS is ready. It starts automatically when a student is picked up.");
      if (activeStudents.size > 0) startGpsWatch();
    }
  } catch (error) {
    setStatus("Could not verify driver account: " + error.message);
    stopGpsWatch(null);
  }
});
