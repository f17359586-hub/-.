const r=require('express').Router(),bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken'),crypto=require('crypto'),{z}=require('zod');
const {pool,q}=require('../db'),{auth}=require('../middleware/auth'),{wrap,audit}=require('../util');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const access=u=>jwt.sign({sub:u.id,role:u.role},process.env.JWT_ACCESS_SECRET,{expiresIn:process.env.ACCESS_TTL||'15m'});
async function issue(u){const t=crypto.randomBytes(48).toString('hex');const d=+process.env.REFRESH_TTL_DAYS||30;
 await q("INSERT INTO refresh_tokens(user_id,token_hash,expires_at) VALUES($1,$2,now()+($3||' days')::interval)",[u.id,sha(t),String(d)]);return{accessToken:access(u),refreshToken:t}}
const ROLES=['patient','doctor','nurse','admin','reception','lab','pharmacy','emergency'];
const reg=z.object({email:z.string().email(),password:z.string().min(8),fullName:z.string().min(2),phone:z.string().optional(),role:z.enum(ROLES),
 medicalId:z.string().optional(),specialty:z.string().optional(),hospitalId:z.string().uuid().optional(),nationalId:z.string().optional()});
r.post('/register',wrap(async(req,res)=>{const b=reg.parse(req.body);
 if(b.role==='doctor'&&(!b.medicalId||!b.specialty))return res.status(400).json({error:'medicalId_and_specialty_required'});
 const c=await pool.connect();try{await c.query('BEGIN');
  const {rows:[u]}=await c.query('INSERT INTO users(email,password_hash,full_name,phone,role,verified,hospital_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,email,role,verified,full_name',
   [b.email.toLowerCase(),await bcrypt.hash(b.password,12),b.fullName,b.phone,b.role,b.role==='patient',b.hospitalId||null]);
  if(b.role==='patient')await c.query('INSERT INTO patients(user_id,national_id,full_name) VALUES($1,$2,$3)',[u.id,b.nationalId,b.fullName]);
  if(b.role==='doctor')await c.query('INSERT INTO doctors(user_id,medical_id,specialty,hospital_id) VALUES($1,$2,$3,$4)',[u.id,b.medicalId,b.specialty,b.hospitalId||null]);
  if(b.role==='nurse')await c.query('INSERT INTO nurses(user_id) VALUES($1)',[u.id]);
  await c.query('COMMIT');res.status(201).json({user:u,...await issue(u),note:u.verified?undefined:'professional account pending verification'})}
 catch(e){await c.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'email_exists'});throw e}finally{c.release()}}));
r.post('/login',wrap(async(req,res)=>{const {email,password}=z.object({email:z.string().email(),password:z.string()}).parse(req.body);
 const {rows:[u]}=await q('SELECT * FROM users WHERE email=$1',[email.toLowerCase()]);
 if(!u||!await bcrypt.compare(password,u.password_hash))return res.status(401).json({error:'invalid_credentials'});
 req.user=u;audit(req,'login',`user:${u.id}`);res.json({user:{id:u.id,email:u.email,role:u.role,verified:u.verified,fullName:u.full_name},...await issue(u)})}));
r.post('/refresh',wrap(async(req,res)=>{const {refreshToken}=z.object({refreshToken:z.string()}).parse(req.body);
 const {rows:[t]}=await q('SELECT * FROM refresh_tokens WHERE token_hash=$1 AND NOT revoked AND expires_at>now()',[sha(refreshToken)]);
 if(!t)return res.status(401).json({error:'invalid_refresh_token'});await q('UPDATE refresh_tokens SET revoked=true WHERE id=$1',[t.id]); // rotation
 const {rows:[u]}=await q('SELECT id,role FROM users WHERE id=$1',[t.user_id]);res.json(await issue(u))}));
r.post('/logout',wrap(async(req,res)=>{const {refreshToken}=req.body||{};if(refreshToken)await q('UPDATE refresh_tokens SET revoked=true WHERE token_hash=$1',[sha(refreshToken)]);res.status(204).end()}));
r.post('/forgot-password',wrap(async(req,res)=>{const {email}=z.object({email:z.string().email()}).parse(req.body);
 const {rows:[u]}=await q('SELECT id FROM users WHERE email=$1',[email.toLowerCase()]);
 if(u){const t=crypto.randomBytes(32).toString('hex');await q("INSERT INTO password_resets VALUES($1,$2,now()+interval '1 hour')",[sha(t),u.id]);
  // TODO: send e-mail/SMS with token via your provider. Logged only outside production.
  if(process.env.NODE_ENV!=='production')console.log('RESET TOKEN (dev only):',t)}
 res.json({message:'if the account exists, a reset message was sent'})}));
r.post('/reset-password',wrap(async(req,res)=>{const {token,password}=z.object({token:z.string(),password:z.string().min(8)}).parse(req.body);
 const {rows:[p]}=await q('SELECT * FROM password_resets WHERE token_hash=$1 AND NOT used AND expires_at>now()',[sha(token)]);
 if(!p)return res.status(400).json({error:'invalid_or_expired_token'});
 await q('UPDATE users SET password_hash=$1 WHERE id=$2',[await bcrypt.hash(password,12),p.user_id]);await q('UPDATE password_resets SET used=true WHERE token_hash=$1',[p.token_hash]);
 await q('UPDATE refresh_tokens SET revoked=true WHERE user_id=$1',[p.user_id]);res.json({ok:true})}));
r.get('/me',auth,wrap(async(req,res)=>{const {rows:[u]}=await q('SELECT id,email,full_name,phone,role,verified FROM users WHERE id=$1',[req.user.id]);res.json(u)}));
r.patch('/me',auth,wrap(async(req,res)=>{const b=z.object({fullName:z.string().min(2).optional(),phone:z.string().optional()}).parse(req.body);
 const {rows:[u]}=await q('UPDATE users SET full_name=COALESCE($1,full_name),phone=COALESCE($2,phone) WHERE id=$3 RETURNING id,email,full_name,phone,role,verified',[b.fullName,b.phone,req.user.id]);res.json(u)}));
r.post('/device-token',auth,wrap(async(req,res)=>{const {token}=z.object({token:z.string()}).parse(req.body);await q('INSERT INTO device_tokens VALUES($1,$2) ON CONFLICT(token) DO UPDATE SET user_id=$1',[req.user.id,token]);res.status(204).end()}));
module.exports=r;
