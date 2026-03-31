import { pool } from '../db';

const TINY_API = 'https://api.tiny.com.br/public-api/v3';
const TINY_TOKEN_URL = 'https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/token';

// ─── Token Management ────────────────────────────────────────────────────────

async function getTinyToken(): Promise<string> {
  const result = await pool.query(
    "SELECT access_token, refresh_token, expires_at FROM integrations WHERE provider = 'tiny'"
  );
  if (result.rows.length === 0) throw new Error('Tiny não conectado.');

  const { access_token, refresh_token, expires_at } = result.rows[0];

  if (new Date(expires_at) > new Date(Date.now() + 60000)) {
    return access_token;
  }

  if (!refresh_token) throw new Error('Token expirado. Reconecte.');

  const res = await fetch(TINY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token,
      client_id: process.env.TINY_CLIENT_ID!,
      client_secret: process.env.TINY_CLIENT_SECRET!,
    }).toString(),
  });

  if (!res.ok) throw new Error('Falha ao renovar token.');
  const data = await res.json();
  const newExpires = new Date(Date.now() + (data.expires_in || 3600) * 1000);

  await pool.query(
    `UPDATE integrations SET access_token = $1, refresh_token = $2, expires_at = $3, updated_at = NOW() WHERE provider = 'tiny'`,
    [data.access_token, data.refresh_token || refresh_token, newExpires]
  );

  return data.access_token;
}

