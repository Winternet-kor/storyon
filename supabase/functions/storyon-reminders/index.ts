import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const secret = Deno.env.get('STORYON_CRON_SECRET');
  if (!secret || req.headers.get('x-storyon-cron-secret') !== secret) {
    return new Response('Unauthorized', { status: 401 });
  }
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('STORYON_FROM_EMAIL');
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!resendKey || !from || !url || !serviceKey) {
    return Response.json({ error: 'Configure RESEND_API_KEY, STORYON_FROM_EMAIL and Supabase service environment.' }, { status: 503 });
  }
  const db = createClient(url, serviceKey);
  const now = new Date();
  const lower = new Date(now.getTime() + 9 * 86400000).toISOString();
  const upper = new Date(now.getTime() + 10 * 86400000).toISOString();
  const { data: due, error } = await db.from('stories').select('id,title,expires_at,author_id')
    .is('reminder_sent_at', null).gte('expires_at', lower).lt('expires_at', upper);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  let sent = 0;
  for (const story of due ?? []) {
    const { data: account } = await db.auth.admin.getUserById(story.author_id);
    if (!account.user?.email) continue;
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [account.user.email], subject: `Storyon ?묓뭹??10??????젣?쇱슂: ${story.title}`,
        text: `?덈뀞?섏꽭?? 寃뚯떆?섏떊 ?묓뭹 ??{story.title}?앹씠 10?????쒕쾭?먯꽌 ??젣???덉젙?낅땲?? 怨꾩냽 蹂닿??섎젮硫?Storyon?먯꽌 ?묓뭹???닿퀬 ?섍린湲곗뿉 ??β숈쓣 ?뚮윭二쇱꽭??\n\n?묓뭹 怨듦컻 醫낅즺: ${new Date(story.expires_at).toLocaleDateString('ko-KR')}\n??Winternet Storyon` })
    });
    if (!response.ok) continue;
    const { error: markError } = await db.from('stories').update({ reminder_sent_at: new Date().toISOString() }).eq('id', story.id).is('reminder_sent_at', null);
    if (!markError) sent++;
  }
  return Response.json({ checked: due?.length ?? 0, sent });
});

