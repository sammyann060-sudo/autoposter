const crypto = require('node:crypto');
const { encrypt } = require('./crypto');
const db = require('./db');
const { getProviderCredential } = require('./provider-credentials');

const specs = {
  x: { client: 'X_CLIENT_ID', secret: 'X_CLIENT_SECRET', authorize: 'https://twitter.com/i/oauth2/authorize', token: 'https://api.x.com/2/oauth2/token', scopes: ['tweet.write','users.read','offline.access'], pkce: true },
  youtube: { client: 'GOOGLE_CLIENT_ID', secret: 'GOOGLE_CLIENT_SECRET', authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scopes: ['openid','email','https://www.googleapis.com/auth/youtube.upload','https://www.googleapis.com/auth/youtube.readonly'] },
  facebook: { client: 'META_APP_ID', secret: 'META_APP_SECRET', authorize: `https://www.facebook.com/${process.env.META_GRAPH_VERSION || 'v27.0'}/dialog/oauth`, token: `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v27.0'}/oauth/access_token`, scopes: ['pages_show_list','pages_read_engagement','pages_manage_posts','instagram_basic','instagram_content_publish'] },
  instagram: { client: 'META_APP_ID', secret: 'META_APP_SECRET', authorize: `https://www.facebook.com/${process.env.META_GRAPH_VERSION || 'v27.0'}/dialog/oauth`, token: `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v27.0'}/oauth/access_token`, scopes: ['pages_show_list','pages_read_engagement','pages_manage_posts','instagram_basic','instagram_content_publish'] },
  tiktok: { client: 'TIKTOK_CLIENT_KEY', secret: 'TIKTOK_CLIENT_SECRET', authorize: 'https://www.tiktok.com/v2/auth/authorize/', token: 'https://open.tiktokapis.com/v2/oauth/token/', scopes: ['user.info.basic','video.publish'] }
};
const callbackUrl = () => `${process.env.APP_URL || 'http://localhost:3000'}/api/oauth/callback`;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function b64url(buffer) { return buffer.toString('base64url'); }
async function providerJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  const providerError=body.error;
  const hasProviderError=providerError && (!providerError.code || providerError.code !== 'ok');
  if (!response.ok || hasProviderError) throw new Error(body.error_description || providerError?.message || (typeof providerError==='string'?providerError:JSON.stringify(providerError)) || `Provider returned HTTP ${response.status}`);
  return body;
}
function register(app, requireAuth) {
  app.post('/api/oauth/:platform/start', requireAuth, async (req,res,next) => {
    try {
      const platform=req.params.platform,spec=specs[platform];
      if(!spec)return res.status(404).json({error:'Unsupported platform.'});
      const [clientId,clientSecret]=await Promise.all([getProviderCredential(spec.client),getProviderCredential(spec.secret)]);
      if(!clientId||!clientSecret)return res.status(503).json({error:`${platform} OAuth app credentials are not configured. Add ${spec.client} and ${spec.secret} to Supabase Vault.`});
      const state=b64url(crypto.randomBytes(32));
      const verifier=spec.pkce?b64url(crypto.randomBytes(48)):null;
      const api=db.client(),now=new Date();
      const expired=await api.from('oauth_states').delete().lt('expires_at',now.toISOString());if(expired.error)throw expired.error;
      const saved=await api.from('oauth_states').insert({state_hash:hash(state),user_id:req.user.id,platform,code_verifier:verifier,expires_at:new Date(now.getTime()+600000).toISOString()});if(saved.error)throw saved.error;
      const url=new URL(spec.authorize);
      if(platform!=='tiktok')url.searchParams.set('client_id',clientId);url.searchParams.set('redirect_uri',callbackUrl());url.searchParams.set('response_type','code');url.searchParams.set('scope',spec.scopes.join(' '));url.searchParams.set('state',state);
      if(platform==='youtube')url.searchParams.set('access_type','offline'),url.searchParams.set('prompt','consent');
      if(platform==='tiktok')url.searchParams.set('client_key',clientId),url.searchParams.set('scope',spec.scopes.join(',')),url.searchParams.set('disable_auto_auth','1');
      if(verifier){url.searchParams.set('code_challenge',b64url(crypto.createHash('sha256').update(verifier).digest()));url.searchParams.set('code_challenge_method','S256');}
      res.json({authorization_url:url.toString()});
    }catch(e){next(e);}
  });
  app.get('/api/oauth/callback', async (req,res) => {
    const {code,state,error}=req.query;
    if(error)return res.redirect('/#connections?oauth_error='+encodeURIComponent(String(error)));
    if(typeof code!=='string'||typeof state!=='string')return res.status(400).send('Missing OAuth callback parameters.');
    let stateRow;
    try {
      const api=db.client();
      const found=await api.from('oauth_states').delete().eq('state_hash',hash(state)).gt('expires_at',new Date().toISOString()).select('state_hash,user_id,platform,code_verifier').maybeSingle();
      if(found.error)throw found.error;
      if(!found.data)return res.status(400).send('OAuth state expired or invalid. Please restart the connection.');
      stateRow=found.data;
      const platform=stateRow.platform,spec=specs[platform];
      const [clientId,clientSecret]=await Promise.all([getProviderCredential(spec.client),getProviderCredential(spec.secret)]);
      if(!clientId||!clientSecret)throw new Error(`${platform} OAuth app credentials are not configured.`);
      let token;
      if(platform==='tiktok'){
        token=await providerJson(spec.token,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_key:clientId,client_secret:clientSecret,code,grant_type:'authorization_code',redirect_uri:callbackUrl()})});
        token=token.data;
      }else{
        const body=new URLSearchParams({code,client_id:clientId,redirect_uri:callbackUrl(),grant_type:'authorization_code'});
        if(stateRow.code_verifier)body.set('code_verifier',stateRow.code_verifier);
        if(platform==='youtube'||platform==='facebook'||platform==='instagram')body.set('client_secret',clientSecret);
        const headers={'Content-Type':'application/x-www-form-urlencoded'};
        if(platform==='x')headers.Authorization='Basic '+Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        token=await providerJson(spec.token,{method:'POST',headers,body});
      }
      if(['facebook','instagram'].includes(platform)){
        const longLivedUrl=new URL(spec.token);longLivedUrl.searchParams.set('grant_type','fb_exchange_token');longLivedUrl.searchParams.set('client_id',clientId);longLivedUrl.searchParams.set('client_secret',clientSecret);longLivedUrl.searchParams.set('fb_exchange_token',token.access_token);
        token=await providerJson(longLivedUrl.toString());
      }
      const accessToken=token.access_token,refreshToken=token.refresh_token||null,expires=token.expires_in?new Date(Date.now()+Number(token.expires_in)*1000):null;
      if(!accessToken)throw new Error('Provider did not return an access token.');
      const identities=await fetchIdentities(platform,accessToken);
      if(!identities.length)throw new Error('No eligible social account was returned by the provider.');
      for(const identity of identities){
        const saved=await api.from('social_accounts').upsert({user_id:stateRow.user_id,platform,platform_user_id:identity.id,account_name:identity.name,access_token:encrypt(identity.token||accessToken),refresh_token:encrypt(refreshToken),token_expires_at:['facebook','instagram'].includes(platform)?null:expires?.toISOString()||null,is_active:true,updated_at:new Date().toISOString()},{onConflict:'user_id,platform,platform_user_id'});
        if(saved.error)throw saved.error;
      }
      res.redirect('/#connections?connected='+encodeURIComponent(platform));
    }catch(e){console.error('OAuth callback failed:',e.message);res.redirect('/#connections?oauth_error='+encodeURIComponent('Authorization failed. Check server logs and provider app settings.'));}
  });
}
async function fetchIdentities(platform, token) {
  const authz={Authorization:`Bearer ${token}`};
  if(platform==='x') { const r=await providerJson('https://api.x.com/2/users/me',{headers:authz});return [{id:r.data.id,name:r.data.name}]; }
  if(platform==='youtube') { const r=await providerJson('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',{headers:authz});return (r.items||[]).map(i=>({id:i.id,name:i.snippet?.title})); }
  if(platform==='tiktok') { const r=await providerJson('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name',{headers:authz});const u=r.data?.user;return u?[{id:u.open_id,name:u.display_name}]:[]; }
  const r=await providerJson(`https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v27.0'}/me?fields=id,name,accounts.limit(100){id,name,access_token,instagram_business_account}`,{headers:authz});
  const pages=r.accounts?.data||[];const selected=[];
  for(const page of pages){
    if(platform==='facebook')selected.push({id:page.id,name:page.name,token:page.access_token});
    else if(page.instagram_business_account)selected.push({id:page.instagram_business_account.id,name:`${page.name} · Instagram`,token:page.access_token});
  }
  return selected;
}
module.exports={register};