async function tinyFetch(path: string, retries = 3): Promise<any> {
  const token = await getTinyToken();

  for (let attempt = 1; attempt <= retries; attempt++) {
    const res = await fetch(`${TINY_API}${path}`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (res.status === 204) return { ok: true };
    if (res.status === 429 || res.status === 503) {
      if (attempt < retries) {
        await delay(2000 * attempt);
        continue;
      }
      throw new Error('Rate limit do Tiny.');
    }

    const text = await res.text();
    if (!text.trim()) {
      if (attempt < retries) {
        await delay(1500 * attempt);
        continue;
      }
      throw new Error('Resposta vazia do Tiny.');
    }

    const data = JSON.parse(text);
    if (!res.ok) throw new Error(data.mensagem || `Erro ${res.status}`);
    return data;
  }
  throw new Error('Falha após múltiplas tentativas.');
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// ─── Parse unidade (e.g. "50 UN" → qty*50, unit="UN") ───────────────────────

function parseQuantidadeUnidade(quantidade: any, unidade: any, valorUnitario: any, valorTotal: any) {
  const rawQty = typeof quantidade === 'number' ? quantidade : parseFloat(String(quantidade).replace(/\s/g, '').replace(',', '.')) || 0;
  const rawUnit = String(unidade || 'UN').trim();
  const rawValorUnit = typeof valorUnitario === 'number' ? valorUnitario : parseFloat(String(valorUnitario).replace(/\s/g, '').replace(',', '.')) || 0;
  const rawValorTotal = typeof valorTotal === 'number' ? valorTotal : parseFloat(String(valorTotal).replace(/\s/g, '').replace(',', '.')) || 0;

  const packMatch = rawUnit.match(/^(\d+)\s*(UN|KG|L|ML|G|MG|CX|PCT|M|LT|PC|PÇ|UND)$/i);
  if (packMatch) {
    const packSize = parseInt(packMatch[1]);
    const realUnit = packMatch[2].toUpperCase();
    return {
      quantidade: rawQty * packSize,
      quantidadeCaixas: rawQty,
      tamanhoCaixa: packSize,
      valorUnitario: packSize > 0 ? rawValorUnit / packSize : rawValorUnit,
      valorTotal: rawValorTotal,
      unidade: realUnit,
      unidadeOriginal: rawUnit,
    };
  }

  return {
    quantidade: rawQty,
    quantidadeCaixas: null,
    tamanhoCaixa: null,
    valorUnitario: rawValorUnit,
    valorTotal: rawValorTotal,
    unidade: rawUnit,
    unidadeOriginal: rawUnit,
  };
}

// ─── Sync Notas ──────────────────────────────────────────────────────────────

export async function syncNotas(): Promise<{ total: number }> {
  const logResult = await pool.query(
    "INSERT INTO tiny_sync_log (cache_type, status) VALUES ('notas', 'running') RETURNING id"
  );
  const logId = logResult.rows[0].id;

  try {
    console.log('[SYNC] Starting notas sync...');
    const allNotas: any[] = [];
    let offset = 0;
    const limit = 100;
    let hasMore = true;

    while (hasMore) {
      const params = new URLSearchParams({ tipo: 'E', limit: String(limit), offset: String(offset), orderBy: 'desc' });
      const data = await tinyFetch(`/notas?${params.toString()}`);
      const itens = data.itens ?? [];
      allNotas.push(...itens);
      if (itens.length < limit) hasMore = false;
      else { offset += limit; await delay(1500); }
    }

    console.log(`[SYNC] Fetched ${allNotas.length} notas from list. Fetching details...`);

    // Fetch details for each NF to get items
    let detailCount = 0;
    for (const nf of allNotas) {
      try {
        const detail = await tinyFetch(`/notas/${nf.id}`);
        const cliente = detail.cliente || nf.cliente || {};
        const items = (detail.itens || []).map((item: any) => ({
          ...parseQuantidadeUnidade(item.quantidade, item.unidade, item.valorUnitario, item.valorTotal),
          idItem: item.idItem || item.id,
          descricao: item.descricao || '',
          ncm: item.ncm || '',
          importId: `${nf.id}_${item.idItem || item.id}`,
        }));

        const cacheData = {
          ...nf,
          ...detail,
          cliente,
          _items: items,
          _itemCount: items.length,
        };

        await pool.query(
          `INSERT INTO tiny_cache (cache_type, tiny_id, data, synced_at) VALUES ('nota', $1, $2, NOW())
           ON CONFLICT (cache_type, tiny_id) DO UPDATE SET data = $2, synced_at = NOW()`,
          [String(nf.id), JSON.stringify(cacheData)]
        );
        detailCount++;
      } catch (err: any) {
        console.warn(`[SYNC] Failed detail for NF ${nf.id}: ${err.message}`);
      }
      await delay(1500);
    }

    console.log(`[SYNC] Notas sync done: ${allNotas.length} listed, ${detailCount} details cached.`);

    await pool.query(
      "UPDATE tiny_sync_log SET status = 'done', total_items = $1, finished_at = NOW() WHERE id = $2",
      [allNotas.length, logId]
    );

    return { total: allNotas.length };
  } catch (error: any) {
    console.error('[SYNC] Notas sync error:', error.message);
    await pool.query(
      "UPDATE tiny_sync_log SET status = 'error', error_message = $1, finished_at = NOW() WHERE id = $2",
      [error.message, logId]
    );
    throw error;
  }
}

// ─── Sync Produtos ───────────────────────────────────────────────────────────

export async function syncProdutos(): Promise<{ total: number }> {
  const logResult = await pool.query(
    "INSERT INTO tiny_sync_log (cache_type, status) VALUES ('produtos', 'running') RETURNING id"
  );
  const logId = logResult.rows[0].id;

  try {
    console.log('[SYNC] Starting produtos sync...');
    const allProdutos: any[] = [];
    let offset = 0;
    const limit = 100;
    let hasMore = true;

    while (hasMore) {
      const params = new URLSearchParams({ situacao: 'A', limit: String(limit), offset: String(offset) });
      const data = await tinyFetch(`/produtos?${params.toString()}`);
      const itens = data.itens ?? [];
      allProdutos.push(...itens);
      if (itens.length < limit) hasMore = false;
      else { offset += limit; await delay(1500); }
    }

    console.log(`[SYNC] Fetched ${allProdutos.length} produtos. Caching...`);

    for (const prod of allProdutos) {
      await pool.query(
        `INSERT INTO tiny_cache (cache_type, tiny_id, data, synced_at) VALUES ('produto', $1, $2, NOW())
         ON CONFLICT (cache_type, tiny_id) DO UPDATE SET data = $2, synced_at = NOW()`,
        [String(prod.id), JSON.stringify(prod)]
      );
    }

    console.log(`[SYNC] Produtos sync done: ${allProdutos.length} cached.`);

    await pool.query(
      "UPDATE tiny_sync_log SET status = 'done', total_items = $1, finished_at = NOW() WHERE id = $2",
      [allProdutos.length, logId]
    );

    return { total: allProdutos.length };
  } catch (error: any) {
    console.error('[SYNC] Produtos sync error:', error.message);
    await pool.query(
      "UPDATE tiny_sync_log SET status = 'error', error_message = $1, finished_at = NOW() WHERE id = $2",
      [error.message, logId]
    );
    throw error;
  }
}

// ─── Run full sync ───────────────────────────────────────────────────────────

export async function syncAll(): Promise<void> {
  console.log('[SYNC] Starting full sync...');
  try {
    await syncNotas();
  } catch (e) {
    console.error('[SYNC] Notas failed, continuing...');
  }
  await delay(2000);
  try {
    await syncProdutos();
  } catch (e) {
    console.error('[SYNC] Produtos failed.');
  }
  console.log('[SYNC] Full sync complete.');
}
