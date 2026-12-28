import * as appSdk from 'firebase/app';
import * as authSdk from 'firebase/auth';
import * as firestoreSdk from 'firebase/firestore';
import * as functionsSdk from 'firebase/functions';
import {firebaseConfig} from '../firebase-config.js';
import {supabaseConfig} from '../../driver/supabase-config.js';
async function startSchoolPortal(){
try {
const {initializeApp}=appSdk;
const {getAuth,onAuthStateChanged,signInWithEmailAndPassword,sendPasswordResetEmail,signOut,createUserWithEmailAndPassword}=authSdk;
const {getFirestore,collection,doc,getDoc,getDocs,query,where,limit,setDoc,addDoc,updateDoc,serverTimestamp,deleteDoc,writeBatch,onSnapshot}=firestoreSdk;

const app=initializeApp(firebaseConfig),auth=getAuth(app),db=getFirestore(app),$=id=>document.getElementById(id);
window.__schoolPortalStarted=true;clearTimeout(window.__schoolPortalWatchdog);const signinButton=document.getElementById('signin');if(signinButton)signinButton.disabled=false;const loginMessage=document.getElementById('loginMsg');if(loginMessage&&loginMessage.textContent.startsWith('The sign-in service is taking too long'))loginMessage.textContent='';
function withTimeout(promise,label,ms=45000){let timer;return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' timed out after '+Math.round(ms/1000)+' seconds. Check that mobile data or Wi-Fi is working, then try again.')),ms)})]).finally(()=>clearTimeout(timer))}
async function diagnoseFirebaseAuth(){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
 try{
  const response=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+encodeURIComponent(firebaseConfig.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'connectivity-check@example.invalid',password:'not-a-real-password',returnSecureToken:true}),signal:controller.signal,cache:'no-store'});
  const data=await response.json().catch(()=>({}));
  const message=data?.error?.message||'HTTP '+response.status;
  if(response.status===400&&/INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND|INVALID_PASSWORD/.test(message))return 'Firebase Auth endpoint is reachable; test credentials were rejected as expected.';
  if(response.ok)return 'Firebase Auth endpoint responded unexpectedly with HTTP '+response.status+'.';
  return 'Firebase Auth endpoint responded with HTTP '+response.status+': '+message+'.';
 }catch(error){
  return error.name==='AbortError'?'Firebase Auth endpoint did not respond within 12 seconds.':('Could not reach Firebase Auth endpoint: '+(error.message||String(error)));
 }finally{clearTimeout(timer)}
}
const secondaryApp=initializeApp(firebaseConfig,'school-account-creator'),secondaryAuth=getAuth(secondaryApp);
let deleteSchoolUser=null;
let profile=null,students=[],drivers=[],parents=[],childMinders=[],emergencyUnsubscribe=null,emergencyInitialSnapshot=true,schoolEmergencies=[],notificationHistoryUnsubscribe=null,parentNotificationHistoryUnsubscribe=null,driverPhotosUnsubscribe=null,parentRouteRequestUnsubscribe=null;
function status(id,msg){$(id).textContent=msg}
async function uploadStudentPhoto(studentId,file,ownerUid=auth.currentUser?.uid,photoKind='student'){
 if(!file)return '';
 if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Use a JPG, PNG or WEBP image.');
 if(file.size>5*1024*1024)throw new Error('Student photo must be 5 MB or smaller.');
 if(!supabaseConfig.url||!supabaseConfig.publishableKey)throw new Error('Supabase photo service is not configured.');
 if(!auth.currentUser||!ownerUid||ownerUid!==auth.currentUser.uid)throw new Error('Please sign in to the school management account before uploading a student photo.');
 const token=await auth.currentUser.getIdToken(true);
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),60000);
 let response,result;
 try{
  response=await fetch(supabaseConfig.url+'/functions/v1/student-photo-upload',{method:'POST',headers:{'apikey':supabaseConfig.publishableKey,'Authorization':'Bearer '+token,'Content-Type':file.type,'x-file-name':file.name,'x-file-owner-uid':ownerUid,'x-student-id':studentId,'x-record-id':studentId,'x-photo-kind':photoKind,'x-school-id':profile.schoolId},body:file,signal:controller.signal});
  result=await response.json().catch(()=>({}));
 }catch(error){
  if(error.name==='AbortError')throw new Error('Photo upload timed out after 60 seconds. Your student record is saved; choose the photo again and retry.');
  throw new Error('Photo upload network error: '+(error.message||error)+'. Your student record is saved; retry the photo.');
 }finally{clearTimeout(timer)}
 if(response.status===429||result.code==='FIRESTORE_QUOTA_EXCEEDED')throw new Error(result.error||'Firebase Firestore quota is exhausted. The photo was not uploaded. Student details may already be saved; retry the photo after the quota resets or the Firebase project owner enables billing.');
 if(!response.ok||!result.photoURL)throw new Error(result.error||'Student photo upload failed (HTTP '+response.status+').');
 return result;
}

function studentPhotoUrl(student){if(student.photoURL)return student.photoURL;const owner=student.photoOwnerUid||student.createdBy;if(!owner||!student.schoolId||!student.id)return '';const safeSchool=String(student.schoolId).replace(/[^a-zA-Z0-9_-]/g,'_');const path=['school-students',owner,safeSchool,student.id,'profile'].map(encodeURIComponent).join('/');return supabaseConfig.url+'/storage/v1/object/public/driver-photos/'+path}
function row(body,values,action){const tr=document.createElement('tr');for(const v of values){const td=document.createElement('td');td.textContent=v||'—';tr.append(td)}if(action){const td=document.createElement('td'),b=document.createElement('button');b.type='button';b.textContent=action.label;b.style.background='#a52828';b.style.width='auto';b.onclick=action.onClick;td.append(b);tr.append(td)}body.append(tr)}
$('studentPhoto').onchange=()=>{const preview=$('studentPhotoPreview'),file=$('studentPhoto').files?.[0];if(!preview)return;if(!file){preview.hidden=true;preview.removeAttribute('src');return}if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024){preview.hidden=true;preview.removeAttribute('src');return}preview.src=URL.createObjectURL(file);preview.hidden=false};
$('signin').onclick=async()=>{const b=$('signin'),email=$('email').value.trim().toLowerCase();if(!email){status('loginMsg','Enter the official school email first.');$('email').focus();return}if(!$('password').value){status('loginMsg','Enter the school account password.');$('password').focus();return}b.disabled=true;status('loginMsg','Signing in…');try{if(navigator.onLine===false)throw Object.assign(new Error('Your device reports that it is offline. Turn on Wi-Fi or mobile data and try again.'),{code:'auth/network-request-failed'});await withTimeout(signInWithEmailAndPassword(auth,email,$('password').value),'Firebase Authentication request',45000);status('loginMsg','Sign-in successful. Checking your school profile…')}catch(e){const messages={'auth/invalid-credential':'Email or password is incorrect. Confirm the exact email used when the school was registered, then try again.','auth/invalid-login-credentials':'Email or password is incorrect. Confirm the exact email used when the school was registered, then try again.','auth/user-not-found':'No Firebase login exists for this email. Ask the central administrator to confirm the registered school email.','auth/wrong-password':'Incorrect password. Use Forgot password to reset it.','auth/too-many-requests':'Too many attempts. Wait a few minutes before trying again.','auth/network-request-failed':'Network error. Check your internet connection and try again.','auth/timeout':'Firebase Authentication did not respond in time. Check your connection and retry; if it repeats, the Firebase Auth service or network route is not responding.','auth/user-disabled':'This Firebase login is disabled. Ask the central administrator to reactivate it.'};if((e.message||'').includes('timed out')){status('loginMsg','Sign-in timed out. Checking Firebase Authentication connection…');const diagnosis=await diagnoseFirebaseAuth();status('loginMsg','Sign-in failed ('+(e.code||'unknown')+'): '+(e.message||e)+' '+diagnosis)}else{status('loginMsg',messages[e.code]||('Sign-in failed ('+(e.code||'unknown')+'): '+(e.message||e)))}}finally{b.disabled=false}};$('resetPassword').onclick=async()=>{const b=$('resetPassword'),email=$('email').value.trim().toLowerCase();if(!email){status('loginMsg','Enter the registered school email above, then tap Forgot password.');$('email').focus();return}b.disabled=true;status('loginMsg','Sending password reset email…');try{await sendPasswordResetEmail(auth,email);status('loginMsg','Password reset email sent to '+email+'. Check Inbox and Spam, then use the reset link and return here to sign in.')}catch(e){const messages={'auth/user-not-found':'No Firebase login exists for this email. Confirm the exact registered school email with the central administrator.','auth/invalid-email':'Enter a valid school email address.','auth/too-many-requests':'Too many reset requests. Wait a few minutes and try again.','auth/network-request-failed':'Network error. Check your internet connection and try again.'};status('loginMsg',messages[e.code]||('Password reset failed ('+(e.code||'unknown')+'): '+(e.message||e)))}finally{b.disabled=false}};
$('logout').onclick=()=>signOut(auth);
function updateSchoolMpesaReceivingFields(){
 const recipient=['send_money','pochi'].includes($('mpesaMerchantType').value);
 $('mpesaShortcodeField').hidden=recipient;$('mpesaRecipientNameField').hidden=!recipient;$('mpesaRecipientPhoneField').hidden=!recipient;
}
$('mpesaMerchantType')?.addEventListener('change',updateSchoolMpesaReceivingFields);
async function loadSchoolMpesaSettings(){
 if(!$('schoolMpesaForm')||!profile?.schoolId)return;
 try{const settingsRef=doc(db,'school_payment_settings',profile.schoolId);const snap=await getDoc(settingsRef);let d=snap.exists()?snap.data():{};
 const schoolKey=String(profile.schoolName||'').toLowerCase().replace(/[^a-z0-9]/g,'');
 if(schoolKey==='noblegateinternationalacademy'&&(d.merchantType!=='paybill'||d.shortcode!=='400300'||d.accountReference!=='64323202040'||d.manualPaymentsEnabled!==true)){
  d={schoolId:profile.schoolId,merchantType:'paybill',shortcode:'400300',recipientName:'',recipientPhone:'',accountName:'Noble Gate International Academy',accountReference:'64323202040',manualPaymentsEnabled:true,stkPushEnabled:false,updatedBy:auth.currentUser.uid,updatedAt:serverTimestamp()};
  await setDoc(settingsRef,d,{merge:true});
 }
 $('mpesaMerchantType').value=['paybill','till','send_money','pochi'].includes(d.merchantType)?d.merchantType:'paybill';
 $('mpesaShortcode').value=d.shortcode||'';$('mpesaRecipientName').value=d.recipientName||'';$('mpesaRecipientPhone').value=d.recipientPhone||'';
 $('mpesaAccountName').value=d.accountName||profile.schoolName||'';$('mpesaAccountReference').value=d.accountReference||'';
 $('mpesaEnabled').checked=d.manualPaymentsEnabled===true;updateSchoolMpesaReceivingFields();
 status('schoolMpesaStatus',d.merchantType==='pochi'&&d.recipientPhone?'Pochi La Biashara recipient saved for this school. Parents pay manually; STK Push is not active.':d.merchantType==='send_money'&&d.recipientPhone?'Send Money recipient saved for this school. STK Push is not active.':d.shortcode?'Saved for this school. STK Push is not active.':'Enter your school PayBill, Till or Send Money recipient details.');
 }catch(e){status('schoolMpesaStatus','Could not load payment settings: '+(e.message||e))}
}
$('schoolMpesaForm')?.addEventListener('submit',async e=>{
 e.preventDefault();
 const merchantType=$('mpesaMerchantType').value,shortcode=$('mpesaShortcode').value.trim(),recipientName=$('mpesaRecipientName').value.trim(),recipientPhone=$('mpesaRecipientPhone').value.trim().replace(/[^0-9+]/g,'');
 if(!['paybill','till','send_money','pochi'].includes(merchantType)){status('schoolMpesaStatus','Choose PayBill, Till, Send Money or Pochi La Biashara.');return}
 const phoneDigits=recipientPhone.replace(/^\\+/,''),validRecipient=(phoneDigits.startsWith('254')&&phoneDigits.length===12&&/^[0-9]+$/.test(phoneDigits))||(phoneDigits.length===10&&phoneDigits.startsWith('0')&&/^[0-9]+$/.test(phoneDigits));if(['send_money','pochi'].includes(merchantType)&&!validRecipient){status('schoolMpesaStatus','Enter a valid Kenyan M-Pesa recipient number, e.g. 0712345678 or 254712345678.');return}
 if(!['send_money','pochi'].includes(merchantType)&&!/^[0-9]{5,12}$/.test(shortcode)){status('schoolMpesaStatus','Enter a valid 5–12 digit PayBill or Till number.');return}
 const b=$('schoolMpesaForm').querySelector('button[type="submit"]');b.disabled=true;
 try{await setDoc(doc(db,'school_payment_settings',profile.schoolId),{schoolId:profile.schoolId,merchantType,shortcode:['send_money','pochi'].includes(merchantType)?'':shortcode,recipientName:['send_money','pochi'].includes(merchantType)?recipientName:'',recipientPhone:['send_money','pochi'].includes(merchantType)?recipientPhone:'',accountName:$('mpesaAccountName').value.trim().slice(0,80),accountReference:$('mpesaAccountReference').value.trim().slice(0,40),manualPaymentsEnabled:$('mpesaEnabled').checked,stkPushEnabled:false,updatedBy:auth.currentUser.uid,updatedAt:serverTimestamp()},{merge:true});
 status('schoolMpesaStatus',['send_money','pochi'].includes(merchantType)?(merchantType==='pochi'?'Pochi La Biashara recipient details saved. Parents can pay to this Pochi number manually.':'Send Money recipient details saved. Parents can send M-Pesa directly to this phone number.'):'School PayBill/Till details saved. STK Push remains disabled until secure Daraja setup is completed.')}
 catch(e){status('schoolMpesaStatus','Save failed: '+(e.code?e.code+' — ':'')+(e.message||e))}finally{b.disabled=false}
});
async function loadSchoolPaymentSubmissions(){
 const box=$('schoolPaymentSubmissions');if(!box||!profile?.schoolId)return;
 box.replaceChildren();
 try{
  const snap=await getDocs(query(collection(db,'parent_payment_submissions'),where('schoolId','==',profile.schoolId)));
  const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
  if(!rows.length){const p=document.createElement('p');p.className='muted';p.textContent='No parent payment receipts submitted yet.';box.append(p);return}
  rows.forEach(item=>{
   const card=document.createElement('div');card.style.cssText='border:1px solid #dce4ec;border-radius:10px;padding:12px;margin:9px 0;background:#f8fbfe';
   const heading=document.createElement('strong');heading.textContent=(item.studentName||'Student')+' · KSh '+Number(item.amountKES||0).toLocaleString();card.append(heading);
   const details=document.createElement('p');details.textContent='Parent: '+(item.parentName||item.parentEmail||'Parent')+' · Phone: '+(item.parentPhone||'Not supplied')+' · Receipt: '+(item.receiptCode||'Missing');card.append(details);
   const method=document.createElement('p');method.className='muted small';method.textContent='Payment method: '+(item.merchantType==='pochi'?'Pochi La Biashara':item.merchantType==='send_money'?'M-PESA Send Money':item.merchantType==='till'?'M-PESA Till':'M-PESA PayBill')+' · Amount: KSh '+Number(item.amountKES||0).toLocaleString()+' · Payer phone: '+(item.parentPhone||'Not supplied');card.append(method);
   const state=document.createElement('p');state.className=item.status==='verified'?'good':item.status==='rejected'?'bad':'muted';state.textContent='Status: '+(item.status||'pending').toUpperCase()+' · '+(item.createdAt?.toDate?.()?.toLocaleString?.()||'Recently submitted');card.append(state);
   if(item.status!=='verified'&&item.status!=='rejected'){
    const verify=document.createElement('button');verify.type='button';verify.textContent='Verify payment';verify.style.cssText='width:auto;margin-right:8px;padding:8px 12px';
    verify.onclick=async()=>{verify.disabled=true;try{await updateDoc(doc(db,'parent_payment_submissions',item.id),{status:'verified',verifiedBy:auth.currentUser.uid,verifiedAt:serverTimestamp()});state.textContent='Status: VERIFIED';verify.remove();reject.remove()}catch(e){verify.disabled=false;status('schoolPaymentSubmissionsStatus','Verification failed: '+(e.code||e.message))}};
    const reject=document.createElement('button');reject.type='button';reject.textContent='Reject receipt';reject.style.cssText='width:auto;background:#9b2929;padding:8px 12px';
    reject.onclick=async()=>{reject.disabled=true;try{await updateDoc(doc(db,'parent_payment_submissions',item.id),{status:'rejected',verifiedBy:auth.currentUser.uid,verifiedAt:serverTimestamp()});state.textContent='Status: REJECTED';verify.remove();reject.remove()}catch(e){reject.disabled=false;status('schoolPaymentSubmissionsStatus','Could not reject receipt: '+(e.code||e.message))}};
    card.append(verify,reject);
   }
   box.append(card);
  });
 }catch(e){status('schoolPaymentSubmissionsStatus','Could not load receipt submissions: '+(e.code||e.message))}
}
async function loadSchoolProfile(user){
 const retry=$('retrySchoolProfile');if(retry)retry.hidden=true;
 $('signin').disabled=true;status('loginMsg','Checking school account…');
 let snap=null,lastError=null;
 for(let attempt=0;attempt<2;attempt++){
  try{snap=await withTimeout(getDoc(doc(db,'users',user.uid)),'Checking your school account',12000);lastError=null;break}
  catch(e){lastError=e;if(attempt===0)await new Promise(resolve=>setTimeout(resolve,800))}
 }
 if(lastError){
  $('login').hidden=false;$('app').hidden=true;$('logout').hidden=true;
  status('loginMsg','Your Firebase login is active, but the school profile could not be read ('+(lastError.code||lastError.message)+'). This can happen during a Firestore quota or network interruption. You have NOT been signed out. Tap Retry loading school account when the service is available.');
  if(retry)retry.hidden=false;
  $('signin').disabled=false;return;
 }
 if(!snap||!snap.exists()){
  status('loginMsg','No school profile is linked to this Firebase login. Ask the central administrator to repair the school account.');
  await signOut(auth);$('signin').disabled=false;return;
 }
 const data=snap.data();
 if(data.role!=='school_management'||data.active===false||typeof data.schoolId!=='string'||!data.schoolId.trim()){
  status('loginMsg','This login is not linked to an active School Management account. Ask the central administrator to check its role, status and school ID.');
  await signOut(auth);$('signin').disabled=false;return;
 }
 profile={uid:user.uid,...data};
 $('schoolTitle').textContent=profile.schoolName||'Your school';$('schoolId').textContent='School ID: '+profile.schoolId;
 $('login').hidden=true;$('app').hidden=false;$('logout').hidden=false;status('loginMsg','');
 await loadSchoolMpesaSettings();
 await loadSchoolPaymentSubmissions();
 try{await withTimeout(refresh(),'Loading school records',25000)}catch(e){status('studentMsg','Signed in successfully. School records could not load yet: '+e.message)}
 startEmergencyListener();startDriverPhotoListener();startDriverNotificationHistory();startParentNotificationHistory();startParentRouteRequestListener();startParentSmsHistory();
 try{await withTimeout(loadSchoolMovement(),'Loading school movement',25000)}catch(e){status('movementStatus','Movement history could not load: '+e.message)}
 $('signin').disabled=false;
}
$('retrySchoolProfile').onclick=async()=>{if(!auth.currentUser)return;$('retrySchoolProfile').disabled=true;try{await loadSchoolProfile(auth.currentUser)}finally{$('retrySchoolProfile').disabled=false}};
onAuthStateChanged(auth,async user=>{
 if(!user){
  if(emergencyUnsubscribe){emergencyUnsubscribe();emergencyUnsubscribe=null;}
  if(driverPhotosUnsubscribe){driverPhotosUnsubscribe();driverPhotosUnsubscribe=null;}
  profile=null;
  if(notificationHistoryUnsubscribe){notificationHistoryUnsubscribe();notificationHistoryUnsubscribe=null;}
  if(parentNotificationHistoryUnsubscribe){parentNotificationHistoryUnsubscribe();parentNotificationHistoryUnsubscribe=null;}
  if(parentRouteRequestUnsubscribe){parentRouteRequestUnsubscribe();parentRouteRequestUnsubscribe=null;}
  $('login').hidden=false;$('app').hidden=true;$('logout').hidden=true;$('retrySchoolProfile').hidden=true;$('signin').disabled=false;return;
 }
 await loadSchoolProfile(user);
});

