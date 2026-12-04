const r=require('express').Router(),{z}=require('zod'),{pool,q}=require('../db'),{auth,requireRole}=require('../middleware/auth'),{wrap,audit,notify,broadcast,canViewPatient}=require('../util');
const uid=z.string().uuid();
const myPatient=async u=>(await q('SELECT id FROM patients WHERE user_id=$1',[u.id])).rows[0]?.id;
const myDoctor=async u=>(await q('SELECT id FROM doctors WHERE user_id=$1',[u.id])).rows[0]?.id;
const patientUser=async pid=>(await q('SELECT user_id FROM patients WHERE id=$1',[pid])).rows[0]?.user_id;
// ---- patients / medical record
r.get('/patients',auth,requireRole('reception','doctor','nurse','admin','emergency'),wrap(async(req,res)=>{
 const {rows}=await q(`SELECT p.id,COALESCE(u.full_name,p.full_name) full_name,p.national_id FROM patients p LEFT JOIN users u ON u.id=p.user_id WHERE COALESCE(u.full_name,p.full_name) ILIKE '%'||$1||'%' OR p.national_id=$1 LIMIT 50`,[req.query.q||'']);
 const out=[];for(const p of rows)if(req.user.role==='admin'||req.user.role==='reception'||await canViewPatient(req.user,p.id))out.push(p);res.json(out)}));
r.post('/patients',auth,requireRole('reception'),wrap(async(req,res)=>{const b=z.object({fullName:z.string().min(2),nationalId:z.string().optional(),birthDate:z.string().optional()}).parse(req.body);
 const {rows:[p]}=await q('INSERT INTO patients(full_name,national_id,birth_date,created_by) VALUES($1,$2,$3,$4) RETURNING id',[b.fullName,b.nationalId,b.birthDate||null,req.user.id]);audit(req,'patient.register',`patient:${p.id}`);res.status(201).json(p)}));
r.get('/patients/:id',auth,wrap(async(req,res)=>{if(!await canViewPatient(req.user,req.params.id))return res.status(403).json({error:'forbidden'});
 const {rows:[p]}=await q('SELECT p.id,COALESCE(u.full_name,p.full_name) full_name,p.birth_date FROM patients p LEFT JOIN users u ON u.id=p.user_id WHERE p.id=$1',[req.params.id]);audit(req,'patient.view',`patient:${req.params.id}`);p?res.json(p):res.status(404).json({error:'not_found'})}));
r.get('/patients/:id/medical-record',auth,wrap(async(req,res)=>{if(!await canViewPatient(req.user,req.params.id))return res.status(403).json({error:'forbidden'});
 const {rows}=await q('SELECT id,kind,title,body,occurred_at FROM medical_records WHERE patient_id=$1 ORDER BY occurred_at DESC',[req.params.id]);audit(req,'medical_record.view',`patient:${req.params.id}`);res.json(rows)}));
r.post('/patients/:id/consultation',auth,requireRole('doctor'),wrap(async(req,res)=>{if(!await canViewPatient(req.user,req.params.id))return res.status(403).json({error:'forbidden'});
 const b=z.object({notes:z.string().min(1),diagnosis:z.string().optional()}).parse(req.body);const d=await myDoctor(req.user);
 await q('INSERT INTO medical_records(patient_id,kind,title,body,author_id) VALUES($1,$2,$3,$4,$5)',[req.params.id,'consultation','ویزیت پزشک',b.notes,req.user.id]);
 if(b.diagnosis){await q('INSERT INTO diagnoses(patient_id,doctor_id,description) VALUES($1,$2,$3)',[req.params.id,d,b.diagnosis]);await q('INSERT INTO medical_records(patient_id,kind,title,body,author_id) VALUES($1,$2,$3,$4,$5)',[req.params.id,'diagnosis','تشخیص',b.diagnosis,req.user.id])}
 audit(req,'consultation.create',`patient:${req.params.id}`);res.status(201).json({ok:true})}));
