require('dotenv').config();
const { Queue, Worker, UnrecoverableError } = require('bullmq');
const Redis = require('ioredis');
const { pool, query } = require('./db');
const { decrypt } = require('./crypto');
const { encrypt } = require('./crypto');

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const queueConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });
const queue = new Queue('omnipost-publish', { connection: queueConnection });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function dispatchDue() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const due = await client.query(`SELECT id FROM scheduled_posts WHERE status='pending' AND scheduled_for<=now() ORDER BY scheduled_for FOR UPDATE SKIP LOCKED LIMIT 50`);
    for (const row of due.rows) {
      await queue.add('publish', { postId: row.id }, { jobId: row.id, attempts: 3, backoff: { type: 'exponential', delay: 60000 }, removeOnComplete: 1000, removeOnFail: 5000 });
      await client.query("UPDATE scheduled_posts SET status='processing',updated_at=now() WHERE id=$1", [row.id]);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

async function jsonRequest(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  const providerError=body.error;
  const hasProviderError=providerError && (!providerError.code || providerError.code !== 'ok');
  if (!response.ok || hasProviderError) throw new Error(providerError?.message || body.error_description || `Provider API returned HTTP ${response.status}: ${JSON.stringify(body).slice(0,500)}`);
  return body;
}
const authHeader = token => ({ Authorization: `Bearer ${token}` });
async function publish(post) {
  const accessToken = decrypt(post.access_token);
  if (!accessToken) throw new Error('Social account has no usable access token.');
  const override = post.platform_overrides?.[post.platform] || {};
  const text = String(override.caption || post.body_text || '').trim();
  const urls = Array.isArray(post.media_urls) ? post.media_urls : [];
  if(post.media_type==='carousel'||urls.length>1)throw new Error('Carousel publishing is not supported yet. Use one media item per post.');
  if(post.media_type==='text'&&urls.length||['image','video'].includes(post.media_type)&&urls.length!==1)throw new Error('Post media metadata does not match its attached files.');
  if (post.platform === 'x') {
    if (urls.length) throw new Error('X media upload is not supported by the current adapter; remove the media or use a text-only post.');
    if (!text) throw new Error('X posts need text.');
    if ([...text].length > 280) throw new Error('X post exceeds 280 characters.');
    const result = await jsonRequest('https://api.x.com/2/tweets', { method: 'POST', headers: { ...authHeader(accessToken), 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    return { id: result.data.id };
  }
  if (post.platform === 'facebook') {
    const version = process.env.META_GRAPH_VERSION || 'v27.0';
    const base = `https://graph.facebook.com/${version}/${encodeURIComponent(post.platform_user_id)}`;
    const form = new URLSearchParams({ access_token: accessToken, message: text });
    let edge='feed';
    if (urls.length && post.media_type === 'image') { edge='photos'; form.set('url',urls[0]);form.set('caption',text);form.delete('message'); }
    else if (urls.length && post.media_type === 'video') { edge='videos';form.set('file_url',urls[0]);form.set('description',text);form.delete('message'); }
    const result = await jsonRequest(`${base}/${edge}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
    return { id: result.id };
  }
  if (post.platform === 'instagram') {
    if (!urls.length) throw new Error('Instagram publishing requires a public media URL.');
    const version = process.env.META_GRAPH_VERSION || 'v27.0';
    const base = `https://graph.facebook.com/${version}/${encodeURIComponent(post.platform_user_id)}`;
    const video = post.media_type === 'video';
    const params = new URLSearchParams({ access_token: accessToken, caption: text });
    params.set(video ? 'media_type' : 'image_url', video ? 'REELS' : urls[0]);
    if (video) params.set('video_url', urls[0]);
    const container = await jsonRequest(`${base}/media`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: params });
    let state;
    for (let i = 0; i < 24; i++) {
      await new Promise(resolve => setTimeout(resolve, 5000));
      state = await jsonRequest(`https://graph.facebook.com/${version}/${encodeURIComponent(container.id)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`);
      if (state.status_code === 'FINISHED') break;
      if (state.status_code === 'ERROR' || state.status_code === 'EXPIRED') throw new Error(`Instagram media processing ended with ${state.status_code}.`);
    }
    if (state?.status_code !== 'FINISHED') throw new Error('Instagram media processing timed out. Retry after checking the media URL.');
    const result = await jsonRequest(`${base}/media_publish`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ creation_id: container.id, access_token: accessToken }) });
    return { id: result.id };
  }
  if (post.platform === 'tiktok') {
    if (!urls.length || post.media_type !== 'video') throw new Error('TikTok Direct Post currently requires one video at a public, verified domain URL.');
    const creator = await jsonRequest('https://open.tiktokapis.com/v2/post/publish/creator_info/query/?fields=privacy_level_options,comment_disabled,duet_disabled,stitch_disabled,max_video_post_duration_sec', { method: 'POST', headers: { ...authHeader(accessToken), 'Content-Type': 'application/json' }, body: '{}' });
    const privacy = post.platform_overrides?.tiktok?.privacy_level;
    if (!privacy || !(creator.data?.privacy_level_options || []).includes(privacy)) throw new Error('Choose an audience supported by this TikTok account before scheduling.');
    const result = await jsonRequest('https://open.tiktokapis.com/v2/post/publish/video/init/', { method: 'POST', headers: { ...authHeader(accessToken), 'Content-Type': 'application/json' }, body: JSON.stringify({ post_info: { title: text.slice(0, 2200), privacy_level: privacy, disable_duet: creator.data.duet_disabled, disable_stitch: creator.data.stitch_disabled, disable_comment: creator.data.comment_disabled, video_cover_timestamp_ms: 1000 }, source_info: { source: 'PULL_FROM_URL', video_url: urls[0] } }) });
    const publishId = result.data?.publish_id;
    if (!publishId) throw new Error('TikTok did not return a publish ID.');
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 5000));
      const state = await jsonRequest('https://open.tiktokapis.com/v2/post/publish/status/fetch/', { method: 'POST', headers: { ...authHeader(accessToken), 'Content-Type': 'application/json' }, body: JSON.stringify({ publish_id: publishId }) });
      const status = state.data?.status;
      if (status === 'PUBLISH_COMPLETE') return { id: publishId };
      if (status === 'FAILED') throw new Error(state.data?.fail_reason || 'TikTok publishing failed.');
    }
    throw new UnrecoverableError('TikTok publishing status is ambiguous after timeout. Check TikTok before retrying to avoid a duplicate.');
  }
  if (post.platform === 'youtube') {
    if (!urls.length || post.media_type !== 'video') throw new Error('YouTube publishing requires a public video URL.');
    const videoResponse = await fetch(urls[0]);
    if (!videoResponse.ok) throw new Error(`Could not download YouTube media (HTTP ${videoResponse.status}).`);
    const bytes = Buffer.from(await videoResponse.arrayBuffer());
    if (bytes.length > 100 * 1024 * 1024) throw new Error('Video exceeds the current 100 MB upload limit.');
    const metadata = { snippet: { title: String(override.title || post.title || text.slice(0, 100) || 'Untitled video').slice(0, 100), description: text.slice(0, 5000), categoryId: '22' }, status: { privacyStatus: process.env.YOUTUBE_DEFAULT_PRIVACY || 'private' } };
    const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', { method: 'POST', headers: { ...authHeader(accessToken), 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(bytes.length), 'X-Upload-Content-Type': videoResponse.headers.get('content-type') || 'video/mp4' }, body: JSON.stringify(metadata) });
    if (!init.ok || !init.headers.get('location')) throw new Error(`YouTube upload could not start (HTTP ${init.status}).`);
    const uploaded = await fetch(init.headers.get('location'), { method: 'PUT', headers: { 'Content-Length': String(bytes.length), 'Content-Type': videoResponse.headers.get('content-type') || 'video/mp4' }, body: bytes });
    const result = await uploaded.json().catch(() => ({}));
    if (!uploaded.ok) throw new Error(result.error?.message || `YouTube upload failed (HTTP ${uploaded.status}).`);
    return { id: result.id };
  }
  throw new Error(`No publisher adapter exists for ${post.platform}.`);
}

