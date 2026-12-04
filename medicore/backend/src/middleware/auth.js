const jwt=require('jsonwebtoken'); const {q}=require('../db');
const PRO=['doctor','nurse','lab','pharmacy','emergency','reception','admin'];
async function auth(req,res,next){try{const h=req.get('authorization')||'';if(!h.startsWith('Bearer '))return res.status(401).json({error:'unauthorized'});
 const p=jwt.verify(h.slice(7),process.env.JWT_ACCESS_SECRET);
 const {rows}=await q('SELECT id,role,verified,full_name,hospital_id FROM users WHERE id=$1',[p.sub]); if(!rows[0])return res.status(401).json({error:'unauthorized'});
 req.user=rows[0];next()}catch(e){res.status(401).json({error:'invalid_or_expired_token'})}}
// role check is enforced server-side; professional roles must also be verified
const requireRole=(...roles)=>(req,res,next)=>{if(!roles.includes(req.user.role))return res.status(403).json({error:'forbidden'});
 if(PRO.includes(req.user.role)&&!req.user.verified)return res.status(403).json({error:'account_not_verified'});next()};
module.exports={auth,requireRole,PRO};