function startParentNotificationHistory(){
 if(parentNotificationHistoryUnsubscribe){parentNotificationHistoryUnsubscribe();parentNotificationHistoryUnsubscribe=null}
 const box=$('parentNotificationHistory');if(!box)return;
 const q=query(collection(db,'parent_notifications'),where('schoolId','==',profile.schoolId),limit(50));
 parentNotificationHistoryUnsubscribe=onSnapshot(q,snap=>{
  const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0)).slice(0,50);
  box.replaceChildren();
  if(!rows.length){const p=document.createElement('p');p.className='muted';p.textContent='No parent notifications sent yet.';box.append(p);return}
  rows.forEach(n=>{const card=document.createElement('div');card.style.cssText='border:1px solid #dce4ec;border-radius:9px;padding:11px;margin:8px 0';
   const h=document.createElement('strong');h.textContent=n.title||'Parent notification';
   const body=document.createElement('p');body.textContent=n.message||'';
   const meta=document.createElement('p');meta.className='muted';meta.textContent='To: '+(n.parentName||n.parentEmail||'Parent')+(n.studentName?' · Child: '+n.studentName:' · General message')+' · '+(n.createdAt?.toDate?.()?.toLocaleString?.()||'Just sent');
   const del=document.createElement('button');del.type='button';del.textContent='Delete notification';del.style.cssText='width:auto;background:#a52828;margin-top:4px';del.onclick=async()=>{if(!confirm('Permanently delete this notification for '+(n.parentName||'the parent')+'?'))return;del.disabled=true;try{await deleteDoc(doc(db,'parent_notifications',n.id));status('parentNotificationStatus','Notification deleted.')}catch(err){del.disabled=false;status('parentNotificationStatus','Could not delete notification: '+err.message)}};
   card.append(h,body,meta,del);box.append(card)
  })
 },err=>{box.textContent='Could not load parent notification history: '+err.message})
}
function startParentRouteRequestListener(){
 if(parentRouteRequestUnsubscribe){parentRouteRequestUnsubscribe();parentRouteRequestUnsubscribe=null}
 const box=$('schoolParentRouteRequests');if(!box)return;
 const q=query(collection(db,'parent_route_preferences'),where('schoolId','==',profile.schoolId),limit(100));
 parentRouteRequestUnsubscribe=onSnapshot(q,snap=>{
  const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.updatedAt?.toMillis?.()||0)-(a.updatedAt?.toMillis?.()||0));
  $('parentRouteRequestCount').textContent=rows.length+' saved';
  box.replaceChildren();
  if(!rows.length){const p=document.createElement('p');p.className='muted';p.textContent='No parents have saved pickup and drop-off locations yet.';box.append(p);return}
  rows.forEach(r=>{
   const card=document.createElement('article');card.style.cssText='border:1px solid #cfe5d5;border-radius:10px;padding:12px;margin:10px 0;background:#f8fcf8';
   const title=document.createElement('h3');title.textContent=(r.studentName||'Student')+' — pickup & drop-off saved';
   const parent=document.createElement('p');parent.textContent='Parent: '+(r.parentName||'Parent')+' · '+(r.parentPhone||r.parentEmail||'Contact not supplied');
   const pickup=document.createElement('p');pickup.textContent='Pickup: '+(r.pickupAddress||'Not supplied');
   const dropoff=document.createElement('p');dropoff.textContent='School / drop-off: '+(r.schoolAddress||'Not supplied');
   const fee=document.createElement('p');fee.textContent=Number(r.estimatedDailyChargeKES)>0?'Estimated daily round-trip charge: KSh '+Number(r.estimatedDailyChargeKES).toLocaleString():'Daily charge: parent has not calculated a route yet.';
   const when=document.createElement('p');when.className='muted small';when.textContent='Last saved: '+(r.updatedAt?.toDate?.()?.toLocaleString?.()||'Just now');
   const directions=document.createElement('a');directions.href='https://www.google.com/maps/dir/?api=1&origin='+encodeURIComponent(r.pickupAddress||'')+'&destination='+encodeURIComponent(r.schoolAddress||'')+'&travelmode=driving';directions.target='_blank';directions.rel='noopener noreferrer';directions.textContent='🧭 Open pickup-to-school directions';directions.style.cssText='display:block;text-align:center;background:#145b91;color:#fff;text-decoration:none;font-weight:700;padding:12px;border-radius:9px;margin:10px 0';
   const routeMap=document.createElement('iframe');routeMap.title='Pickup to school route map for '+(r.studentName||'student');routeMap.loading='lazy';routeMap.referrerPolicy='no-referrer-when-downgrade';routeMap.style.cssText='width:100%;height:280px;border:0;border-radius:10px;background:#edf4fa';routeMap.src='https://www.google.com/maps?output=embed&saddr='+encodeURIComponent(r.pickupAddress||'')+'&daddr='+encodeURIComponent(r.schoolAddress||'');
   card.append(title,parent,pickup,dropoff,fee,when,directions,routeMap);box.append(card);
  });
 },err=>{box.textContent='Could not load saved parent routes: '+err.message});
}
function populateParentNotificationTargets(){
 const select=$('parentNotificationTarget');if(!select)return;
 const selected=select.value;
 select.innerHTML='<option value="">Choose a parent</option><option value="__all__">All parents in this school</option>';
 parents.filter(p=>p.active!==false).forEach(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=(p.name||p.email||p.id)+(p.email?' · '+p.email:'');select.append(o)});
 if([...select.options].some(o=>o.value===selected))select.value=selected;
 populateParentNotificationStudents();
 const sms=$('parentSmsTarget');if(sms){const old=sms.value;sms.innerHTML='<option value="">Choose a parent</option><option value="__all__">All parents in this school</option>';parents.filter(p=>p.active!==false).forEach(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=(p.name||p.email||p.id)+(p.phone?' · '+p.phone:' · No phone number');sms.append(o)});if([...sms.options].some(o=>o.value===old))sms.value=old;}
}
function populateParentNotificationStudents(){
 const select=$('parentNotificationStudent');if(!select)return;
 const target=$('parentNotificationTarget').value,selected=select.value;
 select.innerHTML='<option value="">General message (no child selected)</option>';
 const allowed=target==='__all__'?students:students.filter(st=>{const p=parents.find(x=>x.id===target);return p&&(p.studentIds||[]).includes(st.id)});
 allowed.forEach(st=>{const o=document.createElement('option');o.value=st.id;o.textContent=st.name||st.fullName||st.id;select.append(o)});
 if([...select.options].some(o=>o.value===selected))select.value=selected;
}
$('parentNotificationTarget').onchange=populateParentNotificationStudents;
$('parentNotificationForm').onsubmit=async e=>{
 e.preventDefault();const button=$('parentNotificationForm').querySelector('button[type="submit"]');
 const target=$('parentNotificationTarget').value,title=$('parentNotificationTitle').value.trim(),message=$('parentNotificationMessage').value.trim(),studentId=$('parentNotificationStudent').value;
 if(!target||!title||!message){status('parentNotificationStatus','Choose a parent and enter both a title and message.');return}
 let recipients=target==='__all__'?parents.filter(p=>p.active!==false):parents.filter(p=>p.id===target&&p.active!==false);
 if(studentId)recipients=recipients.filter(p=>(p.studentIds||[]).includes(studentId));
 if(!recipients.length){status('parentNotificationStatus','No active parent is linked to the selected child. Check the parent account and child link.');return}
 const student=students.find(st=>st.id===studentId);
 button.disabled=true;status('parentNotificationStatus','Sending to '+recipients.length+' parent(s)…');
 try{
  for(let i=0;i<recipients.length;i+=400){const batch=writeBatch(db);recipients.slice(i,i+400).forEach(p=>{const ref=doc(collection(db,'parent_notifications'));batch.set(ref,{schoolId:profile.schoolId,parentUid:p.id,parentName:p.name||'Parent',parentEmail:p.email||'',studentId:student?.id||'',studentName:student?(student.name||student.fullName||'Student'):'',title,message,sentBy:auth.currentUser.uid,sentByName:profile.schoolName||'School Management',createdAt:serverTimestamp(),read:false})});await batch.commit()}
  let pushSummary='Push notifications could not be sent.';
  try{
   const idToken=await auth.currentUser.getIdToken();
   const pushResponse=await fetch(supabaseConfig.url+'/functions/v1/send-school-parent-push',{method:'POST',headers:{'apikey':supabaseConfig.publishableKey,'Authorization':'Bearer '+idToken,'Content-Type':'application/json'},body:JSON.stringify({schoolId:profile.schoolId,parentUids:recipients.map(p=>p.id),studentId:student?.id||'',studentName:student?(student.name||student.fullName||'Student'):'',title,message})});
   const pushData=await pushResponse.json().catch(()=>({}));
   if(!pushResponse.ok||!pushData.ok)throw new Error(pushData.error||'Push service returned HTTP '+pushResponse.status);
   pushSummary='Phone push alerts sent: '+(pushData.pushSent||0)+' · Failed: '+(pushData.pushFailed||0)+'.';
  }catch(pushError){pushSummary='Dashboard notifications saved, but phone push failed: '+(pushError.message||pushError)+'. Parents can still read the message in their dashboard.'}
  $('parentNotificationTitle').value='';$('parentNotificationMessage').value='';
  status('parentNotificationStatus','Notification saved for '+recipients.length+' parent(s). '+pushSummary);
 }catch(err){status('parentNotificationStatus','Notification could not be sent: '+err.message)}
 finally{button.disabled=false}
};
$('parentSmsForm').onsubmit=async e=>{
 e.preventDefault();const form=$('parentSmsForm'),button=form.querySelector('button[type="submit"]'),target=$('parentSmsTarget').value;
 const message=[$('parentSmsTitle').value.trim(),$('parentSmsMessage').value.trim()].filter(Boolean).join(': ');
 if(!target||!message){status('parentSmsStatus','Choose a parent and enter a message.');return}
 const recipients=target==='__all__'?parents.filter(p=>p.active!==false):parents.filter(p=>p.id===target&&p.active!==false);
 if(!recipients.length){status('parentSmsStatus','No active parent found for this selection.');return}
 const withoutPhone=recipients.filter(p=>!(p.phone||p.phoneNumber||p.mobile||p.parentContact));
 if(withoutPhone.length){status('parentSmsStatus',withoutPhone.length+' selected parent(s) have no registered phone number. Add phone numbers to their profiles before sending.');return}
 if(recipients.length>100){status('parentSmsStatus','Select no more than 100 parents per SMS request.');return}
 button.disabled=true;status('parentSmsStatus','Connecting securely to Africa\'s Talking…');
 try{
  const idToken=await auth.currentUser.getIdToken(true);
  const response=await fetch(supabaseConfig.url+'/functions/v1/send-school-parent-sms',{
   method:'POST',
   headers:{'apikey':supabaseConfig.publishableKey,'Authorization':'Bearer '+idToken,'Content-Type':'application/json'},
   body:JSON.stringify({parentUids:recipients.map(p=>p.id),message})
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.ok)throw new Error(data.error||'SMS service returned HTTP '+response.status);
  $('parentSmsTitle').value='';$('parentSmsMessage').value='';
  const mode=data.sandbox?'Sandbox test only — no real phones were messaged.':'Live provider submission.';
  status('parentSmsStatus',mode+' Accepted: '+(data.accepted||0)+' · Failed: '+(data.failed||0)+'. '+(data.note||''));
 }catch(err){status('parentSmsStatus','SMS could not be sent: '+(err.message||err))}
 finally{button.disabled=false}
};
function startParentSmsHistory(){
 const box=$('parentSmsHistory');if(!box)return;
 const q=query(collection(db,'parent_sms_logs'),where('schoolId','==',profile.schoolId),limit(40));
 onSnapshot(q,snap=>{
  const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0)).slice(0,40);
  box.replaceChildren();
  if(!rows.length){const p=document.createElement('p');p.className='muted';p.textContent='No SMS messages sent yet.';box.append(p);return}
  rows.forEach(x=>{const card=document.createElement('div');card.style.cssText='border:1px solid #dce4ec;border-radius:9px;padding:10px;margin:7px 0';
   const title=document.createElement('strong');title.textContent=(x.parentName||'Parent')+' · '+(x.status||'submitted');
   const msg=document.createElement('p');msg.textContent=x.message||'';
   const meta=document.createElement('p');meta.className='muted';meta.textContent=(x.phone||'No phone')+' · '+(x.createdAt?.toDate?.()?.toLocaleString?.()||'Just sent')+(x.providerStatus?' · '+x.providerStatus:'');
   card.append(title,msg,meta);box.append(card);
  });
 },err=>{box.textContent='Could not load SMS history: '+err.message});
}

