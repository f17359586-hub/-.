require('dotenv').config();const http=require('http'),{WebSocketServer}=require('ws'),jwt=require('jsonwebtoken'),app=require('./app'),{clients}=require('./util');
for(const k of['DATABASE_URL','JWT_ACCESS_SECRET','JWT_REFRESH_SECRET'])if(!process.env[k]){console.error('Missing env '+k);process.exit(1)}
const server=http.createServer(app);const wss=new WebSocketServer({server,path:'/ws'});
wss.on('connection',(ws,req)=>{try{jwt.verify(new URL(req.url,'http://x').searchParams.get('token'),process.env.JWT_ACCESS_SECRET);clients.add(ws);ws.on('close',()=>clients.delete(ws))}catch{ws.close(4401)}});
server.listen(process.env.PORT||3000,()=>console.log('MediCore API (demo system) on',process.env.PORT||3000));
