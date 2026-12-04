const r=require('express').Router(),{z}=require('zod'),{pool,q}=require('../db'),{auth,requireRole}=require('../middleware/auth'),{wrap,audit,notify,broadcast}=require('../util');
r.get('/hospitals',auth,wrap(async(req,res)=>res.json((await q('SELECT * FROM hospitals WHERE ($1::text IS NULL OR name ILIKE \'%\'||$1||\'%\') ORDER BY name',[req.query.q||null])).rows)));
r.get('/departments',auth,wrap(async(req,res)=>res.json((await q('SELECT * FROM departments WHERE ($1::uuid IS NULL OR hospital_id=$1) ORDER BY name',[req.query.hospitalId||null])).rows)));
r.post('/departments',auth,requireRole('admin'),wrap(async(req,res)=>{const b=z.object({hospitalId:z.string().uuid(),name:z.string().min(2),code:z.string().length(1).default('A')}).parse(req.body);
 res.status(201).json((await q('INSERT INTO departments(hospital_id,name,code) VALUES($1,$2,$3) RETURNING *',[b.hospitalId,b.name,b.code])).rows[0])}));
// ---- beds
r.get('/beds',auth,requireRole('admin','nurse','reception','emergency'),wrap(async(req,res)=>res.json((await q('SELECT b.*,d.name department FROM beds b JOIN departments d ON d.id=b.department_id WHERE ($1::uuid IS NULL OR b.department_id=$1) ORDER BY d.name,b.label',[req.query.departmentId||null])).rows)));
r.post('/beds',auth,requireRole('admin'),wrap(async(req,res)=>{const b=z.object({departmentId:z.string().uuid(),label:z.string()}).parse(req.body);res.status(201).json((await q('INSERT INTO beds(department_id,label) VALUES($1,$2) RETURNING *',[b.departmentId,b.label])).rows[0])}));
r.patch('/beds/:id',auth,requireRole('admin'),wrap(async(req,res)=>{const {status}=z.object({status:z.enum(['available','maintenance'])}).parse(req.body);
 const {rowCount}=await q("UPDATE beds SET status=$1 WHERE id=$2 AND status<>'occupied'",[status,req.params.id]);rowCount?res.json({status}):res.status(409).json({error:'bed_occupied_or_missing'})}));
// ---- admissions / transfer / discharge
r.post('/admissions',auth,requireRole('reception','admin','emergency'),wrap(async(req,res)=>{const b=z.object({patientId:z.string().uuid(),bedId:z.string().uuid(),emergency:z.boolean().default(false)}).parse(req.body);const c=await pool.connect();
 try{await c.query('BEGIN');const {rows:[bed]}=await c.query("UPDATE beds SET status='occupied' WHERE id=$1 AND status='available' RETURNING *",[b.bedId]);if(!bed){await c.query('ROLLBACK');return res.status(409).json({error:'bed_not_available'})}
  const {rows:[a]}=await c.query('INSERT INTO admissions(patient_id,bed_id,department_id,emergency) VALUES($1,$2,$3,$4) RETURNING *',[b.patientId,b.bedId,bed.department_id,b.emergency]);await c.query('COMMIT');
  const {rows:[occ]}=await q("SELECT count(*) FILTER(WHERE status='occupied')::float/NULLIF(count(*),0) r FROM beds WHERE department_id=$1",[bed.department_id]);
  if(occ.r>=0.9)for(const u of (await q("SELECT id FROM users WHERE role='admin'")).rows)await notify(u.id,'هشدار ظرفیت','اشغال تخت‌ها به ۹۰٪ رسیده است.');audit(req,'admission.create',`admission:${a.id}`);res.status(201).json(a)}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}));