function startDriverPhotoListener(){
 if(driverPhotosUnsubscribe){driverPhotosUnsubscribe();driverPhotosUnsubscribe=null}
 const box=$('schoolDriverPhotos');if(!box)return;
 const q=query(collection(db,'driver_school_photos'),where('schoolId','==',profile.schoolId),limit(100));
 driverPhotosUnsubscribe=onSnapshot(q,snapshot=>{
  const photos=snapshot.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
  $('driverPhotoCount').textContent=photos.length+' received';box.replaceChildren();
  if(!photos.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='No photos received from drivers yet.';box.append(empty);return}
  photos.slice(0,100).forEach(p=>{
   const card=document.createElement('article');card.style.cssText='border:1px solid #dce4ec;border-radius:10px;padding:12px;margin:10px 0;background:#fff';
   const heading=document.createElement('h3');heading.textContent=p.driverName||'Driver photo';
   const meta=document.createElement('p');meta.className='muted';meta.textContent='Driver: '+(p.driverName||'Unknown')+' · '+(p.driverPhone||p.driverEmail||'No contact')+' · Vehicle: '+(p.vehicle||'Not supplied')+' · '+(p.createdAt?.toDate?.()?.toLocaleString?.()||'Just received');
   const image=document.createElement('img');image.src=p.photoURL||'';image.alt='Photo sent by '+(p.driverName||'driver');image.loading='lazy';image.style.cssText='display:block;max-width:100%;max-height:440px;object-fit:contain;border-radius:8px;background:#edf2f6;margin:10px 0';image.onerror=()=>{image.removeAttribute('src');image.alt='Photo could not be loaded'};
   const caption=document.createElement('p');caption.style.whiteSpace='pre-wrap';caption.textContent=p.caption||'No description provided.';
   const open=document.createElement('a');open.href=p.photoURL||'#';open.target='_blank';open.rel='noopener noreferrer';open.textContent='Open full photo';open.style.cssText='display:inline-block;margin:4px 12px 4px 0;color:#145b91;font-weight:700';
   const remove=document.createElement('button');remove.type='button';remove.textContent='Delete photo record';remove.style.cssText='width:auto;background:#a52828;margin-top:8px';remove.onclick=async()=>{if(!confirm('Remove this photo from the School Management photo list?'))return;remove.disabled=true;try{await deleteDoc(doc(db,'driver_school_photos',p.id));status('driverNotificationStatus','Driver photo record deleted.')}catch(err){remove.disabled=false;status('driverNotificationStatus','Could not delete photo record: '+err.message)}};
   card.append(heading,meta,image,caption,open,remove);box.append(card)
  });
 },error=>{box.textContent='Could not load driver photos: '+error.message})
}
let pickupPinMap=null,pickupPinMarker=null,pickupPinCoordinates=null,pickupSearchLayer=null;
function populatePickupPinDrivers(){
 const select=$('pickupPinDriver');if(!select)return;
 const previous=select.value;select.innerHTML='<option value="">Choose a driver</option>';
 drivers.filter(d=>d.active!==false).forEach(d=>{const option=document.createElement('option');option.value=d.id;option.textContent=(d.name||d.email||'Driver')+(d.vehicle?' · '+d.vehicle:'');select.append(option)});
 if(drivers.some(d=>d.id===previous&&d.active!==false))select.value=previous;
}
function populatePickupPinStudents(){
 const select=$('pickupPinStudents');if(!select)return;
 const selected=new Set(Array.from(select.selectedOptions||[]).map(o=>o.value));
 select.innerHTML='';
 students.slice().sort((a,b)=>(a.name||'').localeCompare(b.name||'')).forEach(student=>{
  const option=document.createElement('option');option.value=student.id;
  option.textContent=(student.name||'Unnamed student')+(student.className?' · '+student.className:'');
  option.selected=selected.has(student.id);select.append(option);
 });
}
function showPickupPinCoordinates(point){
 pickupPinCoordinates={latitude:Number(point.lat.toFixed(7)),longitude:Number(point.lng.toFixed(7))};
 $('pickupPinCoordinates').textContent='Pickup pin: '+pickupPinCoordinates.latitude+', '+pickupPinCoordinates.longitude;
}
function ensurePickupPinMap(){
 const box=$('pickupPinMap');if(!box)return;
 if(!window.L){status('pickupPinStatus','Map library could not load. Check your internet connection and reload the portal.');return}
 if(!pickupPinMap){
  pickupPinMap=L.map(box).setView([-1.2864,36.8172],11);
  const road=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(pickupPinMap);
  const satellite=L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{maxZoom:19,attribution:'Tiles © Esri'});
  L.control.layers({'Roadmap':road,'Satellite':satellite}).addTo(pickupPinMap);
  const placeMarker=position=>{
   showPickupPinCoordinates(position);
   if(pickupPinMarker)pickupPinMarker.setLatLng(position);
   else pickupPinMarker=L.marker(position,{draggable:true}).addTo(pickupPinMap).bindPopup('Student pickup point');
   pickupPinMarker.on('dragend',()=>showPickupPinCoordinates(pickupPinMarker.getLatLng()));
  };
  pickupPinMap.on('click',event=>placeMarker(event.latlng));
  const findTypedPlace=async()=>{
   const searchInput=$('pickupPlaceSearch'),searchText=searchInput?.value.trim();
   if(!searchText){status('pickupPinStatus','Type a place name first.');searchInput?.focus();return}
   const button=$('findPickupPlace');if(button)button.disabled=true;
   status('pickupPinStatus','Finding '+searchText+' on the map…');
   try{
    const url='https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=ke&q='+encodeURIComponent(searchText);
    const response=await fetch(url,{headers:{'Accept':'application/json'}});
    if(!response.ok)throw new Error('Place search service returned '+response.status);
    const results=await response.json();
    if(!results.length){status('pickupPinStatus','Could not find "'+searchText+'". Try a more specific school, estate, road or landmark name.');return}
    const result=results[0],location=L.latLng(Number(result.lat),Number(result.lon));
    pickupPinMap.setView(location,17);placeMarker(location);
    $('pickupPinInstructions').value=result.display_name||searchText;
    if(pickupSearchLayer)pickupPinMap.removeLayer(pickupSearchLayer);
    pickupSearchLayer=L.circle(location,{radius:35,color:'#18794e',fillOpacity:.12}).addTo(pickupPinMap);
    pickupPinMarker.bindPopup(result.display_name||searchText).openPopup();
    status('pickupPinStatus','Map moved to '+(result.display_name||searchText)+'. Confirm the pin or drag it to the exact pickup entrance.');
   }catch(error){console.error('Pickup place search failed:',error);status('pickupPinStatus','Place search failed: '+(error.message||error)+'. Check internet and try again.')}
   finally{if(button)button.disabled=false}
  };
  const findButton=$('findPickupPlace');
  if(findButton)findButton.addEventListener('click',findTypedPlace);
  $('pickupPlaceSearch')?.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();findTypedPlace()}});
 }else pickupPinMap.invalidateSize();
 status('pickupPinStatus','Map ready. Search for a place or tap the map to set the pin. Drag the pin to fine-tune it.');
}
$('pickupPinPanel')?.addEventListener('focusin',ensurePickupPinMap);
$('pickupPinForm').onsubmit=async event=>{
 event.preventDefault();
 const button=$('sendPickupPin'),driverUid=$('pickupPinDriver').value,instructions=$('pickupPinInstructions').value.trim(),pickupTime=$('pickupPinTime').value,pickupPhone=$('pickupPinPhone').value.trim(),selectedStudentIds=Array.from($('pickupPinStudents').selectedOptions).map(o=>o.value),selectedStudents=students.filter(s=>selectedStudentIds.includes(s.id)),studentNames=selectedStudents.map(s=>s.name||'Unnamed student');
 const driver=drivers.find(d=>d.id===driverUid);
 if(!driver||driver.active===false){status('pickupPinStatus','Choose an active driver registered under this school.');return}
 if(!pickupPinCoordinates){status('pickupPinStatus','Tap the map to place the pickup pin before sending.');return}
 if(!instructions){status('pickupPinStatus','Enter pickup instructions for the driver.');return}
 const {latitude,longitude}=pickupPinCoordinates;
 const locationUrl='https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(latitude+','+longitude);
 const timeText=pickupTime?' Pickup time: '+pickupTime+'.':'';
 const studentText=studentNames.length?' Students to pick: '+studentNames.join(', ')+'.':' Students to pick: not specified.';
  const phoneText=pickupPhone?' Pickup contact phone: '+pickupPhone+'.':'';
  const message='Student pickup location: '+instructions+'.'+studentText+phoneText+timeText+' Open the pickup pin in Google Maps to navigate.';
 button.disabled=true;status('pickupPinStatus','Sending pickup pin to '+(driver.name||driver.email||'driver')+'…');
 try{
  await addDoc(collection(db,'school_driver_notifications'),{
   schoolId:profile.schoolId,driverUid,driverName:driver.name||driver.email||'Driver',
   title:'📍 Student pickup location',message,pickupPin:true,pickupLatitude:latitude,pickupLongitude:longitude,
   pickupLocationUrl:locationUrl,pickupInstructions:instructions,pickupTime:pickupTime||'',studentIds:selectedStudentIds,studentNames,pickupContactPhone:pickupPhone,
   sentBy:auth.currentUser.uid,sentByName:profile.schoolName||'School Management',
   createdAt:serverTimestamp(),read:false,acknowledged:false
  });
  $('pickupPinInstructions').value='';$('pickupPinTime').value='';$('pickupPinPhone').value='';Array.from($('pickupPinStudents').options).forEach(o=>o.selected=false);
  status('pickupPinStatus','Pickup pin sent successfully to '+(driver.name||driver.email||'the driver')+'.');
 }catch(error){status('pickupPinStatus','Pickup pin could not be sent: '+(error.code||error.message))}
 finally{button.disabled=false}
};
function startDriverNotificationHistory(){
 if(notificationHistoryUnsubscribe){notificationHistoryUnsubscribe();notificationHistoryUnsubscribe=null}
 const box=$('driverNotificationHistory');if(!box)return;
 const q=query(collection(db,'school_driver_notifications'),where('schoolId','==',profile.schoolId),limit(30));
 notificationHistoryUnsubscribe=onSnapshot(q,snap=>{
  const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0)).slice(0,30);
  box.replaceChildren();
  if(!rows.length){const p=document.createElement('p');p.className='muted';p.textContent='No notifications sent yet.';box.append(p);return}
  rows.forEach(n=>{const card=document.createElement('div');card.style.cssText='border:1px solid #dce4ec;border-radius:9px;padding:11px;margin:8px 0';
   const h=document.createElement('strong');h.textContent=n.title||'Driver notification';
   const body=document.createElement('p');body.textContent=n.message||'';
   const meta=document.createElement('p');meta.className='muted';meta.textContent='To: '+(n.driverName||'Driver')+' · '+(n.createdAt?.toDate?.()?.toLocaleString?.()||'Just sent')+' · '+(n.acknowledged?'Acknowledged':'Awaiting driver acknowledgement');
   const del=document.createElement('button');del.type='button';del.textContent='Delete notification';del.style.cssText='width:auto;background:#a52828;margin-top:4px';del.onclick=async()=>{if(!confirm('Permanently delete this notification for '+(n.driverName||'the driver')+'? This cannot be undone.'))return;del.disabled=true;del.textContent='Deleting…';try{await deleteDoc(doc(db,'school_driver_notifications',n.id));status('driverNotificationStatus','Notification deleted.');}catch(err){del.disabled=false;del.textContent='Delete notification';status('driverNotificationStatus','Could not delete notification: '+err.message)}};
   card.append(h,body,meta,del);box.append(card)
  })
 },err=>{box.textContent='Could not load notification history: '+err.message})
}
$('driverNotificationForm').onsubmit=async e=>{
 e.preventDefault();const button=$('driverNotificationForm').querySelector('button[type="submit"]');
 const target=$('notificationDriver').value,title=$('notificationTitle').value.trim(),message=$('notificationMessage').value.trim();
 if(!target||!title||!message){status('driverNotificationStatus','Choose a driver and enter both a title and message.');return}
 const recipients=target==='__all__'?drivers.filter(d=>d.active!==false):drivers.filter(d=>d.id===target&&d.active!==false);
 if(!recipients.length){status('driverNotificationStatus','No active driver was found for this selection.');return}
 button.disabled=true;status('driverNotificationStatus','Sending to '+recipients.length+' driver(s)…');
 try{
  for(let i=0;i<recipients.length;i+=400){const batch=writeBatch(db);recipients.slice(i,i+400).forEach(d=>{const ref=doc(collection(db,'school_driver_notifications'));batch.set(ref,{schoolId:profile.schoolId,driverUid:d.id,driverName:d.name||d.email||'Driver',title,message,sentBy:auth.currentUser.uid,sentByName:profile.schoolName||'School Management',createdAt:serverTimestamp(),read:false,acknowledged:false})});await batch.commit()}
  $('notificationTitle').value='';$('notificationMessage').value='';status('driverNotificationStatus','Notification sent successfully to '+recipients.length+' driver(s).'); 
 }catch(err){status('driverNotificationStatus','Notification could not be sent: '+err.message)}
 finally{button.disabled=false}
};
async function deleteSchoolStudent(student){
 const name=student.name||student.fullName||student.id;
 if(!profile?.schoolId||student.schoolId!==profile.schoolId){
  status('studentMsg','Deletion blocked: this student is not registered under your school account. Refresh the list and try again.');
  return;
 }
 if(!confirm('Permanently delete '+name+' from this school? This removes the student record. Linked history cleanup will be attempted separately.'))return;
 const tr=[...document.querySelectorAll('#students tr')].find(row=>row.dataset.studentId===student.id);
 const buttons=tr?[...tr.querySelectorAll('button')]:[];
 buttons.forEach(b=>b.disabled=true);
 status('studentMsg','Verifying student ownership and deleting '+name+'…');
 try{
  const studentRef=doc(db,'Students',student.id);
  const current=await getDoc(studentRef);
  if(!current.exists())throw new Error('This student record no longer exists. Refresh the student list.');
  if(current.data().schoolId!==profile.schoolId)throw new Error('This student belongs to a different school.');
  await deleteDoc(studentRef);
  // The student is deleted first. Clean up linked records independently so a
  // missing optional composite index cannot make the delete appear to fail.
  const cleanup=[];
  for(const collectionName of ['attendance','pickup_records','movement_history','movements']){
   try{
    const snap=await getDocs(query(collection(db,collectionName),where('schoolId','==',profile.schoolId),where('studentId','==',student.id)));
    for(let i=0;i<snap.docs.length;i+=450){
     const batch=writeBatch(db);
     snap.docs.slice(i,i+450).forEach(d=>batch.delete(d.ref));
     await batch.commit();
    }
   }catch(cleanupError){
    cleanup.push(collectionName+': '+(cleanupError.code||cleanupError.message||'cleanup unavailable'));
   }
  }
  await refresh();
  if(cleanup.length)status('studentMsg',name+' was deleted successfully. Some old activity history could not be cleaned automatically: '+cleanup.join('; '));
  else status('studentMsg',name+' deleted successfully. Linked activity records were also cleaned where present.');
  try{await loadSchoolMovement()}catch(e){console.warn('Movement refresh after student deletion:',e)}
 }catch(err){
  status('studentMsg','Student deletion failed: '+(err?.code?err.code+' — ':'')+(err?.message||String(err)));
  await refresh().catch(()=>{});
 }finally{buttons.forEach(b=>b.disabled=false)}
}
async function deleteSchoolAccount(person,role){
  const name=person.name||person.email||person.id;
  const messageId=role==='driver'?'driverMsg':role==='child_minder'?'childMinderMsg':'parentMsg';
  if(role==='parent'){
    if(!profile?.schoolId||person.schoolId!==profile.schoolId||person.role!=='parent'){
      status(messageId,'Deletion blocked: this parent is not registered under your school account. Refresh the list and try again.');
      return;
    }
    if(!confirm('Remove parent '+name+' from '+(profile.schoolName||'this school')+'? Their school profile will be deleted and linked children will be unlinked. Their Firebase login may remain on the free Spark plan.'))return;
    status(messageId,'Verifying parent ownership and removing parent…');
    try{
      const parentRef=doc(db,'users',person.id);
      const current=await getDoc(parentRef);
      if(!current.exists())throw new Error('This parent profile no longer exists. Refresh the list.');
      const data=current.data();
      if(data.schoolId!==profile.schoolId||data.role!=='parent')throw new Error('Parent school ownership could not be verified.');
      const linked=await getDocs(query(collection(db,'Students'),where('schoolId','==',profile.schoolId),where('parentUid','==',person.id)));
      for(let i=0;i<linked.docs.length;i+=400){
        const batch=writeBatch(db);
        linked.docs.slice(i,i+400).forEach(studentDoc=>batch.update(studentDoc.ref,{parentUid:'',parentEmail:'',parentName:'',parentContact:'',updatedAt:serverTimestamp()}));
        await batch.commit();
      }
      await deleteDoc(parentRef);
      status(messageId,'Parent removed from this school and '+linked.size+' linked child record(s) unlinked. The Firebase Authentication login may remain because Spark does not support server-side account deletion.');
      await refresh();
      await loadSchoolMovement();
    }catch(err){
      status(messageId,'Could not remove parent: '+(err.code?err.code+' — ':'')+(err.message||'Unknown error'));
      await refresh().catch(()=>{});
    }
    return;
  }
  if(role==='child_minder'){
    if(!confirm('Remove '+name+' from '+profile.schoolName+'? This removes the child minder school profile and access, and unassigns them from students and transport services. The Firebase Authentication login itself cannot be erased on the free Spark plan.'))return;
    status(messageId,'Removing child minder from school…');
    try{
      const [studentSnap,serviceSnap]=await Promise.all([
        getDocs(query(collection(db,'Students'),where('schoolId','==',profile.schoolId),where('childMinderUid','==',person.id))),
        getDocs(query(collection(db,'transport_services'),where('schoolId','==',profile.schoolId),where('childMinderUid','==',person.id)))
      ]);
      for(let i=0;i<studentSnap.docs.length;i+=400){
        const batch=writeBatch(db);
        studentSnap.docs.slice(i,i+400).forEach(d=>batch.update(d.ref,{childMinderUid:'',childMinderName:'',updatedAt:serverTimestamp()}));
        await batch.commit();
      }
      for(let i=0;i<serviceSnap.docs.length;i+=400){
        const batch=writeBatch(db);
        serviceSnap.docs.slice(i,i+400).forEach(d=>batch.update(d.ref,{childMinderUid:'',childMinderName:'',updatedAt:serverTimestamp()}));
        await batch.commit();
      }
      await deleteDoc(doc(db,'users',person.id));
      status(messageId,'Child minder removed from school and access profile deleted. Firebase Authentication login remains because Spark does not support server-side account deletion.');
      await refresh();await loadSchoolMovement();
    }catch(err){status(messageId,'Could not remove child minder: '+(err.code?err.code+' — ':'')+(err.message||'Unknown error'))}
    return;
  }
  if(!confirm('Permanently delete this '+role+' account ('+name+') from '+profile.schoolName+'?'))return;
  status(messageId,'Deleting '+role+' account…');
  try{
    if(!deleteSchoolUser){deleteSchoolUser=functionsSdk.httpsCallable(functionsSdk.getFunctions(app),'permanentlyDeleteSchoolUser');}
    await deleteSchoolUser({uid:person.id});
    status(messageId,'The '+role+' account and login have been permanently deleted.');
    await refresh();await loadSchoolMovement();
  }catch(err){status(messageId,'Could not delete '+role+': '+(err.message||'Unknown error'))}
}

