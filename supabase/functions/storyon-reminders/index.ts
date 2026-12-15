import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return Response.json({ error: 'Supabase service environment is unavailable.' }, { status: 503 });

  const db = createClient(url, serviceKey);
  const { data: expectedSecret, error: secretError } = await db.rpc('storyon_get_cron_secret');
  if (secretError || !expectedSecret || req.headers.get('x-storyon-cron-secret') !== expectedSecret) {
    return new Response('Unauthorized', { status: 401 });
  }

  let coversRemoved = 0;
  let cleanupError: string | null = null;
  const { data: queued, error: queueError } = await db.from('storyon_cover_deletion_queue')
    .select('path').order('enqueued_at', { ascending: true }).limit(100);
  if (queueError) cleanupError = queueError.message;
  else if (queued?.length) {
    const paths = queued.map((item) => item.path);
    const { error: removeError } = await db.storage.from('story-covers').remove(paths);
    if (removeError) cleanupError = removeError.message;
    else {
      const { error: clearError } = await db.from('storyon_cover_deletion_queue').delete().in('path', paths);
      if (clearError) cleanupError = clearError.message;
      else coversRemoved = paths.length;
    }
  }

  const now = new Date();
  const utcHour = now.getUTCHours();
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('STORYON_FROM_EMAIL');
  if (utcHour !== 2 || !resendKey || !from) {
    return Response.json({ coversRemoved, cleanupError, remindersChecked: 0, remindersSent: 0, remindersConfigured: Boolean(resendKey && from) });
  }

  const lower = new Date(now.getTime() + 9 * 86400000).toISOString();
  const upper = new Date(now.getTime() + 10 * 86400000).toISOString();
  const { data: due, error } = await db.from('stories').select('id,title,expires_at,author_id')
    .is('reminder_sent_at', null).gte('expires_at', lower).lt('expires_at', upper);
  if (error) return Response.json({ coversRemoved, cleanupError, error: error.message }, { status: 500 });

  let sent = 0;
  for (const story of due ?? []) {
    const { data: account } = await db.auth.admin.getUserById(story.author_id);
    if (!account.user?.email) continue;
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [account.user.email],
        subject: `Storyon 작품이 10일 후 삭제돼요: ${story.title}`,
        text: `안녕하세요. 게시하신 작품 “${story.title}”이 10일 후 서버에서 삭제될 예정입니다. 계속 보관하려면 Storyon에서 작품을 열고 ‘기기에 저장’을 눌러주세요.\n\n작품 공개 종료: ${new Date(story.expires_at).toLocaleDateString('ko-KR')}\n— Winternet Storyon`,
      }),
    });
    if (!response.ok) continue;
    const { error: markError } = await db.from('stories').update({ reminder_sent_at: new Date().toISOString() })
      .eq('id', story.id).is('reminder_sent_at', null);
    if (!markError) sent++;
  }
  return Response.json({ coversRemoved, cleanupError, remindersChecked: due?.length ?? 0, remindersSent: sent, remindersConfigured: true });
});

