const r=require('express').Router(),{z}=require('zod'),{q}=require('../db'),{auth,requireRole}=require('../middleware/auth'),{wrap}=require('../util');
async function generateSlots(doctorId,days=14){const {rows:av}=await q('SELECT * FROM availability WHERE doctor_id=$1',[doctorId]);
 for(let i=0;i<days;i++){const d=new Date();d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()+i);
  for(const a of av.filter(x=>x.weekday===d.getUTCDay())){const [sh,sm]=a.start_time.split(':').map(Number),[eh,em]=a.end_time.split(':').map(Number);
   for(let m=sh*60+sm;m+a.slot_minutes<=eh*60+em;m+=a.slot_minutes){const s=new Date(d.getTime()+m*60000),e=new Date(s.getTime()+a.slot_minutes*60000);
    await q('INSERT INTO time_slots(doctor_id,starts_at,ends_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[doctorId,s,e])}}}}
r.get('/',auth,wrap(async(req,res)=>{const {q:s,specialty,hospitalId,departmentId,sort}=req.query;
 const {rows}=await q(`SELECT d.id,u.full_name,d.specialty,h.name hospital,dp.name department FROM doctors d JOIN users u ON u.id=d.user_id AND u.verified LEFT JOIN hospitals h ON h.id=d.hospital_id LEFT JOIN departments dp ON dp.id=d.department_id
  WHERE ($1::text IS NULL OR u.full_name ILIKE '%'||$1||'%' OR d.specialty ILIKE '%'||$1||'%') AND ($2::text IS NULL OR d.specialty ILIKE $2) AND ($3::uuid IS NULL OR d.hospital_id=$3) AND ($4::uuid IS NULL OR d.department_id=$4)
  ORDER BY ${sort==='specialty'?'d.specialty':'u.full_name'} LIMIT 100`,[s||null,specialty||null,hospitalId||null,departmentId||null]);res.json(rows)}));
r.get('/:id',auth,wrap(async(req,res)=>{const {rows:[d]}=await q('SELECT d.id,u.full_name,d.specialty,h.name hospital,dp.name department FROM doctors d JOIN users u ON u.id=d.user_id LEFT JOIN hospitals h ON h.id=d.hospital_id LEFT JOIN departments dp ON dp.id=d.department_id WHERE d.id=$1',[req.params.id]);d?res.json(d):res.status(404).json({error:'not_found'})}));
// only free slots are returned
r.get('/:id/availability',auth,wrap(async(req,res)=>{const date=req.query.date||null;
 const {rows}=await q(`SELECT s.id,s.starts_at,s.ends_at FROM time_slots s WHERE s.doctor_id=$1 AND s.starts_at>now() AND ($2::date IS NULL OR s.starts_at::date=$2::date)
  AND NOT EXISTS(SELECT 1 FROM appointments a WHERE a.slot_id=s.id AND a.status IN('pending','confirmed','completed')) ORDER BY s.starts_at LIMIT 200`,[req.params.id,date]);res.json(rows)}));
r.put('/me/availability',auth,requireRole('doctor'),wrap(async(req,res)=>{
 const b=z.object({rules:z.array(z.object({weekday:z.number().int().min(0).max(6),start:z.string().regex(/^\d\d:\d\d$/),end:z.string().regex(/^\d\d:\d\d$/),slotMinutes:z.number().int().min(10).max(120).default(30)}))}).parse(req.body);
 const {rows:[d]}=await q('SELECT id FROM doctors WHERE user_id=$1',[req.user.id]);await q('DELETE FROM availability WHERE doctor_id=$1',[d.id]);
 for(const x of b.rules)await q('INSERT INTO availability(doctor_id,weekday,start_time,end_time,slot_minutes) VALUES($1,$2,$3,$4,$5)',[d.id,x.weekday,x.start,x.end,x.slotMinutes]);
 await generateSlots(d.id);res.json({ok:true})}));
module.exports=r;module.exports.generateSlots=generateSlots;