async function loadSchoolFeePayments(){
 const body=$('schoolFeePayments');if(!body||!profile?.schoolId)return;
 body.replaceChildren();status('schoolFeePaymentsStatus','Loading M-Pesa, Pochi and Send Money records…');
 try{
  const [darajaSnap,manualSnap]=await Promise.all([
   getDocs(query(collection(db,'school_fee_payments'),where('schoolId','==',profile.schoolId))),
   getDocs(query(collection(db,'parent_payment_submissions'),where('schoolId','==',profile.schoolId)))
  ]);
  const dateValue=value=>{if(value?.toDate)return value.toDate();if(value instanceof Date)return value;const parsed=new Date(value||'');return Number.isNaN(parsed.getTime())?null:parsed};
  const darajaRows=darajaSnap.docs.map(d=>({id:d.id,...d.data(),recordSource:'daraja'}));
  const manualRows=manualSnap.docs.map(d=>({id:d.id,...d.data(),recordSource:'manual'}));
  const rows=[...darajaRows,...manualRows].sort((a,b)=>(dateValue(b.callbackReceivedAt||b.createdAt)?.getTime()||0)-(dateValue(a.callbackReceivedAt||a.createdAt)?.getTime()||0)).slice(0,150);
  if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=8;td.textContent='No fee payments or submitted M-Pesa receipts recorded yet.';tr.append(td);body.append(tr);status('schoolFeePaymentsStatus','No payment records yet.');return}
  rows.forEach(payment=>{
   const tr=document.createElement('tr');
   const method=payment.recordSource==='manual'?(payment.merchantType==='send_money'?'Send Money':payment.merchantType==='pochi'?'Pochi La Biashara':String(payment.merchantType||'Manual M-Pesa')):(payment.sandbox?'Daraja Sandbox':'M-Pesa Daraja');
   const state=payment.recordSource==='manual'?(payment.status==='verified'?'paid · VERIFIED':payment.status==='rejected'?'rejected':'pending · VERIFY RECEIPT'):(payment.status||'pending')+(payment.sandbox?' · SANDBOX':'');
   const date=dateValue(payment.callbackReceivedAt||payment.createdAt);
   const values=[payment.studentName||payment.studentId||'Student',payment.parentName||'Parent','KSh '+Number(payment.amountKES||0).toLocaleString(),payment.phoneNumber||payment.parentPhone||'—',method,state,payment.mpesaReceiptNumber||payment.receiptCode||'—',date?date.toLocaleString():'—'];
   values.forEach(value=>{const td=document.createElement('td');td.textContent=String(value??'—');tr.append(td)});body.append(tr);
  });
  status('schoolFeePaymentsStatus','Showing '+rows.length+' records: '+darajaRows.length+' Daraja transaction(s) and '+manualRows.length+' parent-submitted receipt(s). Manual receipts are not counted as paid until verified.');
 }catch(error){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=8;td.textContent='Could not load payment records: '+(error.message||error);tr.append(td);body.append(tr);status('schoolFeePaymentsStatus','Payment records could not be loaded.')}
}
$('refreshSchoolFeePayments')?.addEventListener('click',loadSchoolFeePayments);
async function refresh(){const sid=profile.schoolId;const [ss,ds,ps,cs]=await Promise.all([getDocs(query(collection(db,'Students'),where('schoolId','==',sid))),getDocs(query(collection(db,'users'),where('schoolId','==',sid),where('role','==','driver'))),getDocs(query(collection(db,'users'),where('schoolId','==',sid),where('role','==','parent'))),getDocs(query(collection(db,'users'),where('schoolId','==',sid),where('role','==','child_minder')))]);students=ss.docs.map(d=>({id:d.id,...d.data()}));drivers=ds.docs.map(d=>({id:d.id,...d.data()}));populatePickupPinDrivers();populatePickupPinStudents();parents=ps.docs.map(d=>({id:d.id,...d.data()}));childMinders=cs.docs.map(d=>({id:d.id,...d.data()}));const driverSelect=$('assignedDriver'),previous=driverSelect.value;driverSelect.innerHTML='<option value="">Assign driver (optional)</option>';drivers.forEach(d=>{const o=document.createElement('option');o.value=d.id;o.textContent=d.name||d.email;driverSelect.append(o)});if(previous)driverSelect.value=previous;const sb=$('students');sb.innerHTML='';for(const s of students){const tr=document.createElement('tr');const photoCell=document.createElement('td');const photoUrl=studentPhotoUrl(s);if(photoUrl){const img=document.createElement('img');img.src=photoUrl;img.alt=(s.name||'Student')+' photo';img.loading='lazy';img.style.cssText='width:56px;height:56px;object-fit:cover;border-radius:8px';img.onerror=()=>{img.remove();photoCell.textContent='No photo'};photoCell.append(img)}else photoCell.textContent='No photo';tr.append(photoCell);const d=drivers.find(x=>x.id===(s.driverUid||s.assignedDriverUid));for(const v of [s.name||s.fullName,s.className,s.route,s.parentContact,s.monthlyTransportFeeKES!=null?'KSh '+Number(s.monthlyTransportFeeKES).toLocaleString():'—',d?.name]){const td=document.createElement('td');td.textContent=v||'—';tr.append(td)}tr.dataset.studentId=s.id;const action=document.createElement('td');action.style.cssText='min-width:150px;white-space:nowrap;display:table-cell';const edit=document.createElement('button');edit.type='button';edit.textContent='Edit';edit.setAttribute('aria-label','Edit '+(s.name||s.fullName||'student'));edit.style.cssText='display:inline-block!important;visibility:visible!important;opacity:1!important;width:auto!important;min-width:64px;padding:9px 12px;margin:0 6px 6px 0;background:#145b91;color:#fff;border:0;border-radius:6px;font-weight:700';edit.onclick=()=>openStudentEditor(s);const del=document.createElement('button');del.type='button';del.textContent='Delete';del.setAttribute('aria-label','Delete '+(s.name||s.fullName||'student'));del.style.cssText='display:inline-block!important;visibility:visible!important;opacity:1!important;width:auto!important;min-width:70px;padding:9px 12px;background:#a52828;color:#fff;border:0;border-radius:6px;font-weight:700';del.onclick=()=>deleteSchoolStudent(s);action.append(edit,del);tr.append(action);sb.append(tr)}const dbod=$('drivers');dbod.innerHTML='';drivers.forEach(d=>{const tr=document.createElement('tr');for(const v of [d.name,d.email,d.phone||d.phoneNumber,d.vehicle||d.driverVehicle,d.staffNumber||d.staffNo,d.licenceNumber||d.licenseNumber||d.licence||'—',d.licenceExpiry||d.licenseExpiry||'—',d.active===false?'Disabled':'Active']){const td=document.createElement('td');td.textContent=v||'—';tr.append(td)}const td=document.createElement('td'),call=document.createElement('a'),edit=document.createElement('button'),del=document.createElement('button');const phone=String(d.phone||d.phoneNumber||'').trim();call.textContent='Call';call.setAttribute('aria-label','Call '+(d.name||'driver'));call.style.cssText='display:inline-block;width:auto;margin:0 6px 6px 0;padding:9px 12px;border-radius:7px;background:#18794e;color:#fff;text-decoration:none;font-weight:700';if(phone){call.href='tel:'+phone.replace(/[^+\\d]/g,'')}else{call.removeAttribute('href');call.setAttribute('aria-disabled','true');call.style.opacity='.5';call.title='No phone number saved for this driver'}edit.type='button';edit.textContent='Edit';edit.style.cssText='width:auto;margin:0 6px 6px 0;background:#145b91';edit.onclick=()=>openDriverEditor(d);del.type='button';del.textContent='Delete';del.style.cssText='width:auto;background:#a52828';del.onclick=()=>deleteSchoolAccount(d,'driver');td.append(call,edit,del);tr.append(td);dbod.append(tr)});const notificationDriver=$('notificationDriver');if(notificationDriver){const selected=notificationDriver.value;notificationDriver.innerHTML='<option value="">Choose a driver</option><option value="__all__">All drivers in this school</option>';drivers.filter(d=>d.active!==false).forEach(d=>{const o=document.createElement('option');o.value=d.id;o.textContent=(d.name||d.email||d.id)+' · '+(d.vehicle||'No vehicle');notificationDriver.append(o)});if(selected)notificationDriver.value=selected;}const pb=$('parents');pb.innerHTML='';parents.forEach(p=>{const linked=students.filter(st=>(p.studentIds||[]).includes(st.id));const tr=document.createElement('tr');const nameCell=document.createElement('td');nameCell.style.cssText='min-width:190px';const name=document.createElement('strong');name.textContent=p.name||'—';nameCell.append(name);const edit=document.createElement('button');edit.type='button';edit.textContent='✏️ Edit parent / Link children';edit.setAttribute('aria-label','Edit parent and link children for '+(p.name||p.email||p.id));edit.style.cssText='display:block!important;visibility:visible!important;opacity:1!important;width:auto!important;max-width:100%;white-space:normal;margin:8px 0 2px;padding:10px 12px;background:#145b91;color:#fff;border:0;border-radius:7px;font-weight:750;font-size:14px';edit.onclick=()=>openParentEditor(p);nameCell.append(edit);tr.append(nameCell);for(const v of [p.email,p.phone,linked.map(st=>st.name||st.fullName||st.id).join(', ')||'No child linked']){const cell=document.createElement('td');cell.textContent=v||'—';tr.append(cell)}const action=document.createElement('td');const del=document.createElement('button');del.type='button';del.textContent='Delete';del.style.cssText='width:auto;background:#a52828';del.onclick=()=>deleteSchoolAccount(p,'parent');action.append(del);tr.append(action);pb.append(tr)});const cmBody=$('childMinders');if(cmBody){cmBody.replaceChildren();childMinders.forEach(cm=>{const tr=document.createElement('tr'),photoCell=document.createElement('td'),photoUrl=childMinderPhotoUrl(cm);if(photoUrl){const img=document.createElement('img');img.src=photoUrl;img.alt=(cm.name||'Child minder')+' profile photo';img.loading='lazy';img.style.cssText='width:56px;height:56px;object-fit:cover;border-radius:50%';img.onerror=()=>{img.remove();photoCell.textContent='No photo'};photoCell.append(img)}else photoCell.textContent='No photo';tr.append(photoCell);const assigned=students.filter(st=>(cm.studentIds||[]).includes(st.id));for(const value of [cm.name,cm.email,cm.phone,assigned.map(st=>st.name||st.fullName||st.id).join(', ')||'No children assigned',cm.active===false?'Suspended':'Active']){const td=document.createElement('td');td.textContent=value||'—';tr.append(td)}const td=document.createElement('td'),edit=document.createElement('button'),statusBtn=document.createElement('button'),deleteBtn=document.createElement('button');td.style.cssText='min-width:220px;white-space:nowrap';edit.type='button';edit.textContent='Edit / Assign';edit.style.cssText='width:auto;margin:0 6px 6px 0;background:#145b91';edit.onclick=()=>openChildMinderEditor(cm);statusBtn.type='button';statusBtn.textContent=cm.active===false?'Reactivate':'Suspend';statusBtn.style.cssText='width:auto;margin:0 6px 6px 0;background:'+(cm.active===false?'#18794e':'#a52828');statusBtn.onclick=()=>toggleChildMinderStatus(cm);deleteBtn.type='button';deleteBtn.textContent='Delete';deleteBtn.setAttribute('aria-label','Permanently delete child minder '+(cm.name||cm.email||''));deleteBtn.style.cssText='display:inline-block!important;width:auto!important;min-width:70px;padding:9px 12px;margin:0 0 6px;background:#8b1e1e;color:#fff;border:0;border-radius:6px;font-weight:700';deleteBtn.onclick=()=>deleteSchoolAccount(cm,'child_minder');td.append(edit,statusBtn,deleteBtn);tr.append(td);cmBody.append(tr)})}const cmSelect=$('childMinderStudents');if(cmSelect){const selected=[...cmSelect.selectedOptions].map(o=>o.value);cmSelect.replaceChildren();students.forEach(st=>{const o=document.createElement('option');o.value=st.id;o.textContent=(st.name||st.fullName||st.id)+' · '+(st.className||'Class not set');o.selected=selected.includes(st.id);cmSelect.append(o)})}populateParentNotificationTargets();populateSchoolTransportChoices();refreshTransportServices();refreshSchoolFleet();populateFleetDriverChoices();loadSchoolFeePayments();const sel=$('parentStudent');sel.innerHTML='<option value="">Choose child</option>';students.forEach(s=>{const o=document.createElement('option');o.value=s.id;o.textContent=s.name||s.id;sel.append(o)})}


