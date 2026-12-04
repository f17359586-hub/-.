const {q}=require('./db'); const clients=new Set();
const audit=(req,action,target)=>q('INSERT INTO audit_logs(user_id,action,target,ip,device) VALUES($1,$2,$3,$4,$5)',[req.user?.id||null,action,target||null,req.ip,req.get('user-agent')||null]).catch(console.error);
const notify=async(userId,title,body)=>{await q('INSERT INTO notifications(user_id,title,body) VALUES($1,$2,$3)',[userId,title,body]);
 // FCM hook: look up device_tokens for userId and send via Firebase Admin / FCM HTTP v1 here.
 broadcast({type:'notification',userId});};
const broadcast=m=>{const s=JSON.stringify(m);clients.forEach(c=>c.readyState===1&&c.send(s))};
const wrap=f=>(req,res,next)=>Promise.resolve(f(req,res,next)).catch(next);
// can this user read this patient's data?
async function canViewPatient(u,patientId){
 if(u.role==='patient'){const r=await q('SELECT 1 FROM patients WHERE id=$1 AND user_id=$2',[patientId,u.id]);return r.rowCount>0}
 if(['reception','emergency','nurse'].includes(u.role)&&u.verified!==false) return true;
 if(u.role==='doctor'&&u.verified){const r=await q(`SELECT 1 FROM appointments a JOIN doctors d ON d.id=a.doctor_id WHERE d.user_id=$1 AND a.patient_id=$2 AND a.status<>'cancelled' UNION SELECT 1 FROM prescriptions p JOIN doctors d ON d.id=p.doctor_id WHERE d.user_id=$1 AND p.patient_id=$2`,[u.id,patientId]);return r.rowCount>0}
 return false}
module.exports={audit,notify,broadcast,clients,wrap,canViewPatient};