r.post('/admissions/:id/transfer',auth,requireRole('admin','reception'),wrap(async(req,res)=>{const {bedId}=z.object({bedId:z.string().uuid()}).parse(req.body);const c=await pool.connect();
 try{await c.query('BEGIN');const {rows:[a]}=await c.query('SELECT * FROM admissions a WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM discharges WHERE admission_id=a.id) FOR UPDATE',[req.params.id]);if(!a){await c.query('ROLLBACK');return res.status(404).json({error:'not_found'})}
  const {rows:[nb]}=await c.query("UPDATE beds SET status='occupied' WHERE id=$1 AND status='available' RETURNING *",[bedId]);if(!nb){await c.query('ROLLBACK');return res.status(409).json({error:'bed_not_available'})}
  await c.query("UPDATE beds SET status='available' WHERE id=$1",[a.bed_id]);await c.query('UPDATE admissions SET bed_id=$1,department_id=$2 WHERE id=$3',[bedId,nb.department_id,a.id]);await c.query('COMMIT');audit(req,'admission.transfer',`admission:${a.id}`);res.json({ok:true})}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}));
r.post('/admissions/:id/discharge',auth,requireRole('reception','admin','doctor'),wrap(async(req,res)=>{const c=await pool.connect();
 try{await c.query('BEGIN');const {rows:[a]}=await c.query('SELECT * FROM admissions WHERE id=$1 FOR UPDATE',[req.params.id]);if(!a){await c.query('ROLLBACK');return res.status(404).json({error:'not_found'})}
  await c.query('INSERT INTO discharges(admission_id,discharged_by,summary) VALUES($1,$2,$3)',[a.id,req.user.id,req.body?.summary||null]);await c.query("UPDATE beds SET status='available' WHERE id=$1",[a.bed_id]);await c.query('COMMIT');audit(req,'discharge',`admission:${a.id}`);res.json({ok:true})}
 catch(e){await c.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'already_discharged'});throw e}finally{c.release()}}));
// ---- admin: staff verification + stats
r.get('/admin/staff',auth,requireRole('admin'),wrap(async(req,res)=>res.json((await q("SELECT id,full_name,email,role,verified FROM users WHERE role<>'patient' ORDER BY verified,full_name")).rows)));
r.patch('/admin/users/:id/verify',auth,requireRole('admin'),wrap(async(req,res)=>{const v=req.body?.verified!==false;await q('UPDATE users SET verified=$1 WHERE id=$2',[v,req.params.id]);audit(req,'user.verify',`user:${req.params.id}`);res.json({verified:v})}));
r.get('/admin/stats',auth,requireRole('admin'),wrap(async(req,res)=>{const s=async t=>(await q(t)).rows[0].n;
 res.json({totalPatients:+await s('SELECT count(*) n FROM patients'),bedsAvailable:+await s("SELECT count(*) n FROM beds WHERE status='available'"),bedsOccupied:+await s("SELECT count(*) n FROM beds WHERE status='occupied'"),
  emergencyPatients:+await s('SELECT count(*) n FROM admissions a WHERE emergency AND NOT EXISTS(SELECT 1 FROM discharges d WHERE d.admission_id=a.id)'),
  doctorsWorking:+await s("SELECT count(DISTINCT doctor_id) n FROM time_slots WHERE starts_at::date=current_date"),nursesOnShift:+await s('SELECT count(*) n FROM nurses n JOIN users u ON u.id=n.user_id WHERE u.verified'),
  todaysAppointments:+await s("SELECT count(*) n FROM appointments a JOIN time_slots s ON s.id=a.slot_id WHERE s.starts_at::date=current_date AND a.status<>'cancelled'"),
  labWorkload:+await s("SELECT count(*) n FROM laboratory_orders WHERE status<>'completed'"),pharmacyWorkload:+await s("SELECT count(*) n FROM prescriptions WHERE status<>'dispensed'")})}));
r.get('/admin/audit-logs',auth,requireRole('admin'),wrap(async(req,res)=>res.json((await q('SELECT a.*,u.full_name FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200')).rows)));
// ---- queue
r.get('/queues/:deptId',auth,wrap(async(req,res)=>{const {rows}=await q("SELECT id,ticket,status,patient_id FROM queue_entries WHERE department_id=$1 AND status IN('waiting','current') AND created_at::date=current_date ORDER BY created_at",[req.params.deptId]);
 let mine=null;if(req.user.role==='patient'){const {rows:[p]}=await q('SELECT id FROM patients WHERE user_id=$1',[req.user.id]);const w=rows.filter(x=>x.status==='waiting');const i=w.findIndex(x=>x.patient_id===p?.id);mine=i<0?null:{ticket:w[i].ticket,position:i+1}}
 res.json({current:rows.find(x=>x.status==='current')?.ticket||null,waiting:rows.filter(x=>x.status==='waiting').map(x=>x.ticket),mine})}));