let editingFleetVehicleId=null,editingFleetVehicle=null;
function populateFleetDriverChoices(){const s=$('fleetVehicleDriver'),old=s.value;s.replaceChildren(new Option('No driver assigned yet',''));drivers.filter(d=>d.active!==false&&d.schoolId===profile?.schoolId).forEach(d=>s.add(new Option(d.name||d.email||d.id,d.id)));if(old)s.value=old}
function resetFleetVehicleForm(){editingFleetVehicleId=null;editingFleetVehicle=null;$('schoolFleetForm').reset();$('fleetVehiclePhotoPreview').hidden=true;$('fleetVehiclePhotoPreview').removeAttribute('src');$('fleetVehicleSave').textContent='Register vehicle';$('fleetVehicleCancel').hidden=true;populateFleetDriverChoices()}
function editFleetVehicle(v){if(v.schoolId!==profile?.schoolId)return;editingFleetVehicleId=v.id;editingFleetVehicle=v;$('fleetVehicleType').value=v.vehicleType||'car';$('fleetVehicleMake').value=v.makeModel||'';$('fleetVehicleRegistration').value=v.registration||'';$('fleetVehicleSeats').value=v.seats||'';populateFleetDriverChoices();$('fleetVehicleDriver').value=v.driverUid||'';$('fleetVehiclePhoto').value='';const p=$('fleetVehiclePhotoPreview');if(v.vehiclePhotoURL){p.src=v.vehiclePhotoURL;p.hidden=false}else{p.removeAttribute('src');p.hidden=true}$('fleetVehicleSave').textContent='Save vehicle changes';$('fleetVehicleCancel').hidden=false;$('schoolFleetPanel').scrollIntoView({behavior:'smooth',block:'start'})}
async function refreshSchoolFleet(){const body=$('schoolFleetRows');if(!body||!profile?.schoolId)return;body.replaceChildren();try{const snap=await getDocs(query(collection(db,'school_vehicles'),where('schoolId','==',profile.schoolId)));const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.registration||'').localeCompare(b.registration||''));rows.forEach(v=>{const tr=document.createElement('tr'),photo=document.createElement('td');if(v.vehiclePhotoURL){const img=document.createElement('img');img.src=v.vehiclePhotoURL;img.alt='Vehicle photo';img.style.cssText='width:76px;height:56px;object-fit:cover;border-radius:7px';photo.append(img)}else photo.textContent='No photo';tr.append(photo);[String(v.vehicleType||'car').toUpperCase(),v.makeModel||'—',v.registration||'—',String(v.seats||'—'),v.driverName||'Unassigned',v.active===false?'Inactive':'Active'].forEach(x=>{const td=document.createElement('td');td.textContent=x;tr.append(td)});const td=document.createElement('td'),edit=document.createElement('button'),toggle=document.createElement('button'),del=document.createElement('button');edit.type=toggle.type=del.type='button';edit.textContent='Edit';edit.style.width='auto';edit.onclick=()=>editFleetVehicle(v);toggle.textContent=v.active===false?'Activate':'Deactivate';toggle.style.cssText='width:auto;background:#526579;margin:2px';toggle.onclick=async()=>{toggle.disabled=true;try{await updateDoc(doc(db,'school_vehicles',v.id),{active:v.active===false,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});await refreshSchoolFleet()}catch(e){status('fleetVehicleMsg','Status update failed: '+e.message);toggle.disabled=false}};del.textContent='Delete';del.style.cssText='width:auto;background:#a52828;margin:2px';del.onclick=async()=>{if(!confirm('Delete vehicle '+v.registration+'?'))return;del.disabled=true;try{await deleteDoc(doc(db,'school_vehicles',v.id));await refreshSchoolFleet()}catch(e){status('fleetVehicleMsg','Delete failed: '+e.message);del.disabled=false}};td.append(edit,toggle,del);tr.append(td);body.append(tr)});if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=8;td.textContent='No cars, vans or buses registered yet.';tr.append(td);body.append(tr)}status('fleetVehicleMsg',rows.length+' school vehicle(s) registered.')}catch(e){status('fleetVehicleMsg','Could not load fleet: '+(e.code||e.message))}}
$('fleetVehiclePhoto').onchange=()=>{const f=$('fleetVehiclePhoto').files?.[0],p=$('fleetVehiclePhotoPreview');if(!f){p.hidden=true;return}if(!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size>5*1024*1024){status('fleetVehicleMsg','Use JPG, PNG or WEBP up to 5 MB.');$('fleetVehiclePhoto').value='';p.hidden=true;return}p.src=URL.createObjectURL(f);p.hidden=false};
$('fleetVehicleCancel').onclick=resetFleetVehicleForm;$('schoolFleetRefresh').onclick=refreshSchoolFleet;
$('schoolFleetForm').onsubmit=async e=>{e.preventDefault();const sid=profile?.schoolId,type=$('fleetVehicleType').value,registration=$('fleetVehicleRegistration').value.trim().toUpperCase(),uid=$('fleetVehicleDriver').value,driver=drivers.find(d=>d.id===uid),seats=Number($('fleetVehicleSeats').value);if(!sid){status('fleetVehicleMsg','School account not loaded.');return}if(uid&&(!driver||driver.schoolId!==sid||driver.role!=='driver')){status('fleetVehicleMsg','Select a driver from this school.');return}if(!Number.isInteger(seats)||seats<1||seats>100){status('fleetVehicleMsg','Enter passenger capacity from 1 to 100.');return}const data={schoolId:sid,schoolName:profile.schoolName||profile.name||sid,vehicleType:type,makeModel:$('fleetVehicleMake').value.trim(),registration,seats,driverUid:uid,driverName:driver?(driver.name||driver.email||'Driver'):'',driverEmail:driver?.email||'',driverPhone:driver?.phone||driver?.phoneNumber||'',active:editingFleetVehicle?.active!==false,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid},photo=$('fleetVehiclePhoto').files?.[0],b=$('fleetVehicleSave');b.disabled=true;try{let id=editingFleetVehicleId;if(id){if(editingFleetVehicle?.schoolId!==sid)throw new Error('School ownership check failed.');await updateDoc(doc(db,'school_vehicles',id),data)}else{id=(await addDoc(collection(db,'school_vehicles'),{...data,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid})).id}if(photo){status('fleetVehicleMsg','Vehicle saved. Uploading photo…');const up=await uploadStudentPhoto(id,photo,auth.currentUser.uid,'vehicle');await updateDoc(doc(db,'school_vehicles',id),{vehiclePhotoURL:up.photoURL,vehiclePhotoPath:up.photoPath,vehiclePhotoOwnerUid:up.ownerUid||auth.currentUser.uid,vehiclePhotoUploadedAt:serverTimestamp()})}status('fleetVehicleMsg','Vehicle registered / updated successfully.');resetFleetVehicleForm();await refreshSchoolFleet()}catch(err){status('fleetVehicleMsg','Could not save vehicle: '+(err.code||err.message))}finally{b.disabled=false}};

