require("dotenv").config();
const express=require("express"), helmet=require("helmet"), rateLimit=require("express-rate-limit");
const {Pool}=require("pg"), path=require("path");
const app=express(), pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?.includes("localhost")?false:{rejectUnauthorized:false}});
app.set("trust proxy",1); app.use(helmet({contentSecurityPolicy:false})); app.use(express.json({limit:"20kb"}));
app.use("/api",rateLimit({windowMs:900000,limit:30}));
const clean=x=>String(x||"").trim().slice(0,160);
async function init(){await pool.query(`CREATE TABLE IF NOT EXISTS registrations(id BIGSERIAL PRIMARY KEY,full_name TEXT NOT NULL,city_state TEXT NOT NULL,nationality TEXT NOT NULL,nickname TEXT NOT NULL,txid TEXT,status TEXT NOT NULL DEFAULT 'pending',created_at TIMESTAMPTZ DEFAULT NOW())`)}
app.get("/api/rate",async(_,res)=>{try{let r=await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=jpy");if(!r.ok)throw 0;let d=await r.json(),rate=Number(d.bitcoin.jpy);res.json({btc:(5000/rate).toFixed(8),jpyPerBtc:rate,updatedAt:new Date().toISOString()})}catch{res.status(503).json({error:"Live BTC/JPY rate unavailable. Try again later."})}});
app.post("/api/register",async(req,res)=>{let v=["fullName","cityState","nationality","nickname"].map(k=>clean(req.body[k]));if(v.some(x=>!x))return res.status(400).json({error:"Complete all fields."});try{let r=await pool.query("INSERT INTO registrations(full_name,city_state,nationality,nickname) VALUES($1,$2,$3,$4) RETURNING id",v);res.json({id:r.rows[0].id})}catch{res.status(500).json({error:"Could not save registration."})}});
app.post("/api/tx",async(req,res)=>{let id=Number(req.body.id),tx=clean(req.body.txid);if(!Number.isSafeInteger(id)||id<1||!/^[a-f0-9]{64}$/i.test(tx))return res.status(400).json({error:"Enter a valid 64-character transaction ID."});let r=await pool.query("UPDATE registrations SET txid=$1 WHERE id=$2 AND status='pending' RETURNING id",[tx,id]);if(!r.rowCount)return res.status(404).json({error:"Registration not found."});res.json({message:"Submitted for manual management verification. Membership is not active yet."})});
function admin(req,res,next){if(req.headers.authorization!=="Bearer "+process.env.ADMIN_PASSWORD||!process.env.ADMIN_PASSWORD)return res.status(401).json({error:"Unauthorized"});next()}
app.get("/api/admin",admin,async(_,res)=>{let r=await pool.query("SELECT * FROM registrations ORDER BY created_at DESC LIMIT 500");res.json(r.rows)});
app.post("/api/admin/review",admin,async(req,res)=>{let id=Number(req.body.id),s=req.body.status;if(!["approved","rejected"].includes(s))return res.status(400).json({error:"Invalid status"});let r=await pool.query("UPDATE registrations SET status=$1 WHERE id=$2 RETURNING id,status",[s,id]);res.json(r.rows[0]||{})});
app.use(express.static(path.join(__dirname,"public")));
init().then(()=>app.listen(process.env.PORT||3000)).catch(e=>{console.error(e);process.exit(1)});
