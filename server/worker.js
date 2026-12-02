require('dotenv').config();
const db = require('./db');
const { decrypt } = require('./crypto');
const { encrypt } = require('./crypto');
const { getProviderCredential } = require('./provider-credentials');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
class UnrecoverableError extends Error {}

async function dispatchDue() {
  const api=db.client(),now=new Date().toISOString();
  const due=await api.from('scheduled_posts').select('id').eq('status','pending').lte('scheduled_for',now).or(`retry_after.is.null,retry_after.lte.${now}`).order('scheduled_for').limit(10);
  if(due.error)throw due.error;
  const claimedIds=[];
  for(const row of due.data){
    const claim=await api.from('scheduled_posts').update({status:'processing',updated_at:now}).eq('id',row.id).eq('status','pending').select('id').maybeSingle();
    if(claim.error)throw claim.error;if(claim.data)claimedIds.push(row.id);
  }
  return claimedIds;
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
  const api=db.client(),cutoff=new Date(Date.now()+24*60*60*1000).toISOString();
  const due=await api.from('social_accounts').select('id,platform,access_token,refresh_token').eq('is_active',true).lt('token_expires_at',cutoff).not('refresh_token','is',null).limit(100);if(due.error)throw due.error;
  for (const account of due.data) {
    try {
      const refreshToken = decrypt(account.refresh_token);
      let endpoint, body, headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      if (account.platform === 'x') {
        endpoint = 'https://api.x.com/2/oauth2/token';
        const clientId=await getProviderCredential('X_CLIENT_ID'),clientSecret=await getProviderCredential('X_CLIENT_SECRET');
        if(!clientId||!clientSecret)throw new Error('X OAuth app credentials are not configured.');
        headers.Authorization = 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
      } else if (account.platform === 'youtube') {
        endpoint = 'https://oauth2.googleapis.com/token';
        const clientId=await getProviderCredential('GOOGLE_CLIENT_ID'),clientSecret=await getProviderCredential('GOOGLE_CLIENT_SECRET');
        if(!clientId||!clientSecret)throw new Error('Google OAuth app credentials are not configured.');
        body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret });
      } else if (account.platform === 'tiktok') {
        endpoint = 'https://open.tiktokapis.com/v2/oauth/token/';
        const clientKey=await getProviderCredential('TIKTOK_CLIENT_KEY'),clientSecret=await getProviderCredential('TIKTOK_CLIENT_SECRET');
        if(!clientKey||!clientSecret)throw new Error('TikTok OAuth app credentials are not configured.');
        body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_key: clientKey, client_secret: clientSecret });
      } else continue;
      const response = await fetch(endpoint, { method: 'POST', headers, body });
      const result = await response.json().catch(() => ({}));
      const token=result.data || result;
      if (!response.ok || !token.access_token) throw new Error(result.error_description || result.error?.message || result.error || `HTTP ${response.status}`);
      const nextRefresh = token.refresh_token || refreshToken;
      const expires = token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000) : null;
      const saved=await api.from('social_accounts').update({access_token:encrypt(token.access_token),refresh_token:encrypt(nextRefresh),token_expires_at:expires?.toISOString()||null,updated_at:new Date().toISOString()}).eq('id',account.id);if(saved.error)throw saved.error;
    } catch (error) { console.error(`Token refresh failed for account ${account.id}: ${error.message}`); }
  }
}

async function processPost(postId) {
  const api=db.client(),result=await api.from('scheduled_posts').select('*,articles!inner(*),social_accounts!inner(*)').eq('id',postId).maybeSingle();
  if(result.error)throw result.error;if(!result.data)throw new Error('Scheduled post no longer exists.');
  const {articles,social_accounts,...scheduled}=result.data;
  const post={...articles,...scheduled,platform:social_accounts.platform,platform_user_id:social_accounts.platform_user_id,access_token:social_accounts.access_token,refresh_token:social_accounts.refresh_token};
  try {
    const published = await publish(post);
    const saved=await api.from('scheduled_posts').update({status:'published',platform_post_id:published.id,published_at:new Date().toISOString(),error_log:null,updated_at:new Date().toISOString()}).eq('id',post.id);if(saved.error)throw saved.error;
    await db.recalculateArticleStatus(post.article_id);
    return published;
  } catch (error) {
    const retryCount=(post.retry_count||0)+1,retrying=!(error instanceof UnrecoverableError)&&retryCount<3;
    const retryAfter=retrying?new Date(Date.now()+60000*2**(retryCount-1)).toISOString():null;
    const failed=await api.from('scheduled_posts').update({status:retrying?'pending':'failed',retry_count:retryCount,retry_after:retryAfter,error_log:String(error.message).slice(0,4000),updated_at:new Date().toISOString()}).eq('id',post.id);if(failed.error)throw failed.error;
    await db.recalculateArticleStatus(post.article_id);
    console.error(`Post ${post.id} ${retrying?'will retry':'failed'}:`,error.message);
  }
}

async function main() {
  console.log('OmniPost worker running; polling Supabase for due posts every 15 seconds.');
  let lastRefresh = 0;
  while (true) {
    try { const ids=await dispatchDue();await Promise.allSettled(ids.map(processPost)); } catch(error) { console.error('Dispatcher error:',error.message); }
    if (Date.now() - lastRefresh > 60 * 60 * 1000) { try { await refreshExpiringTokens(); } catch(error) { console.error('Token refresh scan failed:',error.message); } lastRefresh = Date.now(); }
    await sleep(15000);
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
process.on('SIGTERM', () => process.exit(0));
