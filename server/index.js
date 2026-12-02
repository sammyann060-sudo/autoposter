require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const { Queue } = require('bullmq');
const Redis = require('ioredis');
const path = require('node:path');
const { z } = require('zod');
const db = require('./db');
const auth = require('./auth');

const app = express();
const publishQueue = new Queue('omnipost-publish', { connection: new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { maxRetriesPerRequest: null }) });
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'",'https://fonts.googleapis.com'],fontSrc:["'self'",'https://fonts.gstatic.com','data:'],imgSrc:["'self'",'data:','blob:','https:'],mediaSrc:["'self'",'blob:','https:'],connectSrc:["'self'",'https:'],objectSrc:["'none'"],baseUri:["'self'"],frameAncestors:["'none'"],formAction:["'self'"] } } }));
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : false }));
app.use(compression()); app.use(express.json({ limit: '2mb' }));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));
app.get('/api/health', async (_req, res) => {
  const configuration = {
    jwt: Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32),
    tokenEncryption: /^[a-f\d]{64}$/i.test(process.env.TOKEN_ENCRYPTION_KEY || ''),
    database: Boolean(process.env.SUPABASE_DB_URL || process.env.DATABASE_URL),
    redis: Boolean(process.env.REDIS_URL)
  };
  const withTimeout=(promise,ms)=>{let timer;return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);})]).finally(()=>clearTimeout(timer));};
  const checks=await Promise.allSettled([withTimeout(db.query('SELECT 1'),2500),withTimeout(publishQueue.client.then(client=>client.ping()),2500)]);
  const database=checks[0].status==='fulfilled'?'connected':'unavailable';
  const redis=checks[1].status==='fulfilled'&&checks[1].value==='PONG'?'connected':'unavailable';
  const status=database==='connected'&&redis==='connected'&&configuration.jwt&&configuration.tokenEncryption?'ok':'degraded';
  res.status(status==='ok'?200:503).json({status,database,redis,configuration,time:new Date().toISOString()});
});
auth.register(app);
require('./oauth').register(app, auth.requireAuth);
app.use('/api', auth.requireAuth);
require('./media').register(app);

