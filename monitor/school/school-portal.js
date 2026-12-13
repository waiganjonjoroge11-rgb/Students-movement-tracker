import * as appSdk from 'firebase/app';
import * as authSdk from 'firebase/auth';
import * as firestoreSdk from 'firebase/firestore';
import {firebaseConfig} from '../firebase-config.js';
async function startSchoolPortal(){
try {
const {initializeApp}=appSdk;
const {getAuth,onAuthStateChanged,signInWithEmailAndPassword,sendPasswordResetEmail,signOut,createUserWithEmailAndPassword,setPersistence,browserLocalPersistence}=authSdk;
const {getFirestore,collection,doc,getDoc,getDocs,query,where,setDoc,addDoc,updateDoc,serverTimestamp,deleteDoc,writeBatch,onSnapshot}=firestoreSdk;

const app=initializeApp(firebaseConfig),auth=getAuth(app),db=getFirestore(app),$=id=>document.getElementById(id);
window.__schoolPortalStarted=true;clearTimeout(window.__schoolPortalWatchdog);const signinButton=document.getElementById('signin');if(signinButton)signinButton.disabled=false;const loginMessage=document.getElementById('loginMsg');if(loginMessage&&loginMessage.textContent.startsWith('The sign-in service is taking too long'))loginMessage.textContent='';
function withTimeout(promise,label,ms=18000){return Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+' timed out. Check your connection and try again.')),ms))])}
const secondaryApp=initializeApp(firebaseConfig,'school-account-creator'),secondaryAuth=getAuth(secondaryApp);
let deleteSchoolUser=null;
let profile=null,students=[],drivers=[],parents=[];
function status(id,msg){$(id).textContent=msg}
function row(body,values,action){const tr=document.createElement('tr');for(const v of values){const td=document.createElement('td');td.textContent=v||'—';tr.append(td)}if(action){const td=document.createElement('td'),b=document.createElement('button');b.type='button';b.textContent=action.label;b.style.background='#a52828';b.style.width='auto';b.onclick=action.onClick;td.append(b);tr.append(td)}body.append(tr)}
$('signin').onclick=async()=>{const b=$('signin'),email=$('email').value.trim().toLowerCase();if(!email){status('loginMsg','Enter the official school email first.');$('email').focus();return}if(!$('password').value){status('loginMsg','Enter the school account password.');$('password').focus();return}b.disabled=true;status('loginMsg','Signing in…');try{await withTimeout(setPersistence(auth,browserLocalPersistence),'Saving sign-in session',12000);await withTimeout(signInWithEmailAndPassword(auth,email,$('password').value),'School sign-in',18000);status('loginMsg','Sign-in successful. Checking your school profile…')}catch(e){const messages={'auth/invalid-credential':'Email or password is incorrect. Confirm the exact email used when the school was registered, then try again.','auth/invalid-login-credentials':'Email or password is incorrect. Confirm the exact email used when the school was registered, then try again.','auth/user-not-found':'No Firebase login exists for this email. Ask the central administrator to confirm the registered school email.','auth/wrong-password':'Incorrect password. Use Forgot password to reset it.','auth/too-many-requests':'Too many attempts. Wait a few minutes before trying again.','auth/network-request-failed':'Network error. Check your internet connection and try again.','auth/user-disabled':'This Firebase login is disabled. Ask the central administrator to reactivate it.'};status('loginMsg',messages[e.code]||('Sign-in failed ('+(e.code||'unknown')+'): '+(e.message||e)))}finally{b.disabled=false}};$('resetPassword').onclick=async()=>{const b=$('resetPassword'),email=$('email').value.trim().toLowerCase();if(!email){status('loginMsg','Enter the registered school email above, then tap Forgot password.');$('email').focus();return}b.disabled=true;status('loginMsg','Sending password reset email…');try{await sendPasswordResetEmail(auth,email);status('loginMsg','Password reset email sent to '+email+'. Check Inbox and Spam, then use the reset link and return here to sign in.')}catch(e){const messages={'auth/user-not-found':'No Firebase login exists for this email. Confirm the exact registered school email with the central administrator.','auth/invalid-email':'Enter a valid school email address.','auth/too-many-requests':'Too many reset requests. Wait a few minutes and try again.','auth/network-request-failed':'Network error. Check your internet connection and try again.'};status('loginMsg',messages[e.code]||('Password reset failed ('+(e.code||'unknown')+'): '+(e.message||e)))}finally{b.disabled=false}};
$('logout').onclick=()=>signOut(auth);
onAuthStateChanged(auth,async user=>{if(!user){profile=null;$('login').hidden=false;$('app').hidden=true;$('logout').hidden=true;return}$('signin').disabled=true;status('loginMsg','Checking school account…');try{const snap=await withTimeout(getDoc(doc(db,'users',user.uid)),'Checking your school account',18000);if(!snap.exists())throw new Error('No school profile is linked to this login. Ask the central administrator to repair the school account.');const data=snap.data();if(data.role!=='school_management'||data.active===false||typeof data.schoolId!=='string'||!data.schoolId.trim())throw new Error('This login is not linked to an active School Management account. Ask the central administrator to check its role, status and school ID.');profile={uid:user.uid,...data};$('schoolTitle').textContent=profile.schoolName||'Your school';$('schoolId').textContent='School ID: '+profile.schoolId;$('login').hidden=true;$('app').hidden=false;$('logout').hidden=false;status('loginMsg','');try{await withTimeout(refresh(),'Loading school records',25000)}catch(e){status('studentMsg','Dashboard data could not load: '+e.message)}try{await withTimeout(loadSchoolMovement(),'Loading school movement',25000)}catch(e){status('movementStatus','Movement history could not load: '+e.message)} }catch(e){status('loginMsg','Account verification failed: '+(e.message||e));await signOut(auth)}finally{$('signin').disabled=false}});