let editingTransportServiceId=null;
let editingTransportService=null;
function populateSchoolTransportChoices(){
 const driverSelect=$('schoolTransportDriver'),studentSelect=$('schoolTransportStudents');
 if(!driverSelect||!studentSelect)return;
 const oldDriver=driverSelect.value,oldStudents=new Set([...studentSelect.selectedOptions].map(o=>o.value));
 driverSelect.replaceChildren(new Option('Choose assigned driver',''));
 drivers.filter(d=>d.active!==false).forEach(d=>driverSelect.add(new Option((d.name||d.email||d.id)+(d.phone?' · '+d.phone:''),d.id)));
 if(oldDriver)driverSelect.value=oldDriver;
 studentSelect.replaceChildren();
 students.forEach(s=>{const o=new Option((s.name||s.fullName||s.id)+' · '+(s.className||'Class not set')+(s.route?' · '+s.route:''),s.id);o.selected=oldStudents.has(s.id);studentSelect.add(o)});
}
function resetSchoolTransportForm(){
 editingTransportServiceId=null;editingTransportService=null;$('schoolTransportForm').reset();$('schoolTransportSeats').value=7;$('schoolTransportPhotoPreview').hidden=true;$('schoolTransportPhotoPreview').removeAttribute('src');
 $('schoolTransportSave').textContent='Create transport service';$('schoolTransportCancel').hidden=true;
 populateSchoolTransportChoices();
}
function editSchoolTransportService(service){
 if(service.schoolId!==profile.schoolId){status('schoolTransportMsg','This service belongs to another school.');return}
 editingTransportServiceId=service.id;editingTransportService=service;
 $('schoolTransportPhoto').value='';const photoPreview=$('schoolTransportPhotoPreview');if(service.vehiclePhotoURL){photoPreview.src=service.vehiclePhotoURL;photoPreview.hidden=false}else{photoPreview.removeAttribute('src');photoPreview.hidden=true}
 $('schoolTransportName').value=service.name||'';$('schoolTransportType').value=service.serviceType||'carpool';
 $('schoolTransportRoute').value=service.route||'';$('schoolTransportVehicle').value=service.vehicle||'';
 $('schoolTransportRegistration').value=service.registration||'';$('schoolTransportSeats').value=service.seats||7;
 $('schoolTransportDriver').value=service.driverUid||'';$('schoolTransportPickup').value=service.pickupPoint||'';
 $('schoolTransportDropoff').value=service.dropoffPoint||'';$('schoolTransportTime').value=service.departureTime||'';
 $('schoolTransportFee').value=service.feePerStudent??'';
 [...$('schoolTransportStudents').options].forEach(o=>o.selected=(service.studentIds||[]).includes(o.value));
 $('schoolTransportSave').textContent='Save transport changes';$('schoolTransportCancel').hidden=false;
 $('schoolTransportPanel').scrollIntoView({behavior:'smooth',block:'start'});
}
async function refreshTransportServices(){
 const body=$('schoolTransportRows');if(!body||!profile?.schoolId)return;
 body.replaceChildren();status('schoolTransportMsg','Loading your school transport services…');
 try{
  const snap=await getDocs(query(collection(db,'transport_services'),where('schoolId','==',profile.schoolId)));
  const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toDate?.().getTime?.()||0)-(a.createdAt?.toDate?.().getTime?.()||0));
  rows.forEach(service=>{
   const tr=document.createElement('tr');
   const photoCell=document.createElement('td');if(service.vehiclePhotoURL){const img=document.createElement('img');img.src=service.vehiclePhotoURL;img.alt=(service.vehicle||service.name||'Car')+' photo';img.loading='lazy';img.style.cssText='width:76px;height:56px;object-fit:cover;border-radius:7px';img.onerror=()=>{img.remove();photoCell.textContent='No photo'};photoCell.append(img)}else photoCell.textContent='No photo';tr.append(photoCell);
   const values=[service.name||'—',service.serviceType==='carpool'?'Carpool':'Private car',service.route||'—',(service.vehicle||'Vehicle')+' · '+(service.registration||'—'),service.driverName||drivers.find(d=>d.id===service.driverUid)?.name||'—',(service.studentNames||[]).join(', ')+' ('+(service.studentIds||[]).length+')',service.departureTime||'Not set',service.active===false?'Inactive':'Active'];
   values.forEach(v=>{const td=document.createElement('td');td.textContent=String(v);tr.append(td)});
   const actions=document.createElement('td'),edit=document.createElement('button'),toggle=document.createElement('button'),del=document.createElement('button');
   edit.type=toggle.type=del.type='button';edit.textContent='Edit';edit.style.cssText='width:auto;margin:2px';edit.onclick=()=>editSchoolTransportService(service);
   toggle.textContent=service.active===false?'Activate':'Deactivate';toggle.style.cssText='width:auto;margin:2px;background:#526579';toggle.onclick=async()=>{toggle.disabled=true;try{await updateDoc(doc(db,'transport_services',service.id),{active:service.active===false,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});await refreshTransportServices()}catch(e){status('schoolTransportMsg','Could not change service status: '+(e.code||e.message));toggle.disabled=false}};
   del.textContent='Delete';del.style.cssText='width:auto;margin:2px;background:#a52828';del.onclick=async()=>{if(!confirm('Permanently delete '+(service.name||'this transport service')+'?'))return;del.disabled=true;try{await deleteDoc(doc(db,'transport_services',service.id));if(editingTransportServiceId===service.id)resetSchoolTransportForm();await refreshTransportServices()}catch(e){status('schoolTransportMsg','Could not delete service: '+(e.code||e.message));del.disabled=false}};
   actions.append(edit,toggle,del);tr.append(actions);body.append(tr);
  });
  if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=10;td.textContent='No carpool or private-car services have been created for this school yet.';tr.append(td);body.append(tr)}
  status('schoolTransportMsg',rows.length+' transport service(s) loaded for '+(profile.schoolName||'your school')+'.');
 }catch(e){status('schoolTransportMsg','Could not load school transport services: '+(e.code||e.message))}
}
$('schoolTransportType').addEventListener('change',()=>{const max=$('schoolTransportType').value==='private_car'?7:53;$('schoolTransportSeats').max=String(max);if(Number($('schoolTransportSeats').value)>max)$('schoolTransportSeats').value=max});
$('schoolTransportPhoto').onchange=()=>{const file=$('schoolTransportPhoto').files?.[0],preview=$('schoolTransportPhotoPreview');if(!file){preview.hidden=true;preview.removeAttribute('src');return}if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024){status('schoolTransportMsg','Use a JPG, PNG or WEBP car photo up to 5 MB.');$('schoolTransportPhoto').value='';preview.hidden=true;return}preview.src=URL.createObjectURL(file);preview.hidden=false};
$('schoolTransportCancel').onclick=resetSchoolTransportForm;
$('schoolTransportRefresh').onclick=refreshTransportServices;
$('schoolTransportForm').onsubmit=async e=>{
 e.preventDefault();const schoolId=profile?.schoolId,driverUid=$('schoolTransportDriver').value;
 const selected=[...$('schoolTransportStudents').selectedOptions].map(o=>o.value),assignedStudents=students.filter(s=>selected.includes(s.id));
 const seats=Number($('schoolTransportSeats').value),type=$('schoolTransportType').value,driver=drivers.find(d=>d.id===driverUid);
 if(!schoolId){status('schoolTransportMsg','Your school account is not loaded. Sign in again.');return}
 if(!driver||driver.schoolId!==schoolId||driver.role!=='driver'){status('schoolTransportMsg','Choose an active driver assigned to this school.');return}
 if(!selected.length||assignedStudents.length!==selected.length){status('schoolTransportMsg','Select at least one registered student from this school.');return}
 if(selected.length>seats||seats<1||seats>(type==='private_car'?7:53)){status('schoolTransportMsg',type==='private_car'?'Private-car services support up to 7 passenger seats.':'Carpool services support up to 53 passenger seats; seats must cover all selected students.');return}
 const data={name:$('schoolTransportName').value.trim(),serviceType:type,schoolId,schoolName:profile.schoolName||profile.name||schoolId,route:$('schoolTransportRoute').value.trim(),vehicle:$('schoolTransportVehicle').value.trim(),registration:$('schoolTransportRegistration').value.trim(),seats,driverUid,driverName:driver.name||driver.email||'Driver',driverEmail:driver.email||'',driverPhone:driver.phone||'',pickupPoint:$('schoolTransportPickup').value.trim(),dropoffPoint:$('schoolTransportDropoff').value.trim(),departureTime:$('schoolTransportTime').value||'',feePerStudent:Number($('schoolTransportFee').value||0),studentIds:assignedStudents.map(s=>s.id),studentNames:assignedStudents.map(s=>s.name||s.fullName||s.id),parentUids:[...new Set([...assignedStudents.flatMap(s=>[s.parentUid,...(Array.isArray(s.parentUids)?s.parentUids:[]) ]),...parents.filter(p=>(p.studentIds||[]).some(id=>selected.includes(id))).map(p=>p.id)].filter(uid=>typeof uid==='string'&&uid.trim()))],active:true,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid};
 const btn=$('schoolTransportSave');btn.disabled=true;status('schoolTransportMsg',editingTransportServiceId?'Saving service changes…':'Creating transport service…');
 try{if(editingTransportServiceId){
   if(!editingTransportService||editingTransportService.id!==editingTransportServiceId||editingTransportService.schoolId!==schoolId)throw new Error('The selected service could not be verified for this school. Refresh services and try again.');
   await updateDoc(doc(db,'transport_services',editingTransportServiceId),{...data,active:editingTransportService.active!==false});
   const carPhoto=$('schoolTransportPhoto').files?.[0];if(carPhoto){status('schoolTransportMsg','Service details saved. Uploading car photo…');const uploaded=await uploadStudentPhoto(editingTransportServiceId,carPhoto,auth.currentUser.uid,'vehicle');await updateDoc(doc(db,'transport_services',editingTransportServiceId),{vehiclePhotoURL:uploaded.photoURL,vehiclePhotoPath:uploaded.photoPath,vehiclePhotoOwnerUid:uploaded.ownerUid||auth.currentUser.uid,vehiclePhotoUploadedAt:serverTimestamp()})}
  }else{
   const created=await addDoc(collection(db,'transport_services'),{...data,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid});
   const carPhoto=$('schoolTransportPhoto').files?.[0];
   if(carPhoto){status('schoolTransportMsg','Transport service saved. Uploading car photo…');const uploaded=await uploadStudentPhoto(created.id,carPhoto,auth.currentUser.uid,'vehicle');await updateDoc(doc(db,'transport_services',created.id),{vehiclePhotoURL:uploaded.photoURL,vehiclePhotoPath:uploaded.photoPath,vehiclePhotoOwnerUid:uploaded.ownerUid||auth.currentUser.uid,vehiclePhotoUploadedAt:serverTimestamp()});}
  }
  await updateDoc(doc(db,'users',driverUid),{vehicle:data.vehicle,driverVehicle:data.vehicle,vehicleRegistration:data.registration,registration:data.registration,updatedAt:serverTimestamp()});
  status('schoolTransportMsg',editingTransportServiceId?'Transport service updated successfully'+($('schoolTransportPhoto').files?.length?' with car photo.':'.'):'Transport service created successfully'+($('schoolTransportPhoto').files?.length?' with car photo.':'.'));resetSchoolTransportForm();await refreshTransportServices();
 }catch(err){status('schoolTransportMsg','Could not save transport service: '+(err.code||err.message))}
 finally{btn.disabled=false}
};

let editingSchoolParent=null;
function openParentEditor(parent){
 if(!profile||parent.schoolId!==profile.schoolId){status('parentEditMsg','You can only edit parents registered to your own school.');return}
 editingSchoolParent=parent;
 $('parentEditIdentity').textContent='Editing '+(parent.name||parent.email||parent.id)+' · Login email: '+(parent.email||'not recorded');
 $('editParentName').value=parent.name||'';
 $('editParentPhone').value=parent.phone||parent.phoneNumber||parent.mobile||'';
 const select=$('editParentChildren');select.replaceChildren();
 students.forEach(st=>{const option=document.createElement('option');option.value=st.id;option.textContent=(st.name||st.fullName||st.id)+' · '+(st.className||st.class||'Class not set');option.selected=(parent.studentIds||[]).includes(st.id);select.append(option)});
 status('parentEditMsg','');
 $('parentEditPanel').hidden=false;
 $('parentEditPanel').scrollIntoView({behavior:'smooth',block:'start'});
}
$('cancelParentEdit').onclick=()=>{$('parentEditForm').reset();$('parentEditPanel').hidden=true;editingSchoolParent=null;status('parentEditMsg','')};
$('parentEditForm').onsubmit=async e=>{
 e.preventDefault();const b=$('parentEditForm').querySelector('button[type="submit"]'),p=editingSchoolParent;
 if(!p||p.schoolId!==profile?.schoolId){status('parentEditMsg','Parent school ownership could not be verified. Refresh and try again.');return}
 const selected=[...$('editParentChildren').selectedOptions].map(o=>o.value);
 if(selected.some(id=>!students.some(st=>st.id===id))) {status('parentEditMsg','A selected child does not belong to this school.');return}
 b.disabled=true;status('parentEditMsg','Saving parent details and child links…');
 try{
  const previous=p.studentIds||[];
  const conflict=selected.map(id=>students.find(x=>x.id===id)).find(st=>st&&(st.parentUid||'')&&st.parentUid!==p.id);
  if(conflict)throw new Error((conflict.name||'This child')+' is already linked to another parent account. Unlink it there first.');
  await updateDoc(doc(db,'users',p.id),{name:$('editParentName').value.trim(),phone:$('editParentPhone').value.trim(),studentIds:selected,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});
  for(const id of selected){
   await updateDoc(doc(db,'Students',id),{parentUid:p.id,parentEmail:p.email||'',parentName:$('editParentName').value.trim(),parentContact:$('editParentPhone').value.trim()});
  }
  for(const id of previous.filter(id=>!selected.includes(id))){
   const st=students.find(x=>x.id===id);
   if(st?.parentUid===p.id)await updateDoc(doc(db,'Students',id),{parentUid:'',parentEmail:'',parentName:'',parentContact:''});
  }
  status('parentEditMsg','Parent details saved. '+selected.length+' child(ren) linked.');
  $('parentEditPanel').hidden=true;editingSchoolParent=null;await refresh();
 }catch(err){status('parentEditMsg','Could not save parent changes: '+(err.message||err))}
 finally{b.disabled=false}
};
let editingSchoolStudent=null;
function openStudentEditor(student){
 if(!profile||student.schoolId!==profile.schoolId){status('studentEditMsg','You can only edit students registered to your own school.');return}
 editingSchoolStudent=student;
 $('studentEditIdentity').textContent='Editing '+(student.name||student.fullName||student.id);
 $('editStudentName').value=student.name||student.fullName||'';
 $('editStudentClass').value=student.className||student.class||'';
 $('editStudentRoute').value=student.route||'';
 $('editStudentParentContact').value=student.parentContact||student.parentPhone||'';
 $('editStudentMonthlyFee').value=Number.isFinite(Number(student.monthlyTransportFeeKES))?String(student.monthlyTransportFeeKES):'';
 const driverSelect=$('editStudentDriver');driverSelect.innerHTML='<option value="">No assigned driver</option>';drivers.forEach(d=>{const option=document.createElement('option');option.value=d.id;option.textContent=d.name||d.email||d.id;driverSelect.append(option)});driverSelect.value=student.driverUid||student.assignedDriverUid||'';
 $('editStudentPhoto').value='';
 const preview=$('editStudentPhotoPreview');const existingPhoto=studentPhotoUrl(student);if(existingPhoto){preview.src=existingPhoto;preview.hidden=false}else{preview.removeAttribute('src');preview.hidden=true}
 status('studentEditMsg','');
 $('studentEditPanel').hidden=false;
 $('studentEditPanel').scrollIntoView({behavior:'smooth',block:'start'});
}
let editStudentPhotoObjectUrl='';
$('editStudentPhoto').onchange=()=>{const file=$('editStudentPhoto').files?.[0],preview=$('editStudentPhotoPreview');if(editStudentPhotoObjectUrl){URL.revokeObjectURL(editStudentPhotoObjectUrl);editStudentPhotoObjectUrl=''}if(!file){const existing=editingSchoolStudent?studentPhotoUrl(editingSchoolStudent):'';if(existing){preview.src=existing;preview.hidden=false}else{preview.removeAttribute('src');preview.hidden=true}return}if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024){status('studentEditMsg','Choose a JPG, PNG or WEBP image up to 5 MB.');$('editStudentPhoto').value='';preview.hidden=true;return}editStudentPhotoObjectUrl=URL.createObjectURL(file);preview.onerror=()=>{status('studentEditMsg','The selected photo preview could not be displayed. Choose another JPG, PNG or WEBP image.');preview.hidden=true};preview.onload=()=>{status('studentEditMsg','Photo preview ready. Save student changes to upload it.');preview.hidden=false};preview.src=editStudentPhotoObjectUrl;preview.hidden=false};
$('cancelStudentEdit').onclick=()=>{$('studentEditForm').reset();$('studentEditPanel').hidden=true;editingSchoolStudent=null;status('studentEditMsg','')};
$('studentEditForm').onsubmit=async e=>{
 e.preventDefault();
 const b=$('studentEditForm').querySelector('button[type="submit"]');
 if(!editingSchoolStudent||editingSchoolStudent.schoolId!==profile?.schoolId){status('studentEditMsg','Student school ownership could not be verified. Refresh and try again.');return}
 const st=editingSchoolStudent,file=$('editStudentPhoto').files?.[0];b.disabled=true;
 let photoUploaded=false;
 try{
  const monthlyTransportFeeKES=Number($('editStudentMonthlyFee').value);
  if(!Number.isSafeInteger(monthlyTransportFeeKES)||monthlyTransportFeeKES<1)throw new Error('Enter a valid monthly transport fee in whole KSh.');
  const changes={name:$('editStudentName').value.trim(),className:$('editStudentClass').value.trim(),route:$('editStudentRoute').value.trim(),parentContact:$('editStudentParentContact').value.trim(),monthlyTransportFeeKES,driverUid:$('editStudentDriver').value||'',assignedDriverUid:$('editStudentDriver').value||'',updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid};
  if(!changes.name)throw new Error('Student name is required.');
  if(file){
   status('studentEditMsg','Uploading student photo… Please keep this page open.');
   const uploaded=await withTimeout(uploadStudentPhoto(st.id,file,auth.currentUser.uid),'Student photo upload',70000);
   photoUploaded=true;
   changes.photoURL=uploaded.photoURL+'?v='+Date.now();
   changes.photoPath=uploaded.photoPath;
   changes.photoOwnerUid=uploaded.ownerUid||auth.currentUser.uid;
   changes.photoUploadedAt=serverTimestamp();
   status('studentEditMsg','Photo uploaded. Saving student details and photo link…');
  }else{
   status('studentEditMsg','Saving student changes…');
  }
  await withTimeout(updateDoc(doc(db,'Students',st.id),changes),'Saving student details and photo',30000);
  status('studentEditMsg','Student changes and photo saved successfully.');
  if(editStudentPhotoObjectUrl){URL.revokeObjectURL(editStudentPhotoObjectUrl);editStudentPhotoObjectUrl=''}
  $('studentEditPanel').hidden=true;editingSchoolStudent=null;$('studentEditForm').reset();
  await refresh();
 }catch(err){
  const message=err?.message||String(err);
  status('studentEditMsg',(photoUploaded?'Photo uploaded, but its link/details could not be saved. Retry Save student changes. ':'Could not save student changes: ')+message);
  console.error('Student edit/photo save failed:',err);
 }finally{b.disabled=false}
};
$('studentForm').onsubmit=async e=>{
 e.preventDefault();
 const form=$('studentForm'),name=$('studentName').value.trim(),file=$('studentPhoto').files?.[0],button=form.querySelector('button[type=submit]');
 if(!name)return;button.disabled=true;
 try{
  let studentRef;
  if(form.dataset.pendingStudentId){
   studentRef=doc(db,'Students',form.dataset.pendingStudentId);
   if(!file)throw new Error('Student details are already saved. Choose the photo again and tap Add student to retry.');
   status('studentMsg','Student already saved. Retrying photo upload…');
  }else{
   studentRef=doc(collection(db,'Students'));
   const monthlyTransportFeeKES=Number($('studentMonthlyFee').value);if(!Number.isSafeInteger(monthlyTransportFeeKES)||monthlyTransportFeeKES<1)throw new Error('Enter a valid monthly transport fee in whole KSh.');
   const data={name,className:$('studentClass').value.trim(),route:$('studentRoute').value.trim(),parentContact:$('parentContact').value.trim(),monthlyTransportFeeKES,schoolId:profile.schoolId,assignedDriverUid:$('assignedDriver').value||'',driverUid:$('assignedDriver').value||'',active:true,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid,photoURL:''};
   status('studentMsg','Saving student record first…');
   await setDoc(studentRef,data);
   form.dataset.pendingStudentId=studentRef.id;
  }
  if(file){
   status('studentMsg','Student record saved. Uploading photo… Please keep this page open.');
   const uploaded=await withTimeout(uploadStudentPhoto(studentRef.id,file),'Student photo upload',70000);
   status('studentMsg','Photo uploaded. Saving its link to the student record…');
   await withTimeout(updateDoc(doc(db,'Students',studentRef.id),{photoURL:uploaded.photoURL+'?v='+Date.now(),photoPath:uploaded.photoPath,photoOwnerUid:uploaded.ownerUid||auth.currentUser.uid,photoUploadedAt:serverTimestamp()}),'Saving student photo link',30000);
  }
  delete form.dataset.pendingStudentId;form.reset();
  const preview=$('studentPhotoPreview');if(preview){preview.hidden=true;preview.removeAttribute('src')}
  status('studentMsg','Student added to '+profile.schoolName+(file?' with photo.':'.'));
  await refresh();
 }catch(err){
  status('studentMsg',err.message||String(err));
  try{await refresh()}catch(refreshError){console.warn('Student refresh failed:',refreshError)}
 }finally{button.disabled=false}
};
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



