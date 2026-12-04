const r=require('express').Router(),{z}=require('zod'),{pool,q}=require('../db'),{auth,requireRole}=require('../middleware/auth'),{wrap,audit,notify,broadcast}=require('../util');
const sel=`SELECT a.id,a.status,a.checked_in,a.created_at,s.starts_at,s.ends_at,a.patient_id,pu.full_name patient_name,a.doctor_id,du.full_name doctor_name,h.name hospital,dp.name department
 FROM appointments a JOIN time_slots s ON s.id=a.slot_id JOIN patients p ON p.id=a.patient_id LEFT JOIN users pu ON pu.id=p.user_id JOIN doctors d ON d.id=a.doctor_id JOIN users du ON du.id=d.user_id LEFT JOIN hospitals h ON h.id=d.hospital_id LEFT JOIN departments dp ON dp.id=d.department_id`;
async function book(req,patientId,slotId){const c=await pool.connect();try{await c.query('BEGIN');
 const {rows:[s]}=await c.query('SELECT s.*,d.hospital_id,d.department_id,d.user_id duser FROM time_slots s JOIN doctors d ON d.id=s.doctor_id WHERE s.id=$1 FOR UPDATE OF s',[slotId]); // row lock serialises concurrent bookings
 if(!s){await c.query('ROLLBACK');return{code:404,error:'slot_not_found'}}
 if(new Date(s.starts_at)<=new Date()){await c.query('ROLLBACK');return{code:400,error:'slot_in_past'}}
 const {rows:[a]}=await c.query('INSERT INTO appointments(slot_id,patient_id,doctor_id,hospital_id,department_id,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[slotId,patientId,s.doctor_id,s.hospital_id,s.department_id,'confirmed']);
 await c.query('COMMIT');await notify(s.duser,'نوبت جدید','یک نوبت جدید ثبت شد.');broadcast({type:'appointments_changed'});audit(req,'appointment.create',`appointment:${a.id}`);return{code:201,id:a.id}}
 catch(e){await c.query('ROLLBACK');if(e.code==='23505')return{code:409,error:'slot_already_booked'};throw e}finally{c.release()}}
r.post('/',auth,requireRole('patient','reception'),wrap(async(req,res)=>{const b=z.object({slotId:z.string().uuid(),patientId:z.string().uuid().optional()}).parse(req.body);let pid=b.patientId;
 if(req.user.role==='patient'){const {rows:[p]}=await q('SELECT id FROM patients WHERE user_id=$1',[req.user.id]);pid=p.id}else if(!pid)return res.status(400).json({error:'patientId_required'});
 const o=await book(req,pid,b.slotId);o.error?res.status(o.code).json({error:o.error}):res.status(201).json({id:o.id,status:'confirmed'})}));
r.get('/my',auth,wrap(async(req,res)=>{let w,p=[req.user.id];
 if(req.user.role==='patient')w='p.user_id=$1';else if(req.user.role==='doctor')w='d.user_id=$1';else return res.status(403).json({error:'forbidden'});
 const {rows}=await q(`${sel} WHERE ${w} ORDER BY s.starts_at`,p);res.json(rows)}));
r.get('/',auth,requireRole('reception','admin'),wrap(async(req,res)=>{const {rows}=await q(`${sel} WHERE ($1::date IS NULL OR s.starts_at::date=$1::date) ORDER BY s.starts_at LIMIT 300`,[req.query.date||null]);res.json(rows)}));
async function ownerCheck(u,id){const {rows:[a]}=await q('SELECT a.*,p.user_id puser,d.user_id duser FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN doctors d ON d.id=a.doctor_id WHERE a.id=$1',[id]);
 if(!a)return null;if(u.role==='patient'&&a.puser!==u.id)return 'x';if(u.role==='doctor'&&a.duser!==u.id)return 'x';if(!['patient','doctor','reception','admin'].includes(u.role))return 'x';return a}
r.patch('/:id',auth,wrap(async(req,res)=>{const b=z.object({status:z.enum(['cancelled','completed','no_show','confirmed']).optional(),newSlotId:z.string().uuid().optional()}).parse(req.body);
 const a=await ownerCheck(req.user,req.params.id);if(!a)return res.status(404).json({error:'not_found'});if(a==='x')return res.status(403).json({error:'forbidden'});
 if(b.newSlotId){ // reschedule: book the new slot first, then cancel the old one
  const o=await book(req,a.patient_id,b.newSlotId);if(o.error)return res.status(o.code).json({error:o.error});
  await q("UPDATE appointments SET status='cancelled' WHERE id=$1",[a.id]);return res.json({id:o.id,status:'confirmed',rescheduledFrom:a.id})}
 if(['completed','no_show'].includes(b.status)&&!['doctor','reception'].includes(req.user.role))return res.status(403).json({error:'forbidden'});
 await q('UPDATE appointments SET status=$1 WHERE id=$2',[b.status,a.id]);audit(req,`appointment.${b.status}`,`appointment:${a.id}`);broadcast({type:'appointments_changed'});res.json({id:a.id,status:b.status})}));
r.delete('/:id',auth,wrap(async(req,res)=>{const a=await ownerCheck(req.user,req.params.id);if(!a)return res.status(404).json({error:'not_found'});if(a==='x')return res.status(403).json({error:'forbidden'});
 await q("UPDATE appointments SET status='cancelled' WHERE id=$1",[a.id]);audit(req,'appointment.cancel',`appointment:${a.id}`);broadcast({type:'appointments_changed'});res.status(204).end()}));
module.exports=r;
