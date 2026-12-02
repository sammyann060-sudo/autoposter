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
    supabase: Boolean(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL),
    databaseKey: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_ROLE_KEY),
    redis: Boolean(process.env.REDIS_URL)
  };
  const withTimeout=(promise,ms)=>{let timer;return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);})]).finally(()=>clearTimeout(timer));};
  const checks=await Promise.allSettled([withTimeout(db.check(),4000),withTimeout(publishQueue.client.then(client=>client.ping()),2500)]);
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
  try { const {data,error}=await db.client().from('articles').select('*').eq('user_id',req.user.id).order('updated_at',{ascending:false}).limit(500);if(error)throw error;res.json({articles:data}); } catch (e) { next(e); }
});
app.post('/api/articles', async (req, res, next) => {
  try {
    const p = articleInput.safeParse(req.body); if (!p.success) return res.status(400).json({ error: 'Invalid article.', details: p.error.flatten() });
    const mediaError=mediaUrlError(p.data.media_urls);if(mediaError)return res.status(400).json({error:mediaError});
    const a = p.data; const {data,error}=await db.client().from('articles').insert({user_id:req.user.id,...a,title:a.title||null}).select('*').single();if(error)throw error;
    res.status(201).json({ article:data });
  } catch (e) { next(e); }
});
app.patch('/api/articles/:id', async (req, res, next) => {
  try {
    const p = articleInput.partial().safeParse(req.body); if (!p.success) return res.status(400).json({ error: 'Invalid article.', details: p.error.flatten() });
    if(p.data.media_urls){const mediaError=mediaUrlError(p.data.media_urls);if(mediaError)return res.status(400).json({error:mediaError});}
    const fields = p.data;
    if (!Object.keys(fields).length) return res.status(400).json({ error: 'No fields to update.' });
    const {data,error}=await db.client().from('articles').update({...fields,updated_at:new Date().toISOString()}).eq('id',req.params.id).eq('user_id',req.user.id).select('*').maybeSingle();
    if(error)throw error;if(!data)return res.status(404).json({error:'Article not found.'});res.json({article:data});
  } catch (e) { next(e); }
});
app.delete('/api/articles/:id', async (req, res, next) => {
  try { const {data,error}=await db.client().from('articles').delete().eq('id',req.params.id).eq('user_id',req.user.id).select('id');if(error)throw error;if(!data.length)return res.status(404).json({error:'Article not found.'});res.status(204).end(); } catch(e) { next(e); }
});

app.get('/api/accounts', async (req,res,next) => {
  try { const {data,error}=await db.client().from('social_accounts').select('id,platform,platform_user_id,account_name,token_expires_at,is_active,created_at').eq('user_id',req.user.id).eq('is_active',true).order('created_at');if(error)throw error;res.json({accounts:data}); } catch(e) { next(e); }
});
// OAuth callbacks should use state+PKCE and provider-specific scopes. Never accept tokens from a public client endpoint.
app.delete('/api/accounts/:id', async (req,res,next) => {
  try {
    const api=db.client(),now=new Date().toISOString();
    const account=await api.from('social_accounts').update({is_active:false,access_token:'',refresh_token:null,token_expires_at:null,updated_at:now}).eq('id',req.params.id).eq('user_id',req.user.id).eq('is_active',true).select('id').maybeSingle();
    if(account.error)throw account.error;if(!account.data)return res.status(404).json({error:'Account not found.'});
    const cancelled=await api.from('scheduled_posts').update({status:'cancelled',updated_at:now}).eq('social_account_id',account.data.id).eq('status','pending').select('article_id');
    if(cancelled.error)throw cancelled.error;for(const articleId of [...new Set(cancelled.data.map(row=>row.article_id))])await db.recalculateArticleStatus(articleId);
    res.status(204).end();
  }catch(e){next(e);}
});

app.get('/api/posts', async (req,res,next) => {
  try { const {data,error}=await db.client().from('scheduled_posts').select('*,articles!inner(user_id,title,body_text,media_urls,media_type),social_accounts!inner(platform,account_name)').eq('articles.user_id',req.user.id).order('scheduled_for',{ascending:false}).limit(500);if(error)throw error;const posts=data.map(({articles,social_accounts,...post})=>({...articles,...post,title:articles.title,body_text:articles.body_text,media_urls:articles.media_urls,media_type:articles.media_type,platform:social_accounts.platform,account_name:social_accounts.account_name}));res.json({posts}); }catch(e){next(e);} });
app.get('/api/analytics/summary', async (req,res,next) => {
  try { const {data,error}=await db.client().from('scheduled_posts').select('status,articles!inner(user_id)').eq('articles.user_id',req.user.id);if(error)throw error;const summary={published_posts:0,scheduled_posts:0,failed_posts:0};for(const post of data){if(post.status==='published')summary.published_posts++;if(['pending','processing'].includes(post.status))summary.scheduled_posts++;if(post.status==='failed')summary.failed_posts++;}res.json({summary,insights_available:false}); } catch(e){next(e);} });