async function uploadChildMinderPhoto(childMinderId,file){
 if(!file)return null;
 if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Use a JPG, PNG or WEBP image.');
 if(file.size>5*1024*1024)throw new Error('Child minder photo must be 5 MB or smaller.');
 if(!supabaseConfig.url||!supabaseConfig.publishableKey)throw new Error('Supabase photo service is not configured.');
 if(!auth.currentUser)throw new Error('Please sign in again before uploading the profile photo.');
 let response=null,lastNetworkError=null;
 for(let attempt=1;attempt<=3;attempt++){
  const token=await auth.currentUser.getIdToken(true),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),60000);
  try{
   response=await fetch(supabaseConfig.url+'/functions/v1/student-photo-upload',{method:'POST',mode:'cors',cache:'no-store',headers:{'apikey':supabaseConfig.publishableKey,'Authorization':'Bearer '+token,'Content-Type':file.type,'x-file-name':file.name,'x-file-owner-uid':auth.currentUser.uid,'x-record-id':childMinderId,'x-photo-kind':'child_minder','x-school-id':profile.schoolId},body:file,signal:controller.signal});
   lastNetworkError=null;clearTimeout(timer);break;
  }catch(error){
   clearTimeout(timer);lastNetworkError=error;
   if(attempt===3)break;
   await new Promise(resolve=>setTimeout(resolve,700*attempt));
  }
 }
 if(lastNetworkError){
  if(lastNetworkError.name==='AbortError')throw new Error('Photo upload timed out after three attempts. Your child minder account and child assignments are saved. Open Edit / Assign and retry the photo when the connection is stable.');
  throw new Error('Could not reach the photo upload service after three attempts ('+(lastNetworkError.message||lastNetworkError)+'). Your child minder account and child assignments are saved. Open Edit / Assign and retry the photo when the connection is stable.');
 }
 const result=await response.json().catch(()=>({}));
 if(!response.ok||!result.photoURL)throw new Error(result.error||'Child minder photo upload failed (HTTP '+response.status+'). Your account and child assignments are saved; retry the photo from Edit / Assign.');
 return result;
}
function childMinderPhotoUrl(person){if(person.photoURL)return person.photoURL;if(!person.photoPath||!supabaseConfig.url)return '';return supabaseConfig.url+'/storage/v1/object/public/driver-photos/'+person.photoPath}
function validateChildMinderPhotoInput(inputId,msgId){const file=$(inputId).files?.[0];if(!file)return true;if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024){status(msgId,'Use a JPG, PNG or WEBP photo up to 5 MB.');$(inputId).value='';return false}return true}
async function toggleChildMinderStatus(person){
 if(!profile||person.schoolId!==profile.schoolId){status('childMinderMsg','You can only manage child minders registered to your own school.');return}
 const nextActive=person.active===false;
 const action=nextActive?'reactivate':'suspend';
 if(!confirm('Are you sure you want to '+action+' '+(person.name||person.email)+'?'))return;
 status('childMinderMsg',(nextActive?'Reactivating ':'Suspending ')+(person.name||'child minder')+'…');
 try{await updateDoc(doc(db,'users',person.id),{active:nextActive,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});status('childMinderMsg','Child minder account '+(nextActive?'reactivated':'suspended')+'.');await refresh()}
 catch(err){status('childMinderMsg','Could not '+action+' child minder: '+(err.message||err))}
}
let editingChildMinder=null;
function openChildMinderEditor(person){
 if(!profile||person.schoolId!==profile.schoolId){status('childMinderEditMsg','You can only edit child minders registered to your own school.');return}
 editingChildMinder=person;
 $('childMinderEditIdentity').textContent='Editing '+(person.name||person.email||person.id)+' · Login: '+(person.email||'');
 $('editChildMinderName').value=person.name||'';
 $('editChildMinderPhone').value=person.phone||'';
 $('editChildMinderEmergencyContact').value=person.emergencyContact||'';
 $('editChildMinderPhoto').value='';const photoPreview=$('editChildMinderPhotoPreview'),existingPhoto=childMinderPhotoUrl(person);if(existingPhoto){photoPreview.src=existingPhoto;photoPreview.hidden=false}else{photoPreview.removeAttribute('src');photoPreview.hidden=true}
 $('editChildMinderActive').checked=person.active!==false;
 const select=$('editChildMinderStudents');select.replaceChildren();
 students.forEach(st=>{const o=document.createElement('option');o.value=st.id;o.textContent=(st.name||st.fullName||st.id)+' · '+(st.className||'Class not set');o.selected=(person.studentIds||[]).includes(st.id);select.append(o)});
 status('childMinderEditMsg','');$('childMinderEditPanel').hidden=false;$('childMinderEditPanel').scrollIntoView({behavior:'smooth',block:'start'});
}
$('childMinderPhoto').onchange=()=>{const input=$('childMinderPhoto'),preview=$('childMinderPhotoPreview'),file=input.files?.[0];if(!file){preview.hidden=true;preview.removeAttribute('src');return}if(!validateChildMinderPhotoInput('childMinderPhoto','childMinderMsg')){preview.hidden=true;return}preview.src=URL.createObjectURL(file);preview.hidden=false};
$('editChildMinderPhoto').onchange=()=>{const input=$('editChildMinderPhoto'),preview=$('editChildMinderPhotoPreview'),file=input.files?.[0];if(!file){preview.hidden=true;preview.removeAttribute('src');return}if(!validateChildMinderPhotoInput('editChildMinderPhoto','childMinderEditMsg')){preview.hidden=true;return}preview.src=URL.createObjectURL(file);preview.hidden=false};
$('cancelChildMinderEdit').onclick=()=>{$('childMinderEditForm').reset();$('childMinderEditPanel').hidden=true;editingChildMinder=null;status('childMinderEditMsg','')};
$('childMinderForm').onsubmit=async e=>{
 e.preventDefault();const form=$('childMinderForm'),button=form.querySelector('button[type="submit"]');let created=null,profileSaved=false;
 const email=$('childMinderEmail').value.trim().toLowerCase(),name=$('childMinderName').value.trim(),selected=[...$('childMinderStudents').selectedOptions].map(o=>o.value),photoFile=$('childMinderPhoto').files?.[0];if(photoFile&&!validateChildMinderPhotoInput('childMinderPhoto','childMinderMsg'))return;
 if(selected.some(id=>!students.some(st=>st.id===id))){status('childMinderMsg','One selected child does not belong to this school.');return}const conflict=selected.map(id=>students.find(st=>st.id===id)).find(st=>st?.childMinderUid);if(conflict){status('childMinderMsg',(conflict.name||'This child')+' is already assigned to a child minder. Remove that assignment first.');return}
 button.disabled=true;status('childMinderMsg','Creating child minder login…');
 try{
  const cred=await createUserWithEmailAndPassword(secondaryAuth,email,$('childMinderPassword').value);created=cred.user;
  const data={uid:created.uid,name,email,phone:$('childMinderPhone').value.trim(),emergencyContact:$('childMinderEmergencyContact').value.trim(),role:'child_minder',schoolId:profile.schoolId,schoolName:profile.schoolName||'',studentIds:selected,active:true,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid};
  await setDoc(doc(db,'users',created.uid),data);
  for(const studentId of selected){await updateDoc(doc(db,'Students',studentId),{childMinderUid:created.uid,childMinderName:name,childMinderEmail:email})}
  profileSaved=true;
  await signOut(secondaryAuth);
  if(photoFile){status('childMinderMsg','Account and child assignments saved. Uploading profile photo (automatic retry enabled)…');const uploaded=await uploadChildMinderPhoto(created.uid,photoFile);await updateDoc(doc(db,'users',created.uid),{photoURL:uploaded.photoURL,photoPath:uploaded.photoPath,photoOwnerUid:uploaded.ownerUid||auth.currentUser.uid,photoUploadedAt:serverTimestamp()})}
  form.reset();status('childMinderMsg','Child minder account created'+(photoFile?' with profile photo':'')+' and assigned to '+selected.length+' child(ren). Share the login details securely.');await refresh();
 }catch(err){
  if(profileSaved){status('childMinderMsg','Child minder account and '+selected.length+' child assignment(s) were saved. '+(photoFile?'The profile photo could not be uploaded: ':'')+(err.message||err)+' Open the Child minders list and use Edit / Assign to retry the photo.');try{await refresh()}catch(refreshError){console.warn('Could not refresh child minder list:',refreshError)}}
  else status('childMinderMsg','Child minder creation failed: '+(err.message||err)+(created?' The authentication login may exist; check the school account list before retrying.':''));
 }
 finally{button.disabled=false}
};
$('childMinderEditForm').onsubmit=async e=>{
 e.preventDefault();const button=$('childMinderEditForm').querySelector('button[type="submit"]'),person=editingChildMinder;
 if(!person||person.schoolId!==profile?.schoolId){status('childMinderEditMsg','Child minder school ownership could not be verified. Refresh and try again.');return}
 const selected=[...$('editChildMinderStudents').selectedOptions].map(o=>o.value),photoFile=$('editChildMinderPhoto').files?.[0];if(photoFile&&!validateChildMinderPhotoInput('editChildMinderPhoto','childMinderEditMsg'))return;
 if(selected.some(id=>!students.some(st=>st.id===id))){status('childMinderEditMsg','A selected child does not belong to this school.');return}const conflict=selected.map(id=>students.find(st=>st.id===id)).find(st=>st?.childMinderUid&&st.childMinderUid!==person.id);if(conflict){status('childMinderEditMsg',(conflict.name||'This child')+' is already assigned to another child minder. Remove that assignment first.');return}
 button.disabled=true;status('childMinderEditMsg','Saving child minder details and assignments…');
 try{
  const previous=person.studentIds||[],name=$('editChildMinderName').value.trim();
  await updateDoc(doc(db,'users',person.id),{name,phone:$('editChildMinderPhone').value.trim(),emergencyContact:$('editChildMinderEmergencyContact').value.trim(),studentIds:selected,active:$('editChildMinderActive').checked,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});
  if(photoFile){status('childMinderEditMsg','Details saved. Uploading new profile photo…');const uploaded=await uploadChildMinderPhoto(person.id,photoFile);await updateDoc(doc(db,'users',person.id),{photoURL:uploaded.photoURL,photoPath:uploaded.photoPath,photoOwnerUid:uploaded.ownerUid||auth.currentUser.uid,photoUploadedAt:serverTimestamp()})}
  for(const id of selected){const st=students.find(x=>x.id===id);if(st?.childMinderUid&&st.childMinderUid!==person.id)throw new Error((st.name||'This child')+' is already assigned to another child minder. Remove that assignment first.');await updateDoc(doc(db,'Students',id),{childMinderUid:person.id,childMinderName:name,childMinderEmail:person.email||''})}
  for(const id of previous.filter(id=>!selected.includes(id))){const st=students.find(x=>x.id===id);if(st?.childMinderUid===person.id)await updateDoc(doc(db,'Students',id),{childMinderUid:'',childMinderName:'',childMinderEmail:''})}
  status('childMinderEditMsg','Child minder details saved'+(photoFile?' with new profile photo':'')+'. '+selected.length+' child(ren) assigned.');$('childMinderEditPanel').hidden=true;editingChildMinder=null;await refresh();
 }catch(err){status('childMinderEditMsg','Could not save child minder changes: '+(err.message||err))}
 finally{button.disabled=false}
};
let emergencyAudioContext=null,emergencyAlarmTimer=null,emergencyAlarmEnabled=false,emergencyAlarmSilenced=false,emergencyRetryTimer=null;
function stopEmergencyAlarm(){if(emergencyAlarmTimer){clearInterval(emergencyAlarmTimer);emergencyAlarmTimer=null}}
function playEmergencyTone(){
 if(!emergencyAudioContext||emergencyAudioContext.state!=='running')return false;
 const now=emergencyAudioContext.currentTime;
 [880,660,880,990].forEach((frequency,index)=>{const oscillator=emergencyAudioContext.createOscillator(),gain=emergencyAudioContext.createGain(),start=now+index*.2;oscillator.type='square';oscillator.frequency.setValueAtTime(frequency,start);gain.gain.setValueAtTime(.0001,start);gain.gain.exponentialRampToValueAtTime(.18,start+.025);gain.gain.setValueAtTime(.18,start+.13);gain.gain.exponentialRampToValueAtTime(.0001,start+.19);oscillator.connect(gain);gain.connect(emergencyAudioContext.destination);oscillator.start(start);oscillator.stop(start+.2);oscillator.onended=()=>{try{oscillator.disconnect();gain.disconnect()}catch(e){}}});
 return true;
}
function startEmergencyAlarm(){
 if(!emergencyAlarmEnabled||emergencyAlarmSilenced||!schoolEmergencies.some(a=>a.status!=='acknowledged'))return;
 stopEmergencyAlarm();if(emergencyAudioContext?.state==='running')playEmergencyTone();
 emergencyAlarmTimer=setInterval(()=>{if(!schoolEmergencies.some(a=>a.status!=='acknowledged')){stopEmergencyAlarm();return}if(emergencyAudioContext?.state==='running')playEmergencyTone()},1400);
}
function renderEmergencyAlerts(){
 const box=$('emergencyAlerts');box.replaceChildren();
 if(!schoolEmergencies.length){const p=document.createElement('p');p.className='muted';p.textContent='No emergency alerts received.';box.append(p);return}
 for(const alert of schoolEmergencies){
  const open=alert.status!=='acknowledged',card=document.createElement('div');card.style.cssText='border:1px solid '+(open?'#b42318':'#cbd5df')+';border-left:6px solid '+(open?'#b42318':'#718096')+';border-radius:10px;padding:14px;margin:10px 0;background:'+(open?'#fff5f4':'#f7f9fb');
  const heading=document.createElement('strong');heading.textContent=(open?'OPEN EMERGENCY · ':'ACKNOWLEDGED · ')+(alert.type||'Emergency');
  const detail=document.createElement('p');detail.textContent=alert.details||'No additional details supplied.';
  const meta=document.createElement('p');meta.className='muted';const when=alert.createdAt?.toDate?.()?.toLocaleString?.()||'Just received';meta.textContent='Driver: '+(alert.driverName||'Driver')+' · Phone: '+(alert.driverPhone||'Not provided')+' · Vehicle: '+(alert.vehicle||alert.driverVehicle||'Not provided')+' · '+when;card.append(heading,detail,meta);
  if(Number.isFinite(Number(alert.latitude))&&Number.isFinite(Number(alert.longitude))){const map=document.createElement('a');map.href=alert.locationUrl||('https://www.google.com/maps?q='+encodeURIComponent(alert.latitude+','+alert.longitude));map.target='_blank';map.rel='noopener';map.textContent='📍 Open driver emergency GPS location';map.style.display='inline-block';map.style.margin='4px 0 10px';card.append(map);const gpsMeta=document.createElement('p');gpsMeta.className='muted';const captured=alert.locationCapturedAt?new Date(alert.locationCapturedAt).toLocaleString():'Time not supplied';const accuracy=Number.isFinite(Number(alert.accuracy))?' · GPS accuracy: '+Math.round(Number(alert.accuracy))+' metres':'';gpsMeta.textContent='GPS captured: '+captured+accuracy;card.append(gpsMeta)}else{const noGps=document.createElement('p');noGps.className='muted';noGps.textContent='GPS location was unavailable when this emergency alert was sent.';card.append(noGps)}
  if(open){const button=document.createElement('button');button.type='button';button.textContent='Acknowledge alert';button.style.cssText='display:block;width:auto;background:#18794e;margin-top:8px';button.onclick=async()=>{button.disabled=true;try{await updateDoc(doc(db,'emergency_alerts',alert.id),{status:'acknowledged',acknowledged:true,acknowledgedAt:serverTimestamp(),acknowledgedBy:auth.currentUser.uid,acknowledgedByName:profile.name||profile.schoolName||'School management'});status('emergencyStatus','Emergency alert acknowledged.')}catch(e){button.disabled=false;status('emergencyStatus','Could not acknowledge alert: '+e.message)}};card.append(button)}
  else{const ack=document.createElement('p');ack.className='muted';ack.textContent='Acknowledged by '+(alert.acknowledgedByName||'school management');card.append(ack)}
  const remove=document.createElement('button');remove.type='button';remove.textContent='Delete emergency alert';remove.style.cssText='display:block;width:auto;background:#a52828;margin-top:10px';
  remove.onclick=async()=>{if(!confirm('Permanently delete this emergency alert? This cannot be undone.'))return;remove.disabled=true;remove.textContent='Deleting…';try{await deleteDoc(doc(db,'emergency_alerts',alert.id));status('emergencyStatus','Emergency alert deleted.')}catch(err){remove.disabled=false;remove.textContent='Delete emergency alert';status('emergencyStatus','Could not delete emergency alert: '+err.message)}};
  card.append(remove);
  box.append(card);
 }
 if(!schoolEmergencies.some(a=>a.status!=='acknowledged')){stopEmergencyAlarm();emergencyAlarmSilenced=false}else startEmergencyAlarm();
}
function startEmergencyListener(){
 if(emergencyUnsubscribe){emergencyUnsubscribe();emergencyUnsubscribe=null}if(emergencyRetryTimer){clearTimeout(emergencyRetryTimer);emergencyRetryTimer=null}
 emergencyInitialSnapshot=true;status('emergencyStatus','Connecting to your school emergency-alert feed…');
 const q=query(collection(db,'emergency_alerts'),where('schoolId','==',profile.schoolId));
 emergencyUnsubscribe=onSnapshot(q,snapshot=>{
  let newEmergency=false;snapshot.docChanges().forEach(change=>{if(change.type==='added'&&!emergencyInitialSnapshot){newEmergency=true;const a=change.doc.data();if('Notification'in window&&Notification.permission==='granted'){try{new Notification('🚨 Driver emergency: '+(a.type||'Emergency'),{body:(a.driverName||'Driver')+' · '+(a.driverPhone||'No phone number')+' · '+(a.vehicle||a.driverVehicle||'No vehicle details'),tag:'driver-emergency-'+change.doc.id,requireInteraction:true})}catch(e){console.warn('Browser notification unavailable:',e)}}}});
  schoolEmergencies=snapshot.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));emergencyInitialSnapshot=false;
  if(newEmergency)emergencyAlarmSilenced=false;renderEmergencyAlerts();
  const open=schoolEmergencies.filter(a=>a.status!=='acknowledged').length;status('emergencyStatus',open?open+' unacknowledged emergency alert(s). '+(emergencyAlarmEnabled?'Loud alarm is enabled.':'Tap Enable loud alarm to activate sound.'):'Connected. No unacknowledged emergency alerts.');
 },error=>{emergencyUnsubscribe=null;status('emergencyStatus','Emergency feed connection failed: '+error.message+'. Retrying automatically…');if(profile&&auth.currentUser)emergencyRetryTimer=setTimeout(startEmergencyListener,10000)});
}
async function enableEmergencySound(){
 const AudioContextClass=window.AudioContext||window.webkitAudioContext;if(!AudioContextClass)throw new Error('This browser does not support alarm audio. Open School Management in Chrome.');
 if(!emergencyAudioContext)emergencyAudioContext=new AudioContextClass();if(emergencyAudioContext.state!=='running')await emergencyAudioContext.resume();
 if(emergencyAudioContext.state!=='running')throw new Error('The browser has not allowed audio. Check phone sound settings and tap Enable again.');
 emergencyAlarmEnabled=true;emergencyAlarmSilenced=false;playEmergencyTone();
}
$('enableEmergencyNotifications').onclick=async()=>{const button=$('enableEmergencyNotifications');button.disabled=true;try{await enableEmergencySound();let permission='unsupported';if('Notification'in window){permission=Notification.permission;if(permission==='default')permission=await Notification.requestPermission()}startEmergencyAlarm();status('emergencyStatus','Alarm sound enabled and tested. Browser notifications: '+permission+'. Keep School Management open and phone media volume up.')}catch(e){status('emergencyStatus','Could not enable emergency alarm: '+e.message)}finally{button.disabled=false}};
const testAlarmButton=$('testEmergencyAlarm');if(testAlarmButton)testAlarmButton.onclick=async()=>{testAlarmButton.disabled=true;try{await enableEmergencySound();status('emergencyStatus','Alarm test successful. You should hear the emergency siren.')}catch(e){status('emergencyStatus','Alarm test failed: '+e.message)}finally{testAlarmButton.disabled=false}};
$('silenceEmergencyAlarm').onclick=()=>{emergencyAlarmSilenced=true;stopEmergencyAlarm();status('emergencyStatus','Alarm silenced on this device. New emergency alerts will sound again; acknowledge open alerts to clear them.')};
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&emergencyAlarmEnabled&&schoolEmergencies.some(a=>a.status!=='acknowledged')){if(emergencyAudioContext?.state==='suspended')emergencyAudioContext.resume().then(startEmergencyAlarm).catch(()=>{});else startEmergencyAlarm()}});