const articleInput = z.object({ title: z.string().max(500).optional().nullable(), body_text: z.string().max(100000), media_urls: z.array(z.string().url()).max(50).default([]), media_type: z.enum(['text','image','video','carousel']).default('text'), platform_overrides: z.record(z.string(),z.unknown()).default({}), status: z.enum(['draft','archived']).default('draft') });
function mediaUrlError(urls) {
  if (!urls.length) return null;
  if (!process.env.S3_PUBLIC_BASE_URL) return 'Configure S3_PUBLIC_BASE_URL before attaching media.';
  const base = new URL(process.env.S3_PUBLIC_BASE_URL);
  if (base.protocol !== 'https:') return 'S3_PUBLIC_BASE_URL must use HTTPS.';
  for (const value of urls) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.host !== base.host || !url.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/')) return 'Media URLs must point to this workspace’s configured public media host.';
  }
  return null;
}
app.get('/api/articles', async (req, res, next) => {
  try { const result = await db.query('SELECT * FROM articles WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 500', [req.user.id]); res.json({ articles: result.rows }); } catch (e) { next(e); }
});
app.post('/api/articles', async (req, res, next) => {
  try {
    const p = articleInput.safeParse(req.body); if (!p.success) return res.status(400).json({ error: 'Invalid article.', details: p.error.flatten() });
    const mediaError=mediaUrlError(p.data.media_urls);if(mediaError)return res.status(400).json({error:mediaError});
    const a = p.data; const result = await db.query('INSERT INTO articles(user_id,title,body_text,media_urls,media_type,platform_overrides,status) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [req.user.id,a.title || null,a.body_text,JSON.stringify(a.media_urls),a.media_type,JSON.stringify(a.platform_overrides),a.status]);
    res.status(201).json({ article: result.rows[0] });
  } catch (e) { next(e); }
});
app.patch('/api/articles/:id', async (req, res, next) => {
  try {
    const p = articleInput.partial().safeParse(req.body); if (!p.success) return res.status(400).json({ error: 'Invalid article.', details: p.error.flatten() });
    if(p.data.media_urls){const mediaError=mediaUrlError(p.data.media_urls);if(mediaError)return res.status(400).json({error:mediaError});}
    const fields = p.data;
    if (!Object.keys(fields).length) return res.status(400).json({ error: 'No fields to update.' });
    const vals = [req.params.id, req.user.id]; const sets = Object.entries(fields).map(([key,value]) => { vals.push(['media_urls','platform_overrides'].includes(key) ? JSON.stringify(value) : value); return `${key}=$${vals.length}${['media_urls','platform_overrides'].includes(key) ? '::jsonb' : ''}`; });
    const result = await db.query(`UPDATE articles SET ${sets.join(',')},updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, vals);
    if (!result.rowCount) return res.status(404).json({ error: 'Article not found.' }); res.json({ article: result.rows[0] });
  } catch (e) { next(e); }
});
app.delete('/api/articles/:id', async (req, res, next) => {
  try { const r = await db.query('DELETE FROM articles WHERE id=$1 AND user_id=$2', [req.params.id,req.user.id]); if (!r.rowCount) return res.status(404).json({ error:'Article not found.' }); res.status(204).end(); } catch(e) { next(e); }
});

app.get('/api/accounts', async (req,res,next) => {
  try { const r = await db.query('SELECT id,platform,platform_user_id,account_name,token_expires_at,is_active,created_at FROM social_accounts WHERE user_id=$1 AND is_active=true ORDER BY created_at', [req.user.id]); res.json({ accounts:r.rows }); } catch(e) { next(e); }
});
// OAuth callbacks should use state+PKCE and provider-specific scopes. Never accept tokens from a public client endpoint.
app.delete('/api/accounts/:id', async (req,res,next) => {
  let client;
  try {
    client=await db.pool.connect();await client.query('BEGIN');
    const account=await client.query("UPDATE social_accounts SET is_active=false,access_token='',refresh_token=NULL,token_expires_at=NULL,updated_at=now() WHERE id=$1 AND user_id=$2 AND is_active=true RETURNING id",[req.params.id,req.user.id]);
    if(!account.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Account not found.'});}
    const cancelled=await client.query("UPDATE scheduled_posts SET status='cancelled',updated_at=now() WHERE social_account_id=$1 AND status='pending' RETURNING article_id",[account.rows[0].id]);
    for(const row of cancelled.rows)await client.query(`UPDATE articles SET status=CASE WHEN EXISTS(SELECT 1 FROM scheduled_posts WHERE article_id=$1 AND status='published') THEN 'published'::article_status ELSE 'draft'::article_status END,updated_at=now() WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM scheduled_posts WHERE article_id=$1 AND status IN ('pending','processing'))`,[row.article_id]);
    await client.query('COMMIT');res.status(204).end();
  }catch(e){if(client)try{await client.query('ROLLBACK');}catch{}next(e);}finally{client?.release();}
});

app.get('/api/posts', async (req,res,next) => {
  try { const r=await db.query(`SELECT sp.*,a.title,a.body_text,a.media_urls,a.media_type,sa.platform,sa.account_name FROM scheduled_posts sp JOIN articles a ON a.id=sp.article_id JOIN social_accounts sa ON sa.id=sp.social_account_id WHERE a.user_id=$1 ORDER BY sp.scheduled_for DESC LIMIT 500`,[req.user.id]);res.json({posts:r.rows}); }catch(e){next(e);} });
app.get('/api/analytics/summary', async (req,res,next) => {
  try { const r=await db.query(`SELECT count(*) FILTER (WHERE sp.status='published')::int AS published_posts,count(*) FILTER (WHERE sp.status IN ('pending','processing'))::int AS scheduled_posts,count(*) FILTER (WHERE sp.status='failed')::int AS failed_posts FROM scheduled_posts sp JOIN articles a ON a.id=sp.article_id WHERE a.user_id=$1`,[req.user.id]);res.json({summary:r.rows[0],insights_available:false}); } catch(e){next(e);} });
app.post('/api/posts', async (req,res,next) => {
  const schema=z.object({article_id:z.string().uuid(),targets:z.array(z.string().uuid()).min(1).max(20),scheduled_for:z.string().datetime(),recurrence_rule:z.string().max(255).optional().nullable()});
  const p=schema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Provide an article, at least one account, and an ISO scheduled time.'});
  if(p.data.recurrence_rule)return res.status(501).json({error:'Recurring schedules are not implemented yet.'});
  let client;
  try {
    client=await db.pool.connect();
    await client.query('BEGIN');
    const article=await client.query('SELECT id,media_type,media_urls,platform_overrides FROM articles WHERE id=$1 AND user_id=$2 FOR UPDATE',[p.data.article_id,req.user.id]); if(!article.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Article not found.'});}
    const content=article.rows[0],mediaUrls=content.media_urls||[];
    if(content.media_type==='carousel'||mediaUrls.length>1){await client.query('ROLLBACK');return res.status(400).json({error:'Carousel publishing is not supported yet. Use one media item per post.'});}
    if(content.media_type==='text'&&mediaUrls.length||['image','video'].includes(content.media_type)&&mediaUrls.length!==1){await client.query('ROLLBACK');return res.status(400).json({error:'The article media type does not match its attached media.'});}
    const accounts=await client.query('SELECT id,platform FROM social_accounts WHERE id=ANY($1::uuid[]) AND user_id=$2 AND is_active=true',[p.data.targets,req.user.id]); if(accounts.rowCount!==new Set(p.data.targets).size){await client.query('ROLLBACK');return res.status(400).json({error:'One or more selected accounts are unavailable.'});}
    for(const account of accounts.rows){
      const type=content.media_type;
      if(account.platform==='x'&&type!=='text'||account.platform==='youtube'&&type!=='video'||account.platform==='tiktok'&&type!=='video'||account.platform==='instagram'&&!['image','video'].includes(type)){
        await client.query('ROLLBACK');return res.status(400).json({error:`${account.platform} does not support this post's media type.`});
      }
      if(account.platform==='tiktok'&&!['PUBLIC_TO_EVERYONE','MUTUAL_FOLLOW_FRIENDS','FOLLOWER_OF_CREATOR','SELF_ONLY'].includes(content.platform_overrides?.tiktok?.privacy_level)){
        await client.query('ROLLBACK');return res.status(400).json({error:'Choose a TikTok audience before scheduling.'});
      }
      if(account.platform==='instagram'&&type==='image'&&!String(mediaUrls[0]).match(/\.(jpe?g)(\?|$)/i)){
        await client.query('ROLLBACK');return res.status(400).json({error:'Instagram image publishing requires a JPEG media URL.'});
      }
    }
    const created=[]; for(const account of accounts.rows){const result=await client.query('INSERT INTO scheduled_posts(article_id,social_account_id,scheduled_for,recurrence_rule) VALUES($1,$2,$3,$4) RETURNING *',[p.data.article_id,account.id,p.data.scheduled_for,p.data.recurrence_rule || null]);created.push(result.rows[0]);}
    await client.query("UPDATE articles SET status='queued',updated_at=now() WHERE id=$1",[p.data.article_id]); await client.query('COMMIT');res.status(201).json({posts:created});
  }catch(e){if(client)try{await client.query('ROLLBACK');}catch{}next(e);}finally{client?.release();}
});
app.post('/api/posts/:id/retry', async (req,res,next) => {
  try {
    const r=await db.query(`UPDATE scheduled_posts sp SET status='processing',error_log=NULL,updated_at=now() FROM articles a WHERE sp.id=$1 AND sp.article_id=a.id AND a.user_id=$2 AND sp.status='failed' RETURNING sp.*`,[req.params.id,req.user.id]);
    if(!r.rowCount)return res.status(404).json({error:'Failed post not found.'});
    try { await publishQueue.add('publish',{postId:r.rows[0].id},{jobId:`${r.rows[0].id}-manual-${Date.now()}`,attempts:3,backoff:{type:'exponential',delay:60000},removeOnComplete:1000,removeOnFail:5000}); }
    catch(error) { await db.query("UPDATE scheduled_posts SET status='failed',error_log=$2,updated_at=now() WHERE id=$1",[r.rows[0].id,`Could not queue retry: ${error.message}`]);throw error; }
    res.json({post:r.rows[0]});
  }catch(e){next(e);}
});
app.post('/api/posts/:id/cancel', async (req,res,next) => {
  let client;
  try {
    client=await db.pool.connect();
    await client.query('BEGIN');
    const r=await client.query(`UPDATE scheduled_posts sp SET status='cancelled',updated_at=now() FROM articles a WHERE sp.id=$1 AND sp.article_id=a.id AND a.user_id=$2 AND sp.status='pending' RETURNING sp.article_id`,[req.params.id,req.user.id]);
    if(!r.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Pending post not found.'});}
    await client.query(`UPDATE articles SET status='draft',updated_at=now() WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM scheduled_posts WHERE article_id=$1 AND status IN ('pending','processing','published'))`,[r.rows[0].article_id]);
    await client.query('COMMIT');res.json({cancelled:true});
  }catch(e){if(client)try{await client.query('ROLLBACK');}catch{}next(e);}finally{client?.release();}
});

const webRoot=path.join(__dirname,'..','public');
app.get('/',(_req,res)=>res.sendFile(path.join(webRoot,'index.html')));
for(const asset of ['app.js','styles.css'])app.get(`/${asset}`,(_req,res)=>res.sendFile(path.join(webRoot,asset)));
app.use((err,_req,res,_next) => { console.error(err); res.status(500).json({error: process.env.NODE_ENV === 'production' ? 'Internal server error.' : err.message}); });
const port=Number(process.env.PORT)||3000;
if(require.main===module)app.listen(port,()=>console.log(`OmniPost server listening on http://localhost:${port}`));
process.on('SIGTERM',async()=>{await publishQueue.close();await db.pool.end();if(require.main===module)process.exit(0);});
module.exports=app;
