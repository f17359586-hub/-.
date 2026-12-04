require('dotenv').config();const bcrypt=require('bcryptjs'),{pool,q}=require('../src/db'),{generateSlots}=require('../src/routes/doctors');
(async()=>{const pw=await bcrypt.hash('Demo@12345',12);
const {rows:[h]}=await q("INSERT INTO hospitals(name,city,address) VALUES('بیمارستان نمونه مدی‌کور (دمو)','تهران','آدرس فرضی') RETURNING id");
const dep={};for(const [n,c] of [['قلب و عروق','A'],['ICU','I'],['اورژانس','E'],['داخلی','D']]){dep[n]=(await q('INSERT INTO departments(hospital_id,name,code) VALUES($1,$2,$3) RETURNING id',[h.id,n,c])).rows[0].id}
const mk=async(email,name,role,verified=true)=>(await q('INSERT INTO users(email,password_hash,full_name,phone,role,verified,hospital_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[email,pw,name,'09120000000',role,verified,h.id])).rows[0].id;
const pu=await mk('patient@demo.test','بیمار نمونه','patient');await q('INSERT INTO patients(user_id,full_name,national_id) VALUES($1,$2,$3)',[pu,'بیمار نمونه','0000000000']);
const du=await mk('doctor@demo.test','دکتر احمدی (نمونه)','doctor');const {rows:[d]}=await q('INSERT INTO doctors(user_id,medical_id,specialty,hospital_id,department_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[du,'DEMO-1001','قلب و عروق',h.id,dep['قلب و عروق']]);
const nu=await mk('nurse@demo.test','پرستار نمونه','nurse');await q('INSERT INTO nurses(user_id,department_id,shift) VALUES($1,$2,$3)',[nu,dep['ICU'],'صبح']);
for(const [e,n,r] of [['admin@demo.test','مدیر نمونه','admin'],['reception@demo.test','پذیرش نمونه','reception'],['lab@demo.test','آزمایشگاه نمونه','lab'],['pharmacy@demo.test','داروخانه نمونه','pharmacy'],['emergency@demo.test','اورژانس نمونه','emergency']])await mk(e,n,r);
await mk('unverified.doctor@demo.test','پزشک تأییدنشده','doctor',false).then(id=>q('INSERT INTO doctors(user_id,medical_id,specialty,hospital_id) VALUES($1,$2,$3,$4)',[id,'DEMO-9999','پوست',h.id]));
for(const l of ['01','02','03'])await q('INSERT INTO beds(department_id,label,status) VALUES($1,$2,$3)',[dep['ICU'],'Bed '+l,l==='03'?'maintenance':'available']);
for(const m of ['استامینوفن','آموکسی‌سیلین'])await q('INSERT INTO medications(name,stock) VALUES($1,100)',[m]);
for(const w of [0,1,2,3,4,5,6])await q('INSERT INTO availability(doctor_id,weekday,start_time,end_time,slot_minutes) VALUES($1,$2,$3,$4,30)',[d.id,w,'09:00','13:00']);
await generateSlots(d.id);console.log('Seeded. Demo password for all demo accounts: Demo@12345');await pool.end()})().catch(e=>{console.error(e);process.exit(1)});
