import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('Origin') ?? '';
  const allowedOrigins = new Set([
    'https://winternet-kor.github.io',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
  if (origin && !allowedOrigins.has(origin)) return new Response('Origin not allowed', { status: 403 });
  const corsHeaders: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-api-version',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (origin) corsHeaders['Access-Control-Allow-Origin'] = origin;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: corsHeaders });
  const authorization = req.headers.get('Authorization');
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!authorization || !url || !anonKey || !serviceKey) {
    return Response.json({ error: 'Missing authenticated Supabase context.' }, { status: 401, headers: corsHeaders });
  }
  const sessionClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error: sessionError } = await sessionClient.auth.getUser();
  if (sessionError || !user) return Response.json({ error: 'A valid signed-in account is required.' }, { status: 401, headers: corsHeaders });

  const admin = createClient(url, serviceKey);
  const { data: stories, error: storyError } = await admin.from('stories')
    .select('cover_path').eq('author_id', user.id).not('cover_path', 'is', null);
  if (storyError) return Response.json({ error: 'Could not prepare account data cleanup.' }, { status: 500, headers: corsHeaders });
  const paths = (stories ?? []).map((story) => story.cover_path).filter((path): path is string => Boolean(path));
  if (paths.length) {
    const { error: queueError } = await admin.from('storyon_cover_deletion_queue')
      .upsert(paths.map((path) => ({ path })), { onConflict: 'path', ignoreDuplicates: true });
    if (queueError) return Response.json({ error: 'Could not queue cover image cleanup.' }, { status: 500, headers: corsHeaders });
  }
  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) return Response.json({ error: error.message }, { status: 500, headers: corsHeaders });
  return Response.json({ deleted: true }, { headers: corsHeaders });
});