r.post('/queues/check-in',auth,requireRole('reception'),wrap(async(req,res)=>{const {appointmentId}=z.object({appointmentId:z.string().uuid()}).parse(req.body);const c=await pool.connect();
 try{await c.query('BEGIN');const {rows:[a]}=await c.query("UPDATE appointments SET checked_in=true WHERE id=$1 AND status='confirmed' AND NOT checked_in RETURNING *",[appointmentId]);if(!a){await c.query('ROLLBACK');return res.status(409).json({error:'cannot_check_in'})}
  await c.query('LOCK TABLE queue_entries IN SHARE ROW EXCLUSIVE MODE');const {rows:[n]}=await c.query("SELECT count(*)+101 n FROM queue_entries WHERE department_id=$1 AND created_at::date=current_date",[a.department_id]);
  const {rows:[d]}=await c.query('SELECT code FROM departments WHERE id=$1',[a.department_id]);const ticket=`${d?.code||'A'}-${n.n}`;
  await c.query('INSERT INTO queue_entries(department_id,appointment_id,patient_id,ticket) VALUES($1,$2,$3,$4)',[a.department_id,a.id,a.patient_id,ticket]);await c.query('COMMIT');
  broadcast({type:'queue',departmentId:a.department_id});audit(req,'queue.check_in',`appointment:${a.id}`);res.status(201).json({ticket})}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}));
r.post('/queues/:deptId/advance',auth,requireRole('reception','doctor'),wrap(async(req,res)=>{const c=await pool.connect();
 try{await c.query('BEGIN');await c.query("UPDATE queue_entries SET status='done' WHERE department_id=$1 AND status='current' AND created_at::date=current_date",[req.params.deptId]);
  const {rows:[n]}=await c.query("UPDATE queue_entries SET status='current' WHERE id=(SELECT id FROM queue_entries WHERE department_id=$1 AND status='waiting' AND created_at::date=current_date ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING ticket,patient_id",[req.params.deptId]);await c.query('COMMIT');
  broadcast({type:'queue',departmentId:req.params.deptId});if(n?.patient_id){const pu=(await q('SELECT user_id FROM patients WHERE id=$1',[n.patient_id])).rows[0]?.user_id;if(pu)await notify(pu,'نوبت شما','نوبت شما رسیده است.')}
  res.json({current:n?.ticket||null})}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}));
// ---- notifications + search
r.get('/notifications',auth,wrap(async(req,res)=>res.json((await q('SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100',[req.user.id])).rows)));
r.patch('/notifications/:id/read',auth,wrap(async(req,res)=>{const {rowCount}=await q('UPDATE notifications SET read=true WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);rowCount?res.json({read:true}):res.status(404).json({error:'not_found'})}));
r.get('/search',auth,wrap(async(req,res)=>{const s=String(req.query.q||'').slice(0,60);if(s.length<2)return res.json({});const out={};
 out.doctors=(await q("SELECT d.id,u.full_name,d.specialty FROM doctors d JOIN users u ON u.id=d.user_id AND u.verified WHERE u.full_name ILIKE '%'||$1||'%' OR d.specialty ILIKE '%'||$1||'%' LIMIT 10",[s])).rows;
 out.hospitals=(await q("SELECT id,name FROM hospitals WHERE name ILIKE '%'||$1||'%' LIMIT 10",[s])).rows;out.departments=(await q("SELECT id,name FROM departments WHERE name ILIKE '%'||$1||'%' LIMIT 10",[s])).rows;
 if(['reception','doctor','nurse','admin'].includes(req.user.role))out.patients=(await q("SELECT p.id,COALESCE(u.full_name,p.full_name) full_name FROM patients p LEFT JOIN users u ON u.id=p.user_id WHERE COALESCE(u.full_name,p.full_name) ILIKE '%'||$1||'%' LIMIT 10",[s])).rows;
 if(req.user.role==='lab'||req.user.role==='doctor')out.labTests=(await q("SELECT id,test_name,status FROM laboratory_orders WHERE test_name ILIKE '%'||$1||'%' LIMIT 10",[s])).rows;
 res.json(out)}));
module.exports=r;
