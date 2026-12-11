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
let saving = false;
let driverProfile = null;
let gpsMap = null;
let gpsRoute = null;
let gpsPath = [];
let trackingSessionId = null;
let trackingStartedAt = null;
let lastGpsPoint = null;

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

onAuthStateChanged(auth, async user => {
  currentUser = user; driverProfile = null;
  if (!user) { stopTracking(); return; }
  try { const snap = await getDoc(doc(db, "users", user.uid)); driverProfile = snap.exists() ? snap.data() : null; if (!driverProfile?.schoolId || driverProfile.role !== "driver") { status.textContent = "This driver account is not assigned to a school."; stopTracking(); } }
  catch (e) { status.textContent = "Could not verify driver school: " + e.message; stopTracking(); }
});

function stopTracking() {
  if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  if (start) start.disabled = !currentUser;
  if (stop) stop.disabled = true;
  if (status) status.textContent = "GPS tracking is stopped.";
}

start?.addEventListener("click", () => {
  if (!currentUser || !driverProfile?.schoolId) { status.textContent = "Sign in with an assigned school driver account before starting GPS."; return; }
  if (!document.getElementById("gpsStudent")?.value) { status.textContent = "Select the child being transported so their parent can see the live map."; return; }
  if (!("geolocation" in navigator)) { status.textContent = "This browser does not support GPS location."; return; }
  if (!window.isSecureContext) { status.textContent = "GPS requires a secure HTTPS website."; return; }
  if (watchId !== null) return;
  gpsPath = []; lastGpsPoint = null;
  trackingSessionId = "gps-" + Date.now() + "-" + currentUser.uid.slice(0, 8);
  trackingStartedAt = new Date().toISOString();
  if (gpsRoute) gpsRoute.setLatLngs([]);
  status.textContent = "Waiting for GPS permission and location…";
  watchId = navigator.geolocation.watchPosition(async position => {
    if (!currentUser || saving) return;
    saving = true;
    const c = position.coords;
    const recordedAt = new Date(position.timestamp || Date.now()).toISOString();
    const speedKmh = c.speed == null || !Number.isFinite(c.speed) ? null : Math.round(c.speed * 3.6 * 10) / 10;
    updateGpsMap({ latitude: c.latitude, longitude: c.longitude });
    try {
      await addDoc(collection(db, "movement_history"), {
        type: "vehicle-location",
        studentId: document.getElementById("gpsStudent")?.value || "",
        studentName: document.getElementById("gpsStudent")?.selectedOptions?.[0]?.textContent || "",
        driverUid: currentUser.uid,
        schoolId: driverProfile.schoolId,
        driverEmail: currentUser.email || "",
        vehicle: document.getElementById("vehicle")?.value.trim() || "",
        route: document.getElementById("route")?.value.trim() || "",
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
      status.textContent = "GPS saved · " + (speedKmh == null ? "Speed unavailable" : speedKmh + " km/h") + " · " + new Date(recordedAt).toLocaleTimeString() + " · Accuracy " + Math.round(c.accuracy) + " m.";
      start.disabled = true;
      stop.disabled = false;
    } catch (error) {
      status.textContent = "Could not save GPS location: " + error.message;
    } finally {
      saving = false;
    }
  }, error => {
    status.textContent = "GPS error: " + error.message;
    stopTracking();
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  start.disabled = true;
  stop.disabled = false;
  status.textContent = "GPS tracking is active. Keep this page open.";
});
stop?.addEventListener("click", stopTracking);