app.post('/api/posts', async (req,res,next) => {
  const schema=z.object({article_id:z.string().uuid(),targets:z.array(z.string().uuid()).min(1).max(20),scheduled_for:z.string().datetime(),recurrence_rule:z.string().max(255).optional().nullable()});
  const p=schema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Provide an article, at least one account, and an ISO scheduled time.'});
  if(p.data.recurrence_rule)return res.status(501).json({error:'Recurring schedules are not implemented yet.'});
  try {
    const api=db.client();
    const article=await api.from('articles').select('id,media_type,media_urls,platform_overrides').eq('id',p.data.article_id).eq('user_id',req.user.id).maybeSingle();if(article.error)throw article.error;if(!article.data)return res.status(404).json({error:'Article not found.'});
    const content=article.data,mediaUrls=content.media_urls||[];
    if(content.media_type==='carousel'||mediaUrls.length>1)return res.status(400).json({error:'Carousel publishing is not supported yet. Use one media item per post.'});
    if(content.media_type==='text'&&mediaUrls.length||['image','video'].includes(content.media_type)&&mediaUrls.length!==1)return res.status(400).json({error:'The article media type does not match its attached media.'});
    const accounts=await api.from('social_accounts').select('id,platform').in('id',p.data.targets).eq('user_id',req.user.id).eq('is_active',true);if(accounts.error)throw accounts.error;if(accounts.data.length!==new Set(p.data.targets).size)return res.status(400).json({error:'One or more selected accounts are unavailable.'});
    for(const account of accounts.data){
      const type=content.media_type;
      if(account.platform==='x'&&type!=='text'||account.platform==='youtube'&&type!=='video'||account.platform==='tiktok'&&type!=='video'||account.platform==='instagram'&&!['image','video'].includes(type)){
        return res.status(400).json({error:`${account.platform} does not support this post's media type.`});
      }
      if(account.platform==='tiktok'&&!['PUBLIC_TO_EVERYONE','MUTUAL_FOLLOW_FRIENDS','FOLLOWER_OF_CREATOR','SELF_ONLY'].includes(content.platform_overrides?.tiktok?.privacy_level)){
        return res.status(400).json({error:'Choose a TikTok audience before scheduling.'});
      }
      if(account.platform==='instagram'&&type==='image'&&!String(mediaUrls[0]).match(/\.(jpe?g)(\?|$)/i)){
        return res.status(400).json({error:'Instagram image publishing requires a JPEG media URL.'});
      }
    }
    const rows=accounts.data.map(account=>({article_id:p.data.article_id,social_account_id:account.id,scheduled_for:p.data.scheduled_for,recurrence_rule:p.data.recurrence_rule||null}));
    const created=await api.from('scheduled_posts').insert(rows).select('*');if(created.error)throw created.error;
    const updated=await api.from('articles').update({status:'queued',updated_at:new Date().toISOString()}).eq('id',p.data.article_id);if(updated.error)throw updated.error;res.status(201).json({posts:created.data});
  }catch(e){next(e);}
});
app.post('/api/posts/:id/retry', async (req,res,next) => {
  try {
    const api=db.client(),post=await api.from('scheduled_posts').select('*,articles!inner(user_id)').eq('id',req.params.id).eq('articles.user_id',req.user.id).eq('status','failed').maybeSingle();if(post.error)throw post.error;if(!post.data)return res.status(404).json({error:'Failed post not found.'});
    const changed=await api.from('scheduled_posts').update({status:'processing',error_log:null,updated_at:new Date().toISOString()}).eq('id',post.data.id).eq('status','failed').select('*').maybeSingle();if(changed.error)throw changed.error;if(!changed.data)return res.status(404).json({error:'Failed post not found.'});
    try { await publishQueue.add('publish',{postId:changed.data.id},{jobId:`${changed.data.id}-manual-${Date.now()}`,attempts:3,backoff:{type:'exponential',delay:60000},removeOnComplete:1000,removeOnFail:5000}); }
    catch(error) { await api.from('scheduled_posts').update({status:'failed',error_log:`Could not queue retry: ${error.message}`,updated_at:new Date().toISOString()}).eq('id',changed.data.id);throw error; }
    res.json({post:changed.data});
  }catch(e){next(e);}
});
app.post('/api/posts/:id/cancel', async (req,res,next) => {
  try {
    const api=db.client(),found=await api.from('scheduled_posts').select('id,article_id,articles!inner(user_id)').eq('id',req.params.id).eq('articles.user_id',req.user.id).eq('status','pending').maybeSingle();if(found.error)throw found.error;if(!found.data)return res.status(404).json({error:'Pending post not found.'});
    const r=await api.from('scheduled_posts').update({status:'cancelled',updated_at:new Date().toISOString()}).eq('id',found.data.id).eq('status','pending').select('id').maybeSingle();if(r.error)throw r.error;if(!r.data)return res.status(404).json({error:'Pending post not found.'});await db.recalculateArticleStatus(found.data.article_id);res.json({cancelled:true});
  }catch(e){next(e);}
});

const webRoot=path.join(__dirname,'..','public');
app.get('/',(_req,res)=>res.sendFile(path.join(webRoot,'index.html')));
for(const asset of ['app.js','styles.css'])app.get(`/${asset}`,(_req,res)=>res.sendFile(path.join(webRoot,asset)));
app.use((err,_req,res,_next) => { console.error(err); res.status(500).json({error: process.env.NODE_ENV === 'production' ? 'Internal server error.' : err.message}); });
const port=Number(process.env.PORT)||3000;
if(require.main===module)app.listen(port,()=>console.log(`OmniPost server listening on http://localhost:${port}`));
process.on('SIGTERM',async()=>{await publishQueue.close();if(require.main===module)process.exit(0);});
module.exports=app;