// ---- prescriptions (doctor creates; pharmacy can verify/dispense but never edit items)
r.post('/prescriptions',auth,requireRole('doctor'),wrap(async(req,res)=>{const b=z.object({patientId:uid,notes:z.string().optional(),items:z.array(z.object({medication:z.string().min(1),dosage:z.string(),instructions:z.string().optional()})).min(1)}).parse(req.body);
 if(!await canViewPatient(req.user,b.patientId))return res.status(403).json({error:'forbidden'});const d=await myDoctor(req.user);const c=await pool.connect();
 try{await c.query('BEGIN');const {rows:[p]}=await c.query('INSERT INTO prescriptions(patient_id,doctor_id,notes) VALUES($1,$2,$3) RETURNING id',[b.patientId,d,b.notes]);
  for(const i of b.items){const {rows:[m]}=await c.query('INSERT INTO medications(name) VALUES($1) ON CONFLICT(name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[i.medication]);await c.query('INSERT INTO prescription_items(prescription_id,medication_id,dosage,instructions) VALUES($1,$2,$3,$4)',[p.id,m.id,i.dosage,i.instructions])}
  await c.query('INSERT INTO medical_records(patient_id,kind,title,author_id) VALUES($1,$2,$3,$4)',[b.patientId,'prescription','نسخه جدید',req.user.id]);await c.query('COMMIT');
  const pu=await patientUser(b.patientId);if(pu)await notify(pu,'نسخه جدید','پزشک نسخه جدیدی برای شما ثبت کرد.');audit(req,'prescription.create',`prescription:${p.id}`);res.status(201).json(p)}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}));
r.get('/prescriptions',auth,requireRole('patient','doctor','pharmacy'),wrap(async(req,res)=>{let w='TRUE',p=[];
 if(req.user.role==='patient'){w='pt.user_id=$1';p=[req.user.id]}else if(req.user.role==='doctor'){w='dr.user_id=$1';p=[req.user.id]}
 else if(req.query.id){w='pr.id::text=$1';p=[req.query.id]}
 const {rows}=await q(`SELECT pr.id,pr.status,pr.notes,pr.created_at,COALESCE(pu.full_name,pt.full_name) patient_name,du.full_name doctor_name,
  (SELECT json_agg(json_build_object('medication',m.name,'dosage',i.dosage,'instructions',i.instructions)) FROM prescription_items i JOIN medications m ON m.id=i.medication_id WHERE i.prescription_id=pr.id) items
  FROM prescriptions pr JOIN patients pt ON pt.id=pr.patient_id LEFT JOIN users pu ON pu.id=pt.user_id JOIN doctors dr ON dr.id=pr.doctor_id JOIN users du ON du.id=dr.user_id WHERE ${w} ORDER BY pr.created_at DESC LIMIT 100`,p);
 if(req.user.role==='pharmacy')audit(req,'prescription.list');res.json(rows)}));
r.patch('/prescriptions/:id',auth,requireRole('pharmacy'),wrap(async(req,res)=>{const {status}=z.object({status:z.enum(['verified','dispensed'])}).parse(req.body);
 const col=status==='verified'?'verified_by':'dispensed_by';
 const {rowCount}=await q(`UPDATE prescriptions SET status=$1,${col}=$2 WHERE id=$3 AND (($1='verified' AND status='issued') OR ($1='dispensed' AND status='verified'))`,[status,req.user.id,req.params.id]);
 if(!rowCount)return res.status(409).json({error:'invalid_state_transition'});audit(req,`prescription.${status}`,`prescription:${req.params.id}`);res.json({id:req.params.id,status})}));
// ---- laboratory
r.post('/laboratory/orders',auth,requireRole('doctor'),wrap(async(req,res)=>{const b=z.object({patientId:uid,testName:z.string().min(2)}).parse(req.body);
 if(!await canViewPatient(req.user,b.patientId))return res.status(403).json({error:'forbidden'});const d=await myDoctor(req.user);
 const {rows:[o]}=await q('INSERT INTO laboratory_orders(patient_id,doctor_id,test_name) VALUES($1,$2,$3) RETURNING *',[b.patientId,d,b.testName]);
 await q('INSERT INTO medical_records(patient_id,kind,title,body,author_id) VALUES($1,$2,$3,$4,$5)',[b.patientId,'lab_order','درخواست آزمایش',b.testName,req.user.id]);audit(req,'lab.order',`order:${o.id}`);res.status(201).json(o)}));
r.get('/laboratory/orders',auth,requireRole('lab','doctor','patient'),wrap(async(req,res)=>{let w='TRUE',p=[];if(req.user.role==='patient'){w='pt.user_id=$1';p=[req.user.id]}else if(req.user.role==='doctor'){w='dr.user_id=$1';p=[req.user.id]}
 const {rows}=await q(`SELECT o.id,o.test_name,o.status,o.created_at,o.patient_id,
  CASE WHEN o.status='completed' THEN r.result_text END result_text,CASE WHEN o.status='completed' THEN r.report_url END report_url
  FROM laboratory_orders o JOIN patients pt ON pt.id=o.patient_id JOIN doctors dr ON dr.id=o.doctor_id LEFT JOIN laboratory_results r ON r.order_id=o.id WHERE ${w} ORDER BY o.created_at DESC LIMIT 100`,p);res.json(rows)}));
r.patch('/laboratory/orders/:id',auth,requireRole('lab'),wrap(async(req,res)=>{const {status}=z.object({status:z.enum(['accepted','processing'])}).parse(req.body);
 const {rowCount}=await q("UPDATE laboratory_orders SET status=$1 WHERE id=$2 AND status<>'completed'",[status,req.params.id]);rowCount?res.json({status}):res.status(409).json({error:'invalid_state'})}));
r.post('/laboratory/results',auth,requireRole('lab'),wrap(async(req,res)=>{const b=z.object({orderId:uid,resultText:z.string().min(1),reportUrl:z.string().url().optional()}).parse(req.body);const c=await pool.connect();
 try{await c.query('BEGIN');const {rows:[o]}=await c.query("UPDATE laboratory_orders SET status='completed' WHERE id=$1 AND status<>'completed' RETURNING *",[b.orderId]);if(!o){await c.query('ROLLBACK');return res.status(409).json({error:'order_not_found_or_completed'})}
  await c.query('INSERT INTO laboratory_results(order_id,result_text,report_url,entered_by) VALUES($1,$2,$3,$4)',[b.orderId,b.resultText,b.reportUrl,req.user.id]);
  await c.query('INSERT INTO medical_records(patient_id,kind,title,body,author_id) VALUES($1,$2,$3,$4,$5)',[o.patient_id,'lab_result','نتیجه آزمایش',o.test_name,req.user.id]);await c.query('COMMIT');
  const du=(await q('SELECT user_id FROM doctors WHERE id=$1',[o.doctor_id])).rows[0].user_id;await notify(du,'نتیجه آزمایش','نتیجه جدید آزمایش آماده است.');
  const pu=await patientUser(o.patient_id);if(pu)await notify(pu,'نتیجه آزمایش','نتیجه آزمایش شما آماده است.');audit(req,'lab.result',`order:${b.orderId}`);res.status(201).json({ok:true})}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}));
// ---- nursing
r.get('/nursing/tasks',auth,requireRole('nurse','admin'),wrap(async(req,res)=>{const {rows}=await q(`SELECT t.*,COALESCE(u.full_name,p.full_name) patient_name FROM nursing_tasks t LEFT JOIN patients p ON p.id=t.patient_id LEFT JOIN users u ON u.id=p.user_id WHERE ($1='admin' OR t.nurse_user_id=$2) ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'important' THEN 1 ELSE 2 END,t.created_at`,[req.user.role,req.user.id]);res.json(rows)}));
r.post('/nursing/tasks',auth,requireRole('doctor','admin','nurse'),wrap(async(req,res)=>{const b=z.object({patientId:uid,nurseUserId:uid,title:z.string().min(2),priority:z.enum(['urgent','important','routine']).default('routine')}).parse(req.body);
 const {rows:[t]}=await q('INSERT INTO nursing_tasks(patient_id,nurse_user_id,title,priority,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *',[b.patientId,b.nurseUserId,b.title,b.priority,req.user.id]);await notify(b.nurseUserId,'وظیفه جدید','یک وظیفه جدید به شما محول شد.');res.status(201).json(t)}));
r.patch('/nursing/tasks/:id',auth,requireRole('nurse'),wrap(async(req,res)=>{const {status}=z.object({status:z.enum(['pending','in_progress','completed'])}).parse(req.body);
 const {rowCount}=await q("UPDATE nursing_tasks SET status=$1,completed_at=CASE WHEN $1='completed' THEN now() END WHERE id=$2 AND nurse_user_id=$3",[status,req.params.id,req.user.id]);rowCount?res.json({status}):res.status(404).json({error:'not_found'})}));
r.post('/vitals',auth,requireRole('nurse','doctor','emergency'),wrap(async(req,res)=>{const b=z.object({patientId:uid,heartRate:z.number().int().optional(),systolic:z.number().int().optional(),diastolic:z.number().int().optional(),temperature:z.number().optional(),spo2:z.number().int().optional()}).parse(req.body);
 if(!await canViewPatient(req.user,b.patientId))return res.status(403).json({error:'forbidden'});
 await q('INSERT INTO vital_signs(patient_id,recorded_by,heart_rate,systolic,diastolic,temperature,spo2) VALUES($1,$2,$3,$4,$5,$6,$7)',[b.patientId,req.user.id,b.heartRate,b.systolic,b.diastolic,b.temperature,b.spo2]);res.status(201).json({ok:true})}));
r.get('/vitals/:patientId',auth,requireRole('nurse','doctor','emergency'),wrap(async(req,res)=>{if(!await canViewPatient(req.user,req.params.patientId))return res.status(403).json({error:'forbidden'});
 res.json((await q('SELECT * FROM vital_signs WHERE patient_id=$1 ORDER BY created_at DESC LIMIT 50',[req.params.patientId])).rows)}));
module.exports=r;
