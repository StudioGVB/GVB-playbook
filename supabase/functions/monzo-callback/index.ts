import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.90.1'

const MONZO_CLIENT_ID = Deno.env.get('MONZO_CLIENT_ID') || '';
const MONZO_CLIENT_SECRET = Deno.env.get('MONZO_CLIENT_SECRET') || '';
const REDIRECT_URI = 'https://wlaydyjeilhinngtnnbd.supabase.co/functions/v1/monzo-callback';

serve(async (req) => {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');

  if (!code) {
    return new Response('Missing authorization code from Monzo', { status: 400 });
  }

  if (!MONZO_CLIENT_ID || !MONZO_CLIENT_SECRET) {
    console.error('Monzo credentials not configured in environment secrets');
    return new Response('Monzo configuration error: missing credentials', { status: 500 });
  }

  try {
    const clientId = MONZO_CLIENT_ID.trim();
    const clientSecret = MONZO_CLIENT_SECRET.trim();

    const bodyParams = new URLSearchParams();
    bodyParams.append('grant_type', 'authorization_code');
    bodyParams.append('client_id', clientId);
    bodyParams.append('client_secret', clientSecret);
    bodyParams.append('redirect_uri', REDIRECT_URI);
    bodyParams.append('code', code.trim());

    const tokenRes = await fetch('https://api.monzo.com/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
      },
      body: bodyParams.toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      console.error('Monzo token exchange failed:', errText);
      const reauthUrl = `https://auth.monzo.com/?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&state=${state || ''}`;
      return new Response(null, {
        status: 302,
        headers: { 'Location': reauthUrl },
      });
    }

    const tokenData = await tokenRes.json();
    const accessToken = tokenData.access_token;
    const refreshToken = tokenData.refresh_token;
    const expiresIn = tokenData.expires_in || 21600;

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_ANON_KEY')!
    );

    if (state) {
      const { data: settingsData } = await supabaseAdmin
        .from('finance_settings')
        .select('bank_tokens')
        .eq('user_id', state)
        .maybeSingle();

      const bankTokens = settingsData?.bank_tokens || {};
      bankTokens.monzo = accessToken;
      bankTokens.monzo_refresh = refreshToken;
      bankTokens.monzo_expires_at = Date.now() + (expiresIn * 1000);

      await supabaseAdmin.from('finance_settings').upsert({
        user_id: state,
        bank_tokens: bankTokens,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' });

      // Discover and sync Monzo accounts immediately
      try {
        const accountsRes = await fetch('https://api.monzo.com/accounts', {
          headers: { 'Authorization': `Bearer ${accessToken}`, 'Accept': 'application/json' },
        });
        if (accountsRes.ok) {
          const accountsData = await accountsRes.json();
          const accounts = accountsData.accounts || [];
          const accountRows = [];
          for (const acc of accounts) {
            const balanceRes = await fetch(`https://api.monzo.com/balance?account_id=${acc.id}`, {
              headers: { 'Authorization': `Bearer ${accessToken}`, 'Accept': 'application/json' },
            });
            let balanceVal = 0;
            if (balanceRes.ok) {
              const balData = await balanceRes.json();
              balanceVal = (balData.balance || 0) / 100;
            }
            accountRows.push({
              user_id: state,
              provider: 'monzo',
              account_name: acc.description || `Monzo ${acc.type || 'Account'}`,
              currency: acc.currency || 'GBP',
              balance: balanceVal,
              external_account_id: String(acc.id),
              last_synced_at: new Date().toISOString(),
              source_type: 'bank',
            });
          }
          if (accountRows.length > 0) {
            await supabaseAdmin.from('finance_accounts').upsert(accountRows, {
              onConflict: 'user_id,external_account_id',
            });
          }
        }
      } catch (syncErr) {
        console.error('Initial Monzo account sync error in callback:', syncErr);
      }
    }

    // Redirect user back to GVB Playbook Accounts page
    const appBaseUrl = Deno.env.get('APP_URL') || 'https://gvbplaybook.vercel.app';
    return new Response(null, {
      status: 302,
      headers: {
        'Location': `${appBaseUrl}/finance/accounts?monzo_connected=true`,
      },
    });
  } catch (err: any) {
    console.error('Error in monzo-callback:', err);
    return new Response(`Internal server error: ${err.message}`, { status: 500 });
  }
});