let schoolActivity=[],schoolGps=[],schoolAttendance=[],schoolPickups=[];
let schoolMap=null,schoolMarkers=null,schoolRoute=null;
function movementDate(v){if(!v)return null;const d=v.toDate?v.toDate():new Date(v);return isNaN(d)?null:d}
function gpsDate(x){return movementDate(x.recordedAt||x.createdAt)}
function gpsSpeed(x){return Number.isFinite(Number(x.speedKmh))?Number(x.speedKmh).toFixed(1)+' km/h':Number.isFinite(Number(x.speed))?(Number(x.speed)*3.6).toFixed(1)+' km/h':'Unavailable'}
function movementAllowed(d){const driver=$('movementDriver').value,from=$('movementFrom').value,to=$('movementTo').value;const date=movementDate(d.createdAt);if(driver&&d.driverUid!==driver)return false;if(from&&date&&date<new Date(from+'T00:00:00'))return false;if(to&&date&&date>new Date(to+'T23:59:59'))return false;return true}
function csvCell(v){return '"'+String(v??'').replace(/"/g,'""')+'"'}
function downloadRows(filename,rows){if(!rows.length){status('movementStatus','There are no records matching the selected filters.');return}const keys=[...new Set(rows.flatMap(x=>Object.keys(x)))];const csv=[keys.map(csvCell).join(','),...rows.map(r=>keys.map(k=>{let v=r[k];if(v&&typeof v.toDate==='function')v=v.toDate().toISOString();return csvCell(v)}).join(','))].join('\\r\\n');const blob=new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;a.click();URL.revokeObjectURL(url)}
function ensureSchoolMap(){if(schoolMap)return;if(!window.L){$('movementStatus').textContent='Map library could not load. GPS activity can still be downloaded.';return}schoolMap=L.map('schoolDriverMap').setView([-1.2864,36.8172],10);L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(schoolMap);schoolMarkers=L.layerGroup().addTo(schoolMap)}
function renderSchoolMovement(){const points=schoolGps.filter(movementAllowed).filter(x=>Number.isFinite(Number(x.latitude))&&Number.isFinite(Number(x.longitude)));const activities=[...schoolActivity,...schoolAttendance,...schoolPickups].filter(movementAllowed).sort((a,b)=>(gpsDate(b)?.getTime()||0)-(gpsDate(a)?.getTime()||0));const body=$('schoolActivityRows');body.innerHTML='';activities.slice(0,200).forEach(x=>{const tr=document.createElement('tr');const vals=[gpsDate(x)?.toLocaleString()||'',x.type||x.action||x.status||x.recordType||'',x.driverName||x.driverEmail||x.driverUid||'',x.studentName||'',x.vehicle||x.driverVehicle||'',x.type==='vehicle-location'?gpsSpeed(x):'—',Number.isFinite(Number(x.latitude))?Number(x.latitude).toFixed(5)+', '+Number(x.longitude).toFixed(5):'',x.type==='transport-distance-summary'?Number(x.distanceKm||0).toFixed(2)+' km':'—',x.type==='transport-distance-summary'?'KSh '+Number(x.amountKsh||0).toLocaleString():'—'];vals.forEach(v=>{const td=document.createElement('td');td.textContent=v||'—';tr.append(td)});body.append(tr)});ensureSchoolMap();if(schoolMarkers){schoolMarkers.clearLayers();if(schoolRoute)schoolMap.removeLayer(schoolRoute);const sessions=new Map();points.slice().sort((a,b)=>(gpsDate(a)?.getTime()||0)-(gpsDate(b)?.getTime()||0)).forEach(p=>{const key=p.trackingSessionId||('driver-'+(p.driverUid||p.driverEmail||'unknown'));if(!sessions.has(key))sessions.set(key,[]);sessions.get(key).push(p)});const bounds=[];sessions.forEach(group=>{const latlngs=group.map(p=>[Number(p.latitude),Number(p.longitude)]);bounds.push(...latlngs);if(latlngs.length>1)L.polyline(latlngs,{color:'#0066ff',weight:7,opacity:1,lineCap:'round',lineJoin:'round'}).addTo(schoolMarkers);group.forEach((p,i)=>{const date=gpsDate(p),isStart=i===0,isEnd=i===group.length-1;const popup=(isStart?'Journey start<br>':isEnd?'Journey end<br>':'')+(p.driverName||p.driverEmail||'Driver')+' · '+(p.studentName||'')+'<br>Speed: '+gpsSpeed(p)+'<br>Time: '+(date?date.toLocaleString():'Unavailable');L.circleMarker(latlngs[i],{radius:isStart||isEnd?8:4,color:'#0052cc',weight:2,fillColor:'#0066ff',fillOpacity:1}).bindPopup(popup).addTo(schoolMarkers)})});if(bounds.length)schoolMap.fitBounds(bounds,{padding:[20,20],maxZoom:16})} $('movementStatus').textContent=points.length+' GPS points · '+activities.length+' activity records. Blue lines show each recorded trip; tap points to see speed and time.'}
async function loadSchoolMovement(){if(!profile?.schoolId)return;status('movementStatus','Loading school movement records…');try{const sid=profile.schoolId;const [m,a,p]=await Promise.all([getDocs(query(collection(db,'movement_history'),where('schoolId','==',sid),limit(500))),getDocs(query(collection(db,'attendance'),where('schoolId','==',sid),limit(500))),getDocs(query(collection(db,'pickup_records'),where('schoolId','==',sid),limit(500)))]);schoolActivity=m.docs.map(d=>({id:d.id,...d.data()}));schoolGps=schoolActivity.filter(x=>x.type==='vehicle-location'&&x.latitude!=null&&x.longitude!=null);schoolAttendance=a.docs.map(d=>({id:d.id,...d.data(),recordType:'attendance'}));schoolPickups=p.docs.map(d=>({id:d.id,...d.data(),recordType:'pickup'}));const sel=$('movementDriver'),prev=sel.value;sel.innerHTML='<option value="">All drivers</option>';const ids=new Map();[...schoolActivity,...schoolAttendance,...schoolPickups].forEach(x=>{if(x.driverUid)ids.set(x.driverUid,x.driverName||x.driverEmail||x.driverUid)});ids.forEach((name,id)=>{const o=document.createElement('option');o.value=id;o.textContent=name;sel.append(o)});sel.value=prev;renderSchoolMovement()}catch(e){status('movementStatus','Could not load movement records: '+e.message+' Check Firestore school access rules and required indexes.')}}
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
