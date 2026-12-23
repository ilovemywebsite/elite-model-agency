require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const nodemailer = require("nodemailer");
const { Pool } = require("pg");
const path = require("path");

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("localhost") ? false : { rejectUnauthorized: false }
});
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "20kb" }));
app.use("/api", rateLimit({ windowMs: 900000, limit: 30 }));

const clean = x => String(x || "").trim().slice(0, 160);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 2 },
  fileFilter: (_, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    cb(allowed.includes(file.mimetype) ? null : new Error("Only JPG, PNG, and WEBP images are accepted."), allowed.includes(file.mimetype));
  }
});

function mailer() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || "false") === "true",
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}
async function sendStatusEmail(to, status) {
  const transport = mailer();
  if (!transport || !to) return false;
  await transport.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject: status === "approved" ? "Elite Model Agency membership payment reviewed" : "Elite Model Agency payment review update",
    text: status === "approved"
      ? "Your payment has been reviewed and your membership has been approved by management."
      : "Management has reviewed your payment submission. Please contact management for further information."
  });
  return true;
}

async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS registrations(
    id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, city_state TEXT NOT NULL,
    nationality TEXT NOT NULL, nickname TEXT NOT NULL, email TEXT,
    txid TEXT, status TEXT NOT NULL DEFAULT 'pending',
    payment_method TEXT, created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query("ALTER TABLE registrations ADD COLUMN IF NOT EXISTS email TEXT");
  await pool.query("ALTER TABLE registrations ADD COLUMN IF NOT EXISTS payment_method TEXT");
  await pool.query(`CREATE TABLE IF NOT EXISTS gift_card_submissions(
    id BIGSERIAL PRIMARY KEY, registration_id BIGINT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    card_photo BYTEA NOT NULL, card_photo_type TEXT NOT NULL,
    receipt_photo BYTEA NOT NULL, receipt_photo_type TEXT NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
}

let rateCache = null;
let rateFetchedAt = 0;
async function getBtcRate() {
  if (rateCache && Date.now() - rateFetchedAt < 60000) return rateCache;
  const response = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=jpy");
  if (!response.ok) throw new Error("Rate provider unavailable");
  const data = await response.json();
  const rate = Number(data?.bitcoin?.jpy);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("Invalid rate");
  rateCache = { jpyPerBtc: rate, updatedAt: new Date().toISOString() };
  rateFetchedAt = Date.now();
  return rateCache;
}
app.get("/api/rate", async (_, res) => {
  try {
    const rate = await getBtcRate();
    res.json({ btc: (5000 / rate.jpyPerBtc).toFixed(8), ...rate });
  } catch {
    res.status(503).json({ error: "Live BTC/JPY rate unavailable. Please try again later." });
  }
});

app.post("/api/register", async (req, res) => {
  const values = ["fullName", "cityState", "nationality", "nickname"].map(k => clean(req.body[k]));
  const email = clean(req.body.email).toLowerCase();
  if (values.some(v => !v) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ error: "Complete all fields and enter a valid email address." });
  try {
    const result = await pool.query(
      "INSERT INTO registrations(full_name,city_state,nationality,nickname,email) VALUES($1,$2,$3,$4,$5) RETURNING id",
      [...values, email]
    );
    res.json({ id: result.rows[0].id });
  } catch {
    res.status(500).json({ error: "Could not save registration." });
  }
});

app.post("/api/tx", async (req, res) => {
  const id = Number(req.body.id), tx = clean(req.body.txid);
  if (!Number.isSafeInteger(id) || id < 1 || !/^[a-f0-9]{64}$/i.test(tx))
    return res.status(400).json({ error: "Enter a valid 64-character transaction ID." });
  const result = await pool.query(
    "UPDATE registrations SET txid=$1,payment_method='bitcoin' WHERE id=$2 AND status='pending' RETURNING id",
    [tx, id]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Registration not found or already reviewed." });
  res.json({ message: "Submitted for manual management verification. Membership is not active yet." });
});

app.post("/api/gift-card", upload.fields([{ name: "cardPhoto", maxCount: 1 }, { name: "receiptPhoto", maxCount: 1 }]), async (req, res) => {
  const id = Number(req.body.id);
  const card = req.files?.cardPhoto?.[0], receipt = req.files?.receiptPhoto?.[0];
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Registration reference is missing." });
  if (!card || !receipt) return res.status(400).json({ error: "Upload both the physical card photo and purchase receipt." });
  try {
    const exists = await pool.query("SELECT id FROM registrations WHERE id=$1 AND status='pending'", [id]);
    if (!exists.rowCount) return res.status(404).json({ error: "Pending registration not found." });
    await pool.query(
      `INSERT INTO gift_card_submissions(registration_id,card_photo,card_photo_type,receipt_photo,receipt_photo_type)
       VALUES($1,$2,$3,$4,$5)`,
      [id, card.buffer, card.mimetype, receipt.buffer, receipt.mimetype]
    );
    await pool.query("UPDATE registrations SET payment_method='apple_gift_card' WHERE id=$1", [id]);
    res.json({ message: "Gift card photos and receipt submitted for management review. Membership is not active yet." });
  } catch {
    res.status(500).json({ error: "Could not save the submission. Please try again." });
  }
});

function admin(req, res, next) {
  if (!process.env.ADMIN_PASSWORD || req.headers.authorization !== "Bearer " + process.env.ADMIN_PASSWORD)
    return res.status(401).json({ error: "Unauthorized" });
  next();
}
app.get("/api/admin", admin, async (_, res) => {
  const result = await pool.query(
    `SELECT r.id,r.full_name,r.city_state,r.nationality,r.nickname,r.email,r.txid,r.status,
      r.payment_method,r.created_at, EXISTS(SELECT 1 FROM gift_card_submissions g WHERE g.registration_id=r.id) AS has_gift_card_upload
     FROM registrations r ORDER BY r.created_at DESC LIMIT 500`
  );
  res.json(result.rows);
});
app.get("/api/admin/gift-card/:registrationId/:kind", admin, async (req, res) => {
  const column = req.params.kind === "card" ? "card_photo" : req.params.kind === "receipt" ? "receipt_photo" : null;
  const typeColumn = req.params.kind === "card" ? "card_photo_type" : req.params.kind === "receipt" ? "receipt_photo_type" : null;
  if (!column) return res.sendStatus(400);
  const result = await pool.query(
    `SELECT ${column} AS image,${typeColumn} AS mime FROM gift_card_submissions WHERE registration_id=$1 ORDER BY created_at DESC LIMIT 1`,
    [Number(req.params.registrationId)]
  );
  if (!result.rowCount) return res.sendStatus(404);
  res.type(result.rows[0].mime).send(result.rows[0].image);
});
app.post("/api/admin/review", admin, async (req, res) => {
  const id = Number(req.body.id), status = req.body.status;
  if (!Number.isSafeInteger(id) || id < 1 || !["approved", "rejected"].includes(status))
    return res.status(400).json({ error: "Invalid review request." });
  const result = await pool.query(
    "UPDATE registrations SET status=$1 WHERE id=$2 RETURNING id,status,email",
    [status, id]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Registration not found." });
  let emailSent = false;
  try { emailSent = await sendStatusEmail(result.rows[0].email, status); }
  catch (error) { console.error("Status email failed:", error.message); }
  res.json({ id: result.rows[0].id, status: result.rows[0].status, emailSent,
    message: emailSent ? "Review saved and email sent." : "Review saved. Email was not sent; check SMTP settings." });
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: "Upload limit: maximum 5 MB per image, two images." });
  if (err) return res.status(400).json({ error: err.message || "Request failed." });
  next();
});
app.use(express.static(path.join(__dirname, "public")));
init().then(() => app.listen(process.env.PORT || 3000)).catch(error => {
  console.error(error); process.exit(1);
});
