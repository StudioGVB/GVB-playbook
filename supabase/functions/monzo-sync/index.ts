import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.90.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader?.startsWith('Bearer ')) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } }
    )

    // Validate JWT and get user
    const { data: userData, error: authError } = await supabase.auth.getUser()
    if (authError || !userData?.user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const userId = userData.user.id
    const body = await req.json()
    let rawToken = body.token
    let refreshToken = ''
    let tokenExpiresAt = 0

    if (!rawToken) {
      try {
        const { data: settingsData } = await supabase
          .from('finance_settings')
          .select('bank_tokens')
          .eq('user_id', userId)
          .maybeSingle()

        if (settingsData?.bank_tokens) {
          rawToken = settingsData.bank_tokens.monzo || ''
          refreshToken = settingsData.bank_tokens.monzo_refresh || ''
          tokenExpiresAt = settingsData.bank_tokens.monzo_expires_at || 0
        }
      } catch (err) {
        console.error('Failed to read Monzo token from database settings:', err)
      }
    }

    // Auto-refresh token if expired or about to expire
    if (refreshToken && (Date.now() >= tokenExpiresAt - 300000 || !rawToken)) {
      try {
        const MONZO_CLIENT_ID = Deno.env.get('MONZO_CLIENT_ID')
        const MONZO_CLIENT_SECRET = Deno.env.get('MONZO_CLIENT_SECRET')

        if (MONZO_CLIENT_ID && MONZO_CLIENT_SECRET) {
          const refreshRes = await fetch('https://api.monzo.com/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              grant_type: 'refresh_token',
              client_id: MONZO_CLIENT_ID,
              client_secret: MONZO_CLIENT_SECRET,
              refresh_token: refreshToken,
            }).toString(),
          })

          if (refreshRes.ok) {
            const freshData = await refreshRes.json()
            rawToken = freshData.access_token
            const newRefresh = freshData.refresh_token || refreshToken
            const newExpires = Date.now() + ((freshData.expires_in || 21600) * 1000)

            // Save fresh tokens
            const { data: settingsData } = await supabase
              .from('finance_settings')
              .select('bank_tokens')
              .eq('user_id', userId)
              .maybeSingle()

            const bankTokens = settingsData?.bank_tokens || {}
            bankTokens.monzo = rawToken
            bankTokens.monzo_refresh = newRefresh
            bankTokens.monzo_expires_at = newExpires

            await supabase.from('finance_settings').upsert({
              user_id: userId,
              bank_tokens: bankTokens,
              updated_at: new Date().toISOString(),
            }, { onConflict: 'user_id' })
          }
        }
      } catch (refErr) {
        console.error('Failed to refresh Monzo token:', refErr)
      }
    }

    if (!rawToken) {
      rawToken = Deno.env.get('MONZO_ACCESS_TOKEN')
    }

    if (!rawToken || typeof rawToken !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing or invalid token. Please authorize Monzo OAuth connection.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const token = rawToken.replace(/\s+/g, '')

    // 1. Fetch accounts
    const accountsRes = await fetch('https://api.monzo.com/accounts', {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
      },
    })

    if (!accountsRes.ok) {
      return new Response(JSON.stringify({ error: `Monzo accounts API error: ${accountsRes.status}` }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const accountsData = await accountsRes.json()
    const accounts = accountsData.accounts || []

    if (accounts.length === 0) {
      return new Response(JSON.stringify({ error: 'No Monzo accounts found' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // 2. Fetch balances & upsert accounts
    const accountRows = []
    for (const acc of accounts) {
      const balanceRes = await fetch(`https://api.monzo.com/balance?account_id=${acc.id}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json',
        },
      })

      let balanceVal = 0
      if (balanceRes.ok) {
        const balData = await balanceRes.json()
        balanceVal = (balData.balance || 0) / 100
      }

      const isJoint = acc.type === 'uk_retail_joint' || acc.owner_type === 'joint'
      const cleanName = isJoint ? 'Monzo Joint Account' : 'Monzo Personal'

      accountRows.push({
        user_id: userId,
        provider: 'monzo',
        account_name: cleanName,
        currency: acc.currency || 'GBP',
        balance: balanceVal,
        external_account_id: String(acc.id),
        last_synced_at: new Date().toISOString(),
        source_type: 'bank',
      })
    }

    if (accountRows.length > 0) {
      const { error: accError } = await supabase
        .from('finance_accounts')
        .upsert(accountRows, { onConflict: 'user_id,external_account_id', ignoreDuplicates: false })
      if (accError) {
        console.error('Monzo accounts upsert failed:', accError.message)
      }
    }

    // 3. Get DB account IDs mapped to external IDs (scoped to this user)
    const { data: dbAccounts } = await supabase
      .from('finance_accounts')
      .select('id, external_account_id, exclude_from_totals')
      .eq('provider', 'monzo')
      .eq('user_id', userId)

    const extToDbId: Record<string, string> = {}
    for (const a of (dbAccounts || [])) {
      if (a.external_account_id) {
        extToDbId[a.external_account_id] = a.id
      }
    }

    // 4. Fetch transactions for each account (last 90 days)
    const since = new Date()
    since.setDate(since.getDate() - 90)
    // Monzo requires since as ISO string without milliseconds usually, or just ISO
    const sinceStr = since.toISOString().split('.')[0] + 'Z'
    
    let allTransactions: Array<{ tx: any; dbAccountId: string }> = []

    for (const acc of accounts) {
      const dbAccountId = extToDbId[String(acc.id)]
      if (!dbAccountId) continue

      const txUrl = `https://api.monzo.com/transactions?account_id=${acc.id}&since=${sinceStr}&limit=100&expand[]=merchant`
      
      const txRes = await fetch(txUrl, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json',
        },
      })

      if (!txRes.ok) {
        console.error(`Monzo transaction fetch failed for account ${acc.id}: ${txRes.status}`)
        continue
      }

      const txData = await txRes.json()
      const txs = txData.transactions || []
      
      for (const tx of txs) {
        allTransactions.push({ tx, dbAccountId })
      }
    }

    // Fingerprint helper
    async function computeFingerprint(uid: string, accId: string, postedAt: string, amount: number, desc: string): Promise<string> {
      const dateOnly = new Date(postedAt).toISOString().slice(0, 10)
      const normDesc = desc.toUpperCase().trim().replace(/\s+/g, ' ').replace(/[^A-Z0-9 ]/g, '')
      const input = `${uid}|${accId}|${dateOnly}|${amount.toFixed(2)}|${normDesc}`
      const buf = new TextEncoder().encode(input)
      const hash = await crypto.subtle.digest('SHA-256', buf)
      return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('')
    }

    // 5. Transform transactions
    function cleanMerch(s: string): string {
      return (s || '')
        .toUpperCase()
        .replace(/[^A-Z0-9 ]/g, ' ')
        .replace(/\b(LTD|PLC|INC|CORP|CO|UK|GB|MANCHESTER|LONDON|MANCHES|MCHESTE|STORE|STORES|CARD|PURCHASE|PAYMENT|COM|COUK)\b/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    }

    function areMerchantsMatchEdge(descA = '', merchA = '', descB = '', merchB = ''): boolean {
      const textA = `${descA} ${merchA}`.toLowerCase()
      const textB = `${descB} ${merchB}`.toLowerCase()

      if (/\b(amazon|amzn)\b/.test(textA) && /\b(amazon|amzn)\b/.test(textB)) return true
      if (/\btesco\b/.test(textA) && /\btesco\b/.test(textB)) return true
      if (/\bhabibi\b/.test(textA) && /\bhabibi\b/.test(textB)) return true
      if (/\blidl\b/.test(textA) && /\blidl\b/.test(textB)) return true
      if (/\bgreggs\b/.test(textA) && /\bgreggs\b/.test(textB)) return true
      if (/\bprimark\b/.test(textA) && /\bprimark\b/.test(textB)) return true
      if (/\b(tfgm|beenetwork|greater manchester|piccadilly)\b/.test(textA) && /\b(tfgm|beenetwork|greater manchester|piccadilly)\b/.test(textB)) return true
      if (/\b(tfl|transport for london)\b/.test(textA) && /\b(tfl|transport for london)\b/.test(textB)) return true
      if (/\bthree square\b/.test(textA) && /\bthree square\b/.test(textB)) return true
      if (/\bcosta\b/.test(textA) && /\bcosta\b/.test(textB)) return true
      if (/\b(m14 crispy|crispy burger)\b/.test(textA) && /\b(m14 crispy|crispy burger)\b/.test(textB)) return true
      if (/\bko twins\b/.test(textA) && /\bko twins\b/.test(textB)) return true
      if (/\bsainsbury/.test(textA) && /\bsainsbury/.test(textB)) return true
      if (/\baldi\b/.test(textA) && /\baldi\b/.test(textB)) return true
      if (/\basda\b/.test(textA) && /\basda\b/.test(textB)) return true
      if (/\b(m&s|marks and spencer|marks & spencer)\b/.test(textA) && /\b(m&s|marks and spencer|marks & spencer)\b/.test(textB)) return true
      if (/\bboots\b/.test(textA) && /\bboots\b/.test(textB)) return true

      const cleanA = cleanMerch(textA)
      const cleanB = cleanMerch(textB)
      if (!cleanA || !cleanB) return false
      if (cleanA === cleanB) return true

      const compA = cleanA.replace(/\s+/g, '')
      const compB = cleanB.replace(/\s+/g, '')
      if (compA.length >= 4 && compB.length >= 4) {
        if (compA.includes(compB) || compB.includes(compA)) return true
        if (compA.slice(0, 6) === compB.slice(0, 6) && compA.length >= 6) return true
      }

      const wordsA = cleanA.split(' ').filter(w => w.length >= 4)
      const wordsB = cleanB.split(' ').filter(w => w.length >= 4)
      for (const w of wordsA) {
        if (wordsB.includes(w)) return true
      }
      return false
    }

    // Fetch categories to link Gamma Salary directly
    const { data: userCats } = await supabase
      .from('finance_categories')
      .select('id, name, type')
      .eq('user_id', userId)
    const gammaCat = (userCats || []).find((c: any) => c.type === 'income' && c.name.toLowerCase().includes('gamma'))

    // 5. Transform transactions
    const txBatch = await Promise.all(allTransactions.map(async ({ tx, dbAccountId }) => {
      // Amount in pence, convert to main unit
      const rawAmount = (tx.amount || 0) / 100
      
      // Prioritize tx.created (when the purchase actually took place, e.g. Saturday night)
      // over tx.settled (when Mastercard cleared the funds 1-3 business days later, e.g. Monday morning)
      const postedAt = tx.created || tx.settled || new Date().toISOString()
      const merchantName = (typeof tx.merchant === 'object' && tx.merchant?.name)
        ? tx.merchant.name
        : (tx.counterparty?.name || null)
      const rawDesc = tx.description || 'Monzo transaction'
      const description = (/^\d+$/.test(rawDesc.trim()) && merchantName)
        ? `${merchantName} (${rawDesc.trim()})`
        : rawDesc
      const merchant = merchantName || rawDesc || null
      
      const fingerprint = await computeFingerprint(userId, dbAccountId, postedAt, rawAmount, description)
      const externalTxId = tx.id ? String(tx.id) : fingerprint

      const fullText = `${description} ${merchant || ''} ${tx.counterparty?.name || ''}`.toLowerCase()
      const isGammaSalary = rawAmount >= 500 && fullText.includes('gamma')
      const isJointOrExternal = fullText.includes('joint') || fullText.includes('kiri') || fullText.includes('smyth')
      const isOutgoingTransfer = rawAmount < 0 && !isJointOrExternal && (
        fullText.includes('gabriella') ||
        fullText.includes('wise') ||
        fullText.includes('up bank') ||
        fullText.includes('savings') ||
        /^pot_[0-9a-z]+/i.test(rawDesc.trim())
      )

      return {
        user_id: userId,
        account_id: dbAccountId,
        external_transaction_id: externalTxId,
        posted_at: postedAt,
        description,
        merchant,
        amount: rawAmount,
        currency: tx.currency || 'GBP',
        category_id: isGammaSalary && gammaCat ? gammaCat.id : (null as string | null),
        is_transfer: isOutgoingTransfer,
        transfer_side: isOutgoingTransfer ? 'out' : null,
        transfer_status: isOutgoingTransfer ? 'auto_confirmed' : null,
        goal_id: null as string | null,
        is_fixed: false,
        transaction_fingerprint: fingerprint,
        raw: {
          category: tx.category || null,
          merchantId: tx.merchant?.id || null,
          scheme: tx.scheme || null,
          ...(tx.local_currency && tx.local_currency !== (tx.currency || 'GBP') && tx.local_amount
            ? {
                local_currency: String(tx.local_currency).toUpperCase(),
                local_amount: (Number(tx.local_amount) || 0) / 100,
                foreign_currency: String(tx.local_currency).toUpperCase(),
                foreign_amount: (Number(tx.local_amount) || 0) / 100,
              }
            : {}),
        },
      }
    }))

    // 6. Dedup against existing records
    const dbAccountIds = Object.values(extToDbId)
    const { data: existingTransactions, error: existingTxError } = dbAccountIds.length > 0
      ? await supabase
          .from('finance_transactions')
          .select('id, account_id, external_transaction_id, transaction_fingerprint, category_id, is_transfer, goal_id, is_fixed, amount, description, merchant, posted_at, is_refund, matched_transaction_id, raw')
          .eq('user_id', userId)
          .in('account_id', dbAccountIds)
          .order('posted_at', { ascending: false })
          .limit(5000)
      : { data: [], error: null }

    if (existingTxError) {
      console.error('Existing transaction preload failed:', existingTxError.message)
    }

    const existingMap = new Map<string, any>()
    const existingExternalIds = new Set<string>()
    for (const row of existingTransactions || []) {
      if (row.external_transaction_id) {
        const k = `${row.account_id}:${row.external_transaction_id}`
        existingExternalIds.add(k)
        existingMap.set(k, row)
      }
    }
    const existingFingerprints = new Set(
      (existingTransactions || [])
        .map((row: any) => row.transaction_fingerprint)
        .filter(Boolean)
    )

    const matchedExistingIds = new Set<string>()
    const dedupedNewTransactions = new Map<string, typeof txBatch[number]>()
    const rowsToUpsert: typeof txBatch = []

    for (const row of txBatch) {
      const externalKey = `${row.account_id}:${row.external_transaction_id}`

      if (existingExternalIds.has(externalKey)) {
        const existing = existingMap.get(externalKey)
        if (existing) {
          row.category_id = existing.category_id ?? null
          if (existing.is_transfer !== undefined && existing.is_transfer !== null) {
            row.is_transfer = existing.is_transfer
          }
          row.goal_id = existing.goal_id ?? null
          row.is_fixed = existing.is_fixed ?? false
          if (existing.is_refund !== undefined && existing.is_refund !== null) {
            (row as any).is_refund = existing.is_refund
          }
          if (existing.matched_transaction_id) {
            (row as any).matched_transaction_id = existing.matched_transaction_id
          }
          if (existing.raw && typeof existing.raw === 'object') {
            row.raw = {
              ...existing.raw,
              ...(typeof row.raw === 'object' ? row.raw : {}),
            }
          }
        }
        rowsToUpsert.push(row)
      } else if (existingFingerprints.has(row.transaction_fingerprint)) {
        // Skip duplicate fingerprint
      } else if (dedupedNewTransactions.has(row.transaction_fingerprint)) {
        // Skip duplicate in current batch
      } else {
        // Check for clearing / CSV duplicate match against existing records
        const match = (existingTransactions || []).find((existing: any) => {
          if (matchedExistingIds.has(existing.id)) return false
          if (existing.account_id !== row.account_id) return false
          const amtExist = Math.abs(Number(existing.amount) || 0)
          const amtRow = Math.abs(Number(row.amount) || 0)
          if (Math.abs(amtExist - amtRow) > 0.005) return false
          if ((Number(existing.amount) < 0) !== (Number(row.amount) < 0)) return false

          const dExist = new Date(existing.posted_at).getTime()
          const dRow = new Date(row.posted_at).getTime()
          const diffDays = Math.abs(dExist - dRow) / (1000 * 60 * 60 * 24)
          if (diffDays > 4.5) return false

          return areMerchantsMatchEdge(existing.description, existing.merchant, row.description, row.merchant)
        })

        if (match) {
          matchedExistingIds.add(match.id)
          // Link existing transaction to this external ID and fingerprint while preserving user raw metadata
          const mergedMatchRaw = {
            ...(match.raw && typeof match.raw === 'object' ? match.raw : {}),
            ...(row.raw && typeof row.raw === 'object' ? row.raw : {}),
          }
          await supabase.from('finance_transactions').update({
            external_transaction_id: row.external_transaction_id,
            transaction_fingerprint: row.transaction_fingerprint,
            raw: mergedMatchRaw,
          }).eq('id', match.id)
        } else {
          dedupedNewTransactions.set(row.transaction_fingerprint, row)
          rowsToUpsert.unshift(row)
        }
      }
    }

    let transactionsImported = 0
    if (rowsToUpsert.length > 0) {
      for (let i = 0; i < rowsToUpsert.length; i += 100) {
        const chunk = rowsToUpsert.slice(i, i + 100)
        const { data: upsertedTx, error: txError } = await supabase
          .from('finance_transactions')
          .upsert(chunk, { onConflict: 'account_id,external_transaction_id', ignoreDuplicates: false })
          .select('id')

        if (txError) {
          console.error('Monzo transactions chunk upsert failed, falling back to single-row:', txError.message)
          for (const row of chunk) {
            const { data: singleTx, error: singleErr } = await supabase
              .from('finance_transactions')
              .upsert([row], { onConflict: 'account_id,external_transaction_id', ignoreDuplicates: false })
              .select('id')
            if (!singleErr && singleTx) {
              transactionsImported += singleTx.length
            }
          }
        } else {
          transactionsImported += upsertedTx?.length || 0
        }
      }
    }

    return new Response(JSON.stringify({
      success: true,
      accountsSynced: accountRows.length,
      transactionsImported,
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  } catch (error) {
    console.error('Error in monzo-sync:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
