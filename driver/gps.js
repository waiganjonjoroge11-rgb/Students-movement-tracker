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
let currentUser = null;
let driverProfile = null;
let gpsMap = null;
let gpsRoute = null;
let gpsPath = [];
let trackingSessionId = null;
let trackingStartedAt = null;
let lastGpsPoint = null;
let saving = false;
const activeStudents = new Map();

function updateGpsMap(position) {
  if (!window.L || !document.getElementById("driverGpsMap")) return;
  if (!gpsMap) {
    gpsMap = L.map("driverGpsMap").setView([position.latitude, position.longitude], 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(gpsMap);
    gpsRoute = L.polyline([], { color: "#0878e8", weight: 6, opacity: 0.95 }).addTo(gpsMap);
  }
  gpsPath.push([position.latitude, position.longitude]);
  gpsRoute.setLatLngs(gpsPath);
  gpsMap.setView([position.latitude, position.longitude], Math.max(gpsMap.getZoom(), 15));
  if (!lastGpsPoint) L.circleMarker([position.latitude, position.longitude], { radius: 7, color: "#0878e8", fillColor: "#0878e8", fillOpacity: 1 }).addTo(gpsMap).bindPopup("Journey start");
  lastGpsPoint = position;
}

function setStatus(message) {
  if (status) status.textContent = message;
  if (start) start.disabled = activeStudents.size === 0 || watchId !== null;
  if (stop) stop.disabled = watchId === null;
}

function stopGpsWatch(message = "No picked-up students are currently being tracked. GPS is stopped.") {
  if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  if (message) setStatus(message);
}

function startGpsWatch() {
  if (watchId !== null || activeStudents.size === 0) return;
  if (!currentUser || !driverProfile?.schoolId) {
    setStatus("Sign in with an assigned school driver account before GPS can start.");
    return;
  }
  if (!("geolocation" in navigator)) {
    setStatus("This browser does not support GPS location.");
    return;
  }
  if (!window.isSecureContext) {
    setStatus("GPS requires a secure HTTPS website.");
    return;
  }
  gpsPath = [];
  lastGpsPoint = null;
  trackingSessionId = "gps-" + Date.now() + "-" + currentUser.uid.slice(0, 8);
  trackingStartedAt = new Date().toISOString();
  if (gpsRoute) gpsRoute.setLatLngs([]);
  setStatus("A student has been picked up. Starting GPS automatically; allow location access.");
  watchId = navigator.geolocation.watchPosition(async position => {
    if (!currentUser || saving || activeStudents.size === 0) return;
    saving = true;
    const c = position.coords;
    const recordedAt = new Date(position.timestamp || Date.now()).toISOString();
    const speedKmh = c.speed == null || !Number.isFinite(c.speed) ? null : Math.round(c.speed * 3.6 * 10) / 10;
    updateGpsMap({ latitude: c.latitude, longitude: c.longitude });
    const studentsAtThisPoint = [...activeStudents.entries()];
    try {
      for (const [studentId, studentName] of studentsAtThisPoint) {
        // A dropped child is removed immediately and receives no later GPS points.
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
          accuracy: c.accuracy,
          speed: c.speed == null ? null : c.speed,
          speedKmh,
          recordedAt,
          trackingSessionId,
          trackingStartedAt,
          createdAt: serverTimestamp()
        });
      }
      setStatus("Automatic GPS active for " + activeStudents.size + " picked-up student(s) · " +
        (speedKmh == null ? "Speed unavailable" : speedKmh + " km/h") + " · " +
        new Date(recordedAt).toLocaleTimeString() + " · Accuracy " + Math.round(c.accuracy) + " m.");
    } catch (error) {
      setStatus("Could not save GPS location: " + error.message);
    } finally {
      saving = false;
    }
  }, error => {
    stopGpsWatch("GPS error: " + error.message + ". Check location permission and GPS settings.");
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  setStatus("GPS automatically started for " + activeStudents.size + " picked-up student(s). Keep this page open.");
}

function handleStudentMovement(event) {
  const detail = event.detail || {};
  const studentId = detail.studentId;
  if (detail.action === "end-trip") {
    activeStudents.clear();
    stopGpsWatch("Trip ended by the driver. Automatic GPS tracking has stopped.");
    return;
  }
  if (!studentId) return;
  if (detail.action === "picked") {
    activeStudents.set(studentId, detail.studentName || studentId);
    if (activeStudents.size === 1) startGpsWatch();
    else setStatus("Automatic GPS active for " + activeStudents.size + " picked-up student(s).");
  } else if (detail.action === "dropped") {
    activeStudents.delete(studentId);
    if (activeStudents.size === 0) {
      stopGpsWatch("All picked-up students have been dropped. GPS tracking stopped automatically.");
    } else {
      setStatus("Child dropped. GPS continues for " + activeStudents.size + " remaining picked-up student(s).");
    }
  }
}

window.addEventListener("student-movement:gps", handleStudentMovement);

onAuthStateChanged(auth, async user => {
  currentUser = user;
  driverProfile = null;
  activeStudents.clear();
  stopGpsWatch(user ? "Loading driver profile before automatic GPS tracking…" : "Sign in to enable automatic GPS tracking.");
  if (!user) return;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    driverProfile = snap.exists() ? snap.data() : null;
    if (!driverProfile?.schoolId || driverProfile.role !== "driver") {
      setStatus("This driver account is not assigned to a school. GPS is unavailable.");
      stopGpsWatch(null);
    } else {
      setStatus("GPS is ready. It will start automatically when you mark a child as picked up.");
    }
  } catch (e) {
    setStatus("Could not verify driver school: " + e.message);
    stopGpsWatch(null);
  }
});

start?.addEventListener("click", () => {
  if (activeStudents.size) startGpsWatch();
  else setStatus("GPS starts automatically after you mark a child as picked up.");
});
stop?.addEventListener("click", () => {
  stopGpsWatch("GPS manually paused. It will resume when the next child is picked up.");
});
