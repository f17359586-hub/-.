require('dotenv').config(); const fs=require('fs'),path=require('path'); const {pool}=require('../src/db');
(async()=>{const dir=[path.join(__dirname,'../../database/migrations'),'/database/migrations'].find(fs.existsSync);
await pool.query('CREATE TABLE IF NOT EXISTS _migrations(name text PRIMARY KEY)');
for(const f of fs.readdirSync(dir).sort()){const {rowCount}=await pool.query('SELECT 1 FROM _migrations WHERE name=$1',[f]); if(rowCount) continue;
const c=await pool.connect(); try{await c.query('BEGIN');await c.query(fs.readFileSync(path.join(dir,f),'utf8'));await c.query('INSERT INTO _migrations VALUES($1)',[f]);await c.query('COMMIT');console.log('applied',f)}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
await pool.end()})().catch(e=>{console.error(e);process.exit(1)});
