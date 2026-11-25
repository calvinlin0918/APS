import { SRC_API_BASE, SRC_API_KEY, apiReady } from '../config.js';

/** 零件管理系统开放接口客户端（只读） */
async function call(path) {
  if (!apiReady()) throw new Error('未配置开放接口（server/config.local.json 缺 srcApiBase / srcApiKey）');
  const url = `${SRC_API_BASE.replace(/\/$/, '')}${path}`;
  const res = await fetch(url, { headers: { 'X-api-key': SRC_API_KEY }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`接口返回 ${res.status}：${path}`);
  return res.json();
}

/** 自动翻页取全量 */
export async function fetchAll(path, pageSize = 100) {
  const out = [];
  let page = 1;
  for (;;) {
    const sep = path.includes('?') ? '&' : '?';
    const data = await call(`${path}${sep}page=${page}&page_size=${pageSize}`);
    const items = data.items || [];
    out.push(...items);
    if (!items.length || out.length >= (data.total ?? 0)) break;
    page++;
    if (page > 100) break;
  }
  return out;
}

export const getMachines = () => fetchAll('/api/open/machines');
export const getOrders = () => fetchAll('/api/open/orders');

/** 从下单台账接口取交期：兼容多种命名，接口未提供则返回空 map */
const DUE_KEYS = ['due_date', 'dueDate', 'cn_due', 'delivery_date', 'deliveryDate', 'require_date', 'requireDate', 'promise_date'];
export async function getOrderDues() {
  const rows = await getOrders();
  const map = new Map();
  let found = 0;
  for (const r of rows) {
    const k = DUE_KEYS.find((key) => r[key]);
    if (!k) continue;
    found++;
    map.set(`${r.order_seq}|${r.line_no ?? ''}`, String(r[k]).slice(0, 10));
  }
  return { map, total: rows.length, withDue: found, field: found ? DUE_KEYS.find((k) => rows.find((r) => r[k])) : null };
}
export const getParts = () => fetchAll('/api/open/parts');
export const apiInfo = () => ({ base: SRC_API_BASE, configured: apiReady() });
