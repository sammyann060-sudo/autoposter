const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
// Never read a VITE_ secret here: Vite injects VITE_ variables into browser bundles.
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_ROLE_KEY;
const supabase = supabaseUrl && serviceKey
  ? createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } })
  : null;

function client() {
  if (!supabase) throw new Error('Database API is not configured. Set SUPABASE_URL and a server-side SUPABASE_SERVICE_ROLE_KEY.');
  return supabase;
}

async function check() {
  const { error } = await client().from('schema_migrations').select('version', { head: true, count: 'exact' }).limit(1);
  if (error) throw error;
  return true;
}

async function recalculateArticleStatus(articleId) {
  const api = client();
  const { data: posts, error } = await api.from('scheduled_posts').select('status').eq('article_id', articleId);
  if (error) throw error;
  const hasActive = posts.some(post => ['pending', 'processing'].includes(post.status));
  const status = hasActive ? 'queued' : posts.some(post => post.status === 'published') ? 'published' : 'draft';
  const updated = await api.from('articles').update({ status, updated_at: new Date().toISOString() }).eq('id', articleId);
  if (updated.error) throw updated.error;
}

module.exports = { supabase, client, check, recalculateArticleStatus };