async function deleteSchoolStudent(student){
  const name=student.name||student.fullName||student.id;
  if(!confirm('Permanently delete '+name+' and the school movement, attendance and pickup records linked to this student? This cannot be undone.'))return;
  try{
    status('studentMsg','Deleting student and linked records…');
    const refs=new Map();
    for(const collectionName of ['attendance','pickup_records','movement_history','movements']){
      const col=collection(db,collectionName);
      const schoolRecords=await getDocs(query(col,where('schoolId','==',profile.schoolId)));
      for(const d of schoolRecords.docs){
        const data=d.data();
        if(data.studentId===student.id||(Array.isArray(data.studentIds)&&data.studentIds.includes(student.id)))refs.set(d.ref.path,d.ref);
      }
    }
    const studentRefs=[doc(db,'Students',student.id),doc(db,'students',student.id)];
    for(const ref of studentRefs){const snap=await getDoc(ref);if(snap.exists()&&snap.data().schoolId===profile.schoolId)refs.set(ref.path,ref)}
    const all=[...refs.values()];
    for(let i=0;i<all.length;i+=450){const batch=writeBatch(db);all.slice(i,i+450).forEach(ref=>batch.delete(ref));await batch.commit()}
    status('studentMsg','Student and '+Math.max(0,all.length-1)+' linked records deleted.');
    await refresh();await loadSchoolMovement();
  }catch(err){status('studentMsg','Student deletion failed: '+err.message)}
}
async function deleteSchoolAccount(person,role){
  const name=person.name||person.email||person.id;
  if(!confirm('Permanently delete this '+role+' account ('+name+') from '+profile.schoolName+'? The Firebase login will be deleted too.'))return;
  const messageId=role==='driver'?'driverMsg':'parentMsg';
  status(messageId,'Deleting '+role+' account…');
  try{
    if(!deleteSchoolUser){const sdk=await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js');deleteSchoolUser=sdk.httpsCallable(sdk.getFunctions(app),'permanentlyDeleteSchoolUser');}
    await deleteSchoolUser({uid:person.id});
    status(messageId,'The '+role+' account and login have been permanently deleted.');
    await refresh();await loadSchoolMovement();
  }catch(err){status(messageId,'Could not delete '+role+': '+(err.message||'Unknown error'))}
}

async function refresh(){const sid=profile.schoolId;const [ss,ds,ps]=await Promise.all([getDocs(query(collection(db,'Students'),where('schoolId','==',sid))),getDocs(query(collection(db,'users'),where('schoolId','==',sid),where('role','==','driver'))),getDocs(query(collection(db,'users'),where('schoolId','==',sid),where('role','==','parent')))]);students=ss.docs.map(d=>({id:d.id,...d.data()}));drivers=ds.docs.map(d=>({id:d.id,...d.data()}));parents=ps.docs.map(d=>({id:d.id,...d.data()}));const driverSelect=$('assignedDriver'),previous=driverSelect.value;driverSelect.innerHTML='<option value="">Assign driver (optional)</option>';drivers.forEach(d=>{const o=document.createElement('option');o.value=d.id;o.textContent=d.name||d.email;driverSelect.append(o)});if(previous)driverSelect.value=previous;const sb=$('students');sb.innerHTML='';for(const s of students){const d=drivers.find(x=>x.id===(s.driverUid||s.assignedDriverUid));row(sb,[s.name||s.fullName,s.className,s.route,s.parentContact,d?.name],{label:'Delete',onClick:()=>deleteSchoolStudent(s)})}const dbod=$('drivers');dbod.innerHTML='';drivers.forEach(d=>{const tr=document.createElement('tr');for(const v of [d.name,d.email,d.phone||d.phoneNumber,d.vehicle||d.driverVehicle,d.staffNumber||d.staffNo,d.licenceNumber||d.licenseNumber||d.licence||'—',d.licenceExpiry||d.licenseExpiry||'—',d.active===false?'Disabled':'Active']){const td=document.createElement('td');td.textContent=v||'—';tr.append(td)}const td=document.createElement('td'),edit=document.createElement('button'),del=document.createElement('button');edit.type='button';edit.textContent='Edit';edit.style.cssText='width:auto;margin-right:6px;background:#145b91';edit.onclick=()=>openDriverEditor(d);del.type='button';del.textContent='Delete';del.style.cssText='width:auto;background:#a52828';del.onclick=()=>deleteSchoolAccount(d,'driver');td.append(edit,del);tr.append(td);dbod.append(tr)});const pb=$('parents');pb.innerHTML='';parents.forEach(p=>{const child=students.find(s=>(p.studentIds||[]).includes(s.id));row(pb,[p.name,p.email,p.phone,child?.name],{label:'Delete',onClick:()=>deleteSchoolAccount(p,'parent')})});const sel=$('parentStudent');sel.innerHTML='<option value="">Choose child</option>';students.forEach(s=>{const o=document.createElement('option');o.value=s.id;o.textContent=s.name||s.id;sel.append(o)})}
$('studentForm').onsubmit=async e=>{e.preventDefault();const name=$('studentName').value.trim();try{await addDoc(collection(db,'Students'),{name,className:$('studentClass').value.trim(),route:$('studentRoute').value.trim(),parentContact:$('parentContact').value.trim(),schoolId:profile.schoolId,assignedDriverUid:$('assignedDriver').value||'',driverUid:$('assignedDriver').value||'',active:true,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid});$('studentForm').reset();status('studentMsg','Student added to '+profile.schoolName+'.');await refresh()}catch(err){status('studentMsg','Could not add student: '+err.message)}};
let editingSchoolDriver=null;
function openDriverEditor(driver){
  if(!profile||driver.schoolId!==profile.schoolId){status('driverEditMsg','You can only edit drivers registered to your own school.');return}
  editingSchoolDriver=driver;
  $('driverEditIdentity').textContent='Editing '+(driver.name||driver.email||driver.id)+' · '+(driver.email||'');
  $('editDriverName').value=driver.name||'';
  $('editDriverPhone').value=driver.phone||driver.phoneNumber||'';
  $('editDriverVehicle').value=driver.vehicle||driver.driverVehicle||'';
  $('editDriverStaffNumber').value=driver.staffNumber||driver.staffNo||'';
  $('editDriverLicence').value=driver.licenceNumber||driver.licenseNumber||driver.licence||'';
  $('editDriverLicenceExpiry').value=driver.licenceExpiry||driver.licenseExpiry||'';
  $('editDriverActive').checked=driver.active!==false;
  status('driverEditMsg','');
  $('driverEditPanel').hidden=false;
  $('driverEditPanel').scrollIntoView({behavior:'smooth',block:'start'});
}
$('cancelDriverEdit').onclick=()=>{$('driverEditForm').reset();$('driverEditPanel').hidden=true;editingSchoolDriver=null;status('driverEditMsg','')};
$('driverEditForm').onsubmit=async e=>{
  e.preventDefault();
  const b=$('driverEditForm').querySelector('button[type="submit"]');
  if(!editingSchoolDriver||editingSchoolDriver.schoolId!==profile?.schoolId){status('driverEditMsg','Driver ownership could not be verified. Refresh and try again.');return}
  const d=editingSchoolDriver;b.disabled=true;status('driverEditMsg','Saving driver changes…');
  const changes={name:$('editDriverName').value.trim(),phone:$('editDriverPhone').value.trim(),vehicle:$('editDriverVehicle').value.trim(),staffNumber:$('editDriverStaffNumber').value.trim(),licenceNumber:$('editDriverLicence').value.trim(),licenseNumber:$('editDriverLicence').value.trim(),licenceExpiry:$('editDriverLicenceExpiry').value,active:$('editDriverActive').checked,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid};
  try{
    await updateDoc(doc(db,'users',d.id),changes);
    await setDoc(doc(db,'driver_public_profiles',d.id),{uid:d.id,name:changes.name,email:d.email||'',phone:changes.phone,vehicle:changes.vehicle,staffNumber:changes.staffNumber,licenceNumber:changes.licenceNumber,licenseNumber:changes.licenseNumber,licenceExpiry:changes.licenceExpiry,schoolId:profile.schoolId,updatedAt:serverTimestamp()},{merge:true});
    status('driverEditMsg','Driver details saved successfully. The driver profile has been updated.');
    $('driverEditPanel').hidden=true;editingSchoolDriver=null;await refresh();
  }catch(err){status('driverEditMsg','Could not save driver changes: '+(err.message||err))}
  finally{b.disabled=false}
};
$('driverForm').onsubmit=async e=>{e.preventDefault();const b=$('driverForm').querySelector('button');b.disabled=true;let created=null;try{const email=$('driverEmail').value.trim().toLowerCase(),name=$('driverName').value.trim();const cred=await createUserWithEmailAndPassword(secondaryAuth,email,$('driverPassword').value);created=cred.user;const data={uid:created.uid,name,email,phone:$('driverPhone').value.trim(),vehicle:$('driverVehicle').value.trim(),licenceNumber:$('driverLicence').value.trim(),licenseNumber:$('driverLicence').value.trim(),licenceExpiry:$('driverLicenceExpiry').value,role:'driver',schoolId:profile.schoolId,active:true,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid};await setDoc(doc(db,'users',created.uid),data);await setDoc(doc(db,'driver_public_profiles',created.uid),{uid:created.uid,name,email,phone:data.phone,vehicle:data.vehicle,licenceNumber:data.licenceNumber,licenseNumber:data.licenceNumber,licenceExpiry:data.licenceExpiry,schoolId:profile.schoolId});await signOut(secondaryAuth);$('driverForm').reset();status('driverMsg','Driver account created and assigned to this school.');await refresh()}catch(err){status('driverMsg','Driver creation failed: '+err.message);if(created)status('driverMsg','Login may have been created; contact central admin before retrying. '+err.message)}finally{b.disabled=false}};
$('parentForm').onsubmit=async e=>{e.preventDefault();const b=$('parentForm').querySelector('button');b.disabled=true;let created=null;try{const student=students.find(s=>s.id===$('parentStudent').value);if(!student)throw new Error('Choose a child from this school.');const email=$('parentEmail').value.trim().toLowerCase(),name=$('parentName').value.trim();const cred=await createUserWithEmailAndPassword(secondaryAuth,email,$('parentPassword').value);created=cred.user;await setDoc(doc(db,'users',created.uid),{uid:created.uid,name,email,phone:$('parentPhone').value.trim(),role:'parent',schoolId:profile.schoolId,studentIds:[student.id],active:true,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid});await updateDoc(doc(db,'Students',student.id),{parentUid:created.uid,parentEmail:email,parentName:name});await signOut(secondaryAuth);$('parentForm').reset();status('parentMsg','Parent login created and linked to '+student.name+'.');await refresh()}catch(err){status('parentMsg','Parent creation failed: '+err.message+(created?' Login may exist; contact central admin before retrying.':''))}finally{b.disabled=false}};

let schoolActivity=[],schoolGps=[],schoolAttendance=[],schoolPickups=[];
let schoolMap=null,schoolMarkers=null,schoolRoute=null;
function movementDate(v){if(!v)return null;const d=v.toDate?v.toDate():new Date(v);return isNaN(d)?null:d}
function gpsDate(x){return movementDate(x.recordedAt||x.createdAt)}
function gpsSpeed(x){return Number.isFinite(Number(x.speedKmh))?Number(x.speedKmh).toFixed(1)+' km/h':Number.isFinite(Number(x.speed))?(Number(x.speed)*3.6).toFixed(1)+' km/h':'Unavailable'}
function movementAllowed(d){const driver=$('movementDriver').value,from=$('movementFrom').value,to=$('movementTo').value;const date=movementDate(d.createdAt);if(driver&&d.driverUid!==driver)return false;if(from&&date&&date<new Date(from+'T00:00:00'))return false;if(to&&date&&date>new Date(to+'T23:59:59'))return false;return true}
function csvCell(v){return '"'+String(v??'').replace(/"/g,'""')+'"'}
function downloadRows(filename,rows){if(!rows.length){status('movementStatus','There are no records matching the selected filters.');return}const keys=[...new Set(rows.flatMap(x=>Object.keys(x)))];const csv=[keys.map(csvCell).join(','),...rows.map(r=>keys.map(k=>{let v=r[k];if(v&&typeof v.toDate==='function')v=v.toDate().toISOString();return csvCell(v)}).join(','))].join('\\r\\n');const blob=new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;a.click();URL.revokeObjectURL(url)}
function ensureSchoolMap(){if(schoolMap)return;if(!window.L){$('movementStatus').textContent='Map library could not load. GPS activity can still be downloaded.';return}schoolMap=L.map('schoolDriverMap').setView([-1.2864,36.8172],10);L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(schoolMap);schoolMarkers=L.layerGroup().addTo(schoolMap)}
function renderSchoolMovement(){const points=schoolGps.filter(movementAllowed).filter(x=>Number.isFinite(Number(x.latitude))&&Number.isFinite(Number(x.longitude)));const activities=[...schoolActivity,...schoolAttendance,...schoolPickups].filter(movementAllowed).sort((a,b)=>(gpsDate(b)?.getTime()||0)-(gpsDate(a)?.getTime()||0));const body=$('schoolActivityRows');body.innerHTML='';activities.slice(0,200).forEach(x=>{const tr=document.createElement('tr');const vals=[gpsDate(x)?.toLocaleString()||'',x.type||x.action||x.status||x.recordType||'',x.driverName||x.driverEmail||x.driverUid||'',x.studentName||'',x.vehicle||x.driverVehicle||'',x.type==='vehicle-location'?gpsSpeed(x):'—',Number.isFinite(Number(x.latitude))?Number(x.latitude).toFixed(5)+', '+Number(x.longitude).toFixed(5):''];vals.forEach(v=>{const td=document.createElement('td');td.textContent=v||'—';tr.append(td)});body.append(tr)});ensureSchoolMap();if(schoolMarkers){schoolMarkers.clearLayers();if(schoolRoute)schoolMap.removeLayer(schoolRoute);const sessions=new Map();points.slice().sort((a,b)=>(gpsDate(a)?.getTime()||0)-(gpsDate(b)?.getTime()||0)).forEach(p=>{const key=p.trackingSessionId||('driver-'+(p.driverUid||p.driverEmail||'unknown'));if(!sessions.has(key))sessions.set(key,[]);sessions.get(key).push(p)});const bounds=[];sessions.forEach(group=>{const latlngs=group.map(p=>[Number(p.latitude),Number(p.longitude)]);bounds.push(...latlngs);if(latlngs.length>1)L.polyline(latlngs,{color:'#0066ff',weight:7,opacity:1,lineCap:'round',lineJoin:'round'}).addTo(schoolMarkers);group.forEach((p,i)=>{const date=gpsDate(p),isStart=i===0,isEnd=i===group.length-1;const popup=(isStart?'Journey start<br>':isEnd?'Journey end<br>':'')+(p.driverName||p.driverEmail||'Driver')+' · '+(p.studentName||'')+'<br>Speed: '+gpsSpeed(p)+'<br>Time: '+(date?date.toLocaleString():'Unavailable');L.circleMarker(latlngs[i],{radius:isStart||isEnd?8:4,color:'#0052cc',weight:2,fillColor:'#0066ff',fillOpacity:1}).bindPopup(popup).addTo(schoolMarkers)})});if(bounds.length)schoolMap.fitBounds(bounds,{padding:[20,20],maxZoom:16})} $('movementStatus').textContent=points.length+' GPS points · '+activities.length+' activity records. Blue lines show each recorded trip; tap points to see speed and time.'}
async function loadSchoolMovement(){if(!profile?.schoolId)return;status('movementStatus','Loading school movement records…');try{const sid=profile.schoolId;const [m,a,p]=await Promise.all([getDocs(query(collection(db,'movement_history'),where('schoolId','==',sid))),getDocs(query(collection(db,'attendance'),where('schoolId','==',sid))),getDocs(query(collection(db,'pickup_records'),where('schoolId','==',sid)))]);schoolActivity=m.docs.map(d=>({id:d.id,...d.data()}));schoolGps=schoolActivity.filter(x=>x.type==='vehicle-location'&&x.latitude!=null&&x.longitude!=null);schoolAttendance=a.docs.map(d=>({id:d.id,...d.data(),recordType:'attendance'}));schoolPickups=p.docs.map(d=>({id:d.id,...d.data(),recordType:'pickup'}));const sel=$('movementDriver'),prev=sel.value;sel.innerHTML='<option value="">All drivers</option>';const ids=new Map();[...schoolActivity,...schoolAttendance,...schoolPickups].forEach(x=>{if(x.driverUid)ids.set(x.driverUid,x.driverName||x.driverEmail||x.driverUid)});ids.forEach((name,id)=>{const o=document.createElement('option');o.value=id;o.textContent=name;sel.append(o)});sel.value=prev;renderSchoolMovement()}catch(e){status('movementStatus','Could not load movement records: '+e.message+' Check Firestore school access rules and required indexes.')}}
$('refreshMovement').onclick=loadSchoolMovement;$('movementDriver').onchange=renderSchoolMovement;$('movementFrom').onchange=renderSchoolMovement;$('movementTo').onchange=renderSchoolMovement;
$('downloadSchoolActivity').onclick=()=>downloadRows('school-driver-activity.csv',[...schoolActivity,...schoolAttendance,...schoolPickups].filter(movementAllowed).map(x=>({...x,createdAt:movementDate(x.createdAt)?.toISOString()||''})));
$('downloadGps').onclick=()=>downloadRows('school-driver-gps-history.csv',schoolGps.filter(movementAllowed).map(x=>({...x,createdAt:movementDate(x.createdAt)?.toISOString()||''})));

} catch(startupError) {
 console.error('School portal startup failed:',startupError);
 const box=document.getElementById('loginMsg');
 const button=document.getElementById('signin');
 if(button)button.disabled=true;
 if(box){
  box.textContent='School portal could not load Firebase ('+(startupError?.code||startupError?.name||'Error')+'): '+(startupError?.message||String(startupError));
  const retry=document.createElement('button');
  retry.type='button';retry.textContent='Reload portal';retry.style.marginTop='10px';
  retry.onclick=()=>window.location.reload();
  box.append(document.createElement('br'),retry);
 }
}
}
startSchoolPortal();