async function refreshExpiringTokens() {
  const due = await query(`SELECT id,platform,access_token,refresh_token FROM social_accounts WHERE is_active=true AND token_expires_at < now()+interval '24 hours' AND refresh_token IS NOT NULL LIMIT 100`);
  for (const account of due.rows) {
    try {
      const refreshToken = decrypt(account.refresh_token);
      let endpoint, body, headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      if (account.platform === 'x') {
        endpoint = 'https://api.x.com/2/oauth2/token';
        headers.Authorization = 'Basic ' + Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET}`).toString('base64');
        body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: process.env.X_CLIENT_ID || '' });
      } else if (account.platform === 'youtube') {
        endpoint = 'https://oauth2.googleapis.com/token';
        body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: process.env.GOOGLE_CLIENT_ID || '', client_secret: process.env.GOOGLE_CLIENT_SECRET || '' });
      } else if (account.platform === 'tiktok') {
        endpoint = 'https://open.tiktokapis.com/v2/oauth/token/';
        body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_key: process.env.TIKTOK_CLIENT_KEY || '', client_secret: process.env.TIKTOK_CLIENT_SECRET || '' });
      } else continue;
      const response = await fetch(endpoint, { method: 'POST', headers, body });
      const result = await response.json().catch(() => ({}));
      const token=result.data || result;
      if (!response.ok || !token.access_token) throw new Error(result.error_description || result.error?.message || result.error || `HTTP ${response.status}`);
      const nextRefresh = token.refresh_token || refreshToken;
      const expires = token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000) : null;
      await query('UPDATE social_accounts SET access_token=$2,refresh_token=$3,token_expires_at=$4,updated_at=now() WHERE id=$1', [account.id, encrypt(token.access_token), encrypt(nextRefresh), expires]);
    } catch (error) { console.error(`Token refresh failed for account ${account.id}: ${error.message}`); }
  }
}

const worker = new Worker('omnipost-publish', async job => {
  const result = await query(`SELECT sp.*,a.title,a.body_text,a.media_urls,a.media_type,a.platform_overrides,sa.platform,sa.platform_user_id,sa.access_token,sa.refresh_token FROM scheduled_posts sp JOIN articles a ON a.id=sp.article_id JOIN social_accounts sa ON sa.id=sp.social_account_id WHERE sp.id=$1`, [job.data.postId]);
  if (!result.rowCount) throw new Error('Scheduled post no longer exists.');
  const post = result.rows[0];
  try {
    const published = await publish(post);
    await query("UPDATE scheduled_posts SET status='published',platform_post_id=$2,published_at=now(),error_log=NULL,updated_at=now() WHERE id=$1", [post.id, published.id]);
    await query(`UPDATE articles SET status=CASE WHEN EXISTS(SELECT 1 FROM scheduled_posts WHERE article_id=$1 AND status='published') THEN 'published'::article_status ELSE 'draft'::article_status END,updated_at=now() WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM scheduled_posts WHERE article_id=$1 AND status IN ('pending','processing'))`,[post.article_id]);
    return published;
  } catch (error) {
    const retrying = error.name !== 'UnrecoverableError' && job.attemptsMade + 1 < (job.opts.attempts || 1);
    await query('UPDATE scheduled_posts SET status=$2,retry_count=retry_count+1,error_log=$3,updated_at=now() WHERE id=$1', [post.id, retrying ? 'pending' : 'failed', String(error.message).slice(0,4000)]);
    if(!retrying)await query(`UPDATE articles SET status=CASE WHEN EXISTS(SELECT 1 FROM scheduled_posts WHERE article_id=$1 AND status='published') THEN 'published'::article_status ELSE 'draft'::article_status END,updated_at=now() WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM scheduled_posts WHERE article_id=$1 AND status IN ('pending','processing'))`,[post.article_id]);
    throw error;
  }
}, { connection: new Redis(redisUrl, { maxRetriesPerRequest: null }), concurrency: 5 });
worker.on('failed', (job,error) => console.error(`Post ${job?.data.postId} failed:`,error.message));
worker.on('error', error => console.error('Worker error:',error));

async function main() {
  console.log('OmniPost worker running; dispatching due posts every 15 seconds.');
  let lastRefresh = 0;
  while (true) {
    try { await dispatchDue(); } catch(error) { console.error('Dispatcher error:',error.message); }
    if (Date.now() - lastRefresh > 60 * 60 * 1000) { try { await refreshExpiringTokens(); } catch(error) { console.error('Token refresh scan failed:',error.message); } lastRefresh = Date.now(); }
    await sleep(15000);
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
process.on('SIGTERM', async () => { await worker.close(); await queue.close(); await pool.end(); process.exit(0); });
